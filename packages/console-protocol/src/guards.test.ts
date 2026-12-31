import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { guardError, guardReply, guardRequest, isErrorReply } from "./guards.ts";
import { STABLE_OPS } from "./ops.ts";
import { SCENARIOS, listFiles, loadScenario, parseOpFixture, scenariosDir } from "./scenarios.ts";
import type { OpId } from "./types.ts";

function problems(result: { ok: boolean; problems?: { path: string; message: string }[] }): string[] {
  return result.ok ? [] : (result.problems ?? []).map((p) => `${p.path}: ${p.message}`);
}

/** Every exchange of every op file in the catalogue, with where it lives. */
function everyExchange() {
  const out: { file: string; scenario: string; id: OpId; index: number; exchange: ReturnType<typeof parseOpFixture>["exchanges"][number] }[] = [];
  for (const scenario of SCENARIOS) {
    for (const file of listFiles(scenario)) {
      if (file.endsWith("/scenario.json")) continue;
      const [, cap, name] = file.match(/^[^/]+\/([a-z]+)\/(.+)\.json$/) ?? [];
      const id = `${cap}.${name}` as OpId;
      const fixture = parseOpFixture(JSON.parse(readFileSync(`${scenariosDir()}${file}`, "utf8")), file);
      fixture.exchanges.forEach((exchange, index) => out.push({ file, scenario, id, index, exchange }));
    }
  }
  return out;
}

const exchanges = everyExchange();

describe("the catalogue through the guards", () => {
  test("there are exchanges to check", () => {
    expect(exchanges.length).toBeGreaterThan(100);
  });

  test("every fixture request is a complete, valid request", () => {
    const bad = exchanges
      .filter(({ exchange }) => exchange.request !== undefined)
      .flatMap(({ file, index, id, exchange }) => problems(guardRequest(id, exchange.request)).map((p) => `${file}[${index}] ${p}`));
    expect(bad).toEqual([]);
  });

  test("the guards accept every reply not marked malformed", () => {
    const bad = exchanges
      .filter(({ exchange }) => exchange.malformed !== true)
      .flatMap(({ file, index, id, exchange }) => problems(guardReply(id, exchange.reply)).map((p) => `${file}[${index}] ${p}`));
    expect(bad).toEqual([]);
  });

  test("the guards refuse every reply marked malformed", () => {
    const passed = exchanges
      .filter(({ exchange }) => exchange.malformed === true)
      .filter(({ id, exchange }) => {
        if (exchange.raw !== undefined) {
          try {
            return guardReply(id, JSON.parse(exchange.raw)).ok;
          } catch {
            return false;
          }
        }
        return guardReply(id, exchange.reply).ok;
      })
      .map(({ file, index }) => `${file}[${index}]`);
    expect(passed).toEqual([]);
  });

  test("each malformed reply is refused for exactly the defects it names", () => {
    const wrong = exchanges
      .filter(({ exchange }) => exchange.malformed === true && exchange.reply !== undefined)
      .flatMap(({ file, index, id, exchange }) => {
        const result = guardReply(id, exchange.reply);
        const paths = result.ok ? [] : [...new Set(result.problems.map((p) => p.path))].sort();
        const expected = [...(exchange.expectProblems ?? [])].sort();
        return JSON.stringify(paths) === JSON.stringify(expected) ? [] : [`${file}[${index}]: ${JSON.stringify(paths)} != ${JSON.stringify(expected)}`];
      });
    expect(wrong).toEqual([]);
  });

  test("malformed exchanges live only in malformed, which has one for every op", () => {
    expect([...new Set(exchanges.filter(({ exchange }) => exchange.malformed).map(({ scenario }) => scenario))]).toEqual(["malformed"]);
    const scenario = loadScenario("malformed");
    for (const spec of STABLE_OPS) {
      const resolved = scenario.ops.get(spec.id);
      expect({ id: spec.id, from: resolved?.from }).toEqual({ id: spec.id, from: "malformed" });
      expect({ id: spec.id, broken: resolved?.fixture.exchanges.some((e) => e.malformed) }).toEqual({ id: spec.id, broken: true });
    }
  });
});

describe("guardRequest", () => {
  test("refuses unknown fields and a missing field", () => {
    expect(problems(guardRequest("delivery.projects", { ifRev: "1", extra: true }))).toEqual(["extra: unknown field"]);
    expect(problems(guardRequest("delivery.project", {}))).toEqual(["project: required"]);
    expect(problems(guardRequest("identity.session.get", null))).toEqual([": expected an object, got null"]);
  });

  test("takes ifRev on read ops only", () => {
    expect(guardRequest("insight.alerts", { ifRev: "abc" }).ok).toBe(true);
    expect(problems(guardRequest("identity.session.get", { ifRev: "abc" }))).toEqual(["ifRev: unknown field"]);
  });

  test.each(["//evil.example/", "/\\evil.example", "https://evil.example/", "chat", "/a b", ""])("refuses returnTo %p", (returnTo) => {
    expect(guardRequest("identity.login.begin", { returnTo }).ok).toBe(false);
  });

  test("accepts a deep path with a query as returnTo", () => {
    expect(guardRequest("identity.login.begin", { returnTo: "/projekte/shop/monitoring?env=prod" }).ok).toBe(true);
  });

  test("caps the page size at 100 and the range to the named ones", () => {
    expect(guardRequest("delivery.deployments", { limit: 100 }).ok).toBe(true);
    expect(guardRequest("delivery.deployments", { limit: 101 }).ok).toBe(false);
    expect(guardRequest("delivery.deployments", { limit: 0 }).ok).toBe(false);
    expect(guardRequest("insight.monitoring", { project: "shop", env: "prod", range: "30d" }).ok).toBe(false);
  });

  test.each([
    ["constructor", '{"constructor": 1}'],
    ["toString", '{"toString": "x"}'],
    ["hasOwnProperty", '{"hasOwnProperty": 2}'],
    ["__proto__", '{"__proto__": {"x": 1}}'],
    ["prototype", '{"prototype": {}}'],
  ])("refuses the key %s, which an object's prototype has or sets", (key, json) => {
    expect(guardRequest("identity.session.get", JSON.parse(json)).ok).toBe(false);
    expect(guardRequest("delivery.projects", JSON.parse(json)).ok).toBe(false);
    expect(problems(guardRequest("identity.session.get", JSON.parse(json))).some((p) => p.startsWith(`${key}:`))).toBe(true);
  });

  test("an intent's params are bounded, with camelCase keys and no prototype keys", () => {
    const create = (params: unknown) => guardRequest("delivery.intent.create", { action: "promote", params });
    expect(create({ env: "prod", replicas: 2, force: false }).ok).toBe(true);
    expect(create({ "Bad-Key": "x" }).ok).toBe(false);
    expect(create(JSON.parse('{"__proto__": "x"}')).ok).toBe(false);
    expect(create(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i]))).ok).toBe(false);
  });

  test("refuses an unknown op", () => {
    expect(guardRequest("delivery.secrets" as OpId, {}).ok).toBe(false);
  });
});

describe("secrets.set", () => {
  const VALUE = "example value, not a key";
  const request = { project: "shop", env: "prod", name: "mail-key", version: 0, value: VALUE };
  const set = (change: Record<string, unknown>) => guardRequest("secrets.set", { ...request, ...change });

  test("takes a value of up to 32 KiB, a key file's lines included", () => {
    for (const value of [VALUE, "x", "-----BEGIN EXAMPLE-----\r\n\tabc=\n-----END EXAMPLE-----\n", "Schlüssel \u{1F511}", "x".repeat(32 * 1024), "ü".repeat(16 * 1024)]) {
      expect(set({ value }).ok).toBe(true);
    }
    expect(set({ version: 2 ** 32 - 1 }).ok).toBe(true);
  });

  test.each([
    ["blank", " \n\t"],
    ["empty", ""],
    ["too long", "x".repeat(32 * 1024 + 1)],
    ["too long in UTF-8 only", "ü".repeat(16 * 1024 + 1)],
    ["with a zero byte", "key-\u0000-end"],
    ["with an escape character", "key-\u001b[0m"],
    ["with a C1 control character", "key-\u0085"],
    ["with half a character", "key-\ud83d"],
    ["a number", 424242],
    ["an array", ["key-in-a-list"]],
    ["null", null],
  ])("refuses a value that is %s, by its rule alone", (_, value) => {
    const found = problems(set({ value }));
    expect(found.length).toBe(1);
    expect(found[0]).toStartWith("value: expected ");
    for (const part of ["key-", "xxx", "üü", "424242"]) expect(found[0]).not.toContain(part);
  });

  test("refuses names and versions of another form", () => {
    for (const project of ["", "Shop", "shop.prod", "own/shop", "-shop", "x".repeat(33), 1]) expect(problems(set({ project }))[0]).toStartWith("project: ");
    for (const name of ["", "MAIL_KEY", "../mail-key", "mail-key-", "1key", "x".repeat(33), null]) expect(problems(set({ name }))[0]).toStartWith("name: ");
    for (const env of ["", "Prod", "acme/prod", "*", "x".repeat(64)]) expect(problems(set({ env }))[0]).toStartWith("env: ");
    for (const version of [-1, 1.5, "0", 2 ** 32, null]) expect(problems(set({ version }))[0]).toStartWith("version: ");
  });

  test("no field may be missing", () => {
    for (const field of Object.keys(request)) {
      expect(problems(guardRequest("secrets.set", Object.fromEntries(Object.entries(request).filter(([key]) => key !== field))))).toEqual([`${field}: required`]);
    }
  });

  test("a value in the wrong place is not repeated, whatever the place", () => {
    const secret = "sk-example-4242";
    const wrong = [{ ...request, [secret]: "x" }, { ...request, project: secret + "/", env: secret + "/", name: secret + "/", version: secret }, { [secret]: secret }, [secret], secret];
    for (const body of wrong) {
      const result = guardRequest("secrets.set", body);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    expect(problems(set({ [secret]: "x", other: 1 }))).toEqual([": unknown field"]);
    expect(problems(guardRequest("secrets.set", JSON.parse('{"project":"shop","env":"prod","name":"mail-key","version":0,"value":"x","__proto__":{}}')))).toEqual(["__proto__: a key that is never allowed"]);
  });

  test("answers the version it has now, from 1 on, and no rev", () => {
    expect(guardReply("secrets.set", { value: { version: 1 } }).ok).toBe(true);
    for (const version of [0, -1, "1", undefined]) expect(guardReply("secrets.set", { value: { version } }).ok).toBe(false);
    expect(guardReply("secrets.set", { rev: "r1", value: { version: 1 } }).ok).toBe(false);
  });
});

describe("secrets.list", () => {
  const entry = { name: "mail-key", reason: "Sends order confirmations.", version: 3, setAt: "2026-02-11T10:20:00Z" };
  const list = (...items: unknown[]) => guardReply("secrets.list", { rev: "r1", value: { items } });

  test("takes the app and the environment, and no name", () => {
    expect(guardRequest("secrets.list", { project: "shop", env: "prod" }).ok).toBe(true);
    expect(guardRequest("secrets.list", { project: "shop", env: "prod", ifRev: "r1" }).ok).toBe(true);
    expect(problems(guardRequest("secrets.list", { env: "prod" }))).toEqual(["project: required"]);
    expect(guardRequest("secrets.list", { project: "shop", env: "prod", name: "mail-key" }).ok).toBe(false);
    expect(guardRequest("secrets.list", { project: "../shop", env: "prod" }).ok).toBe(false);
  });

  test("answers a name, its reason and its version, and a time only for one that is set", () => {
    const { setAt, ...unset } = entry;
    expect(list().ok).toBe(true);
    expect(list(entry, { ...unset, name: "payment-key", version: 0 }, { ...unset, name: "gone-key" }).ok).toBe(true);
    expect(list({ ...entry, setAt: "yesterday" }).ok).toBe(false);
    expect(list({ ...entry, setAt: null }).ok).toBe(false);
    expect(list({ ...entry, version: -1 }).ok).toBe(false);
    expect(list({ ...entry, reason: undefined }).ok).toBe(false);
    // The longest that `app.toml` may give.
    expect(list({ ...entry, reason: `a ${"\u{1F511}".repeat(198)}` }).ok).toBe(true);
    expect(list({ ...entry, reason: "a".repeat(401) }).ok).toBe(false);
    expect(setAt).toBe(entry.setAt);
  });
});

describe("guardReply", () => {
  const project = { id: "shop", kind: "app", name: "Shop", health: "ok", environments: [] };

  test("needs rev on read ops and refuses it elsewhere", () => {
    expect(guardReply("delivery.project", { rev: "r1", value: project }).ok).toBe(true);
    expect(problems(guardReply("delivery.project", { value: project }))).toEqual(["rev: required on a read op"]);
    expect(problems(guardReply("identity.logout", { rev: "r1", value: {} }))).toEqual(["rev: only read ops carry a rev"]);
  });

  test("notModified is for read ops, and only true", () => {
    expect(guardReply("insight.alerts", { rev: "r1", notModified: true }).ok).toBe(true);
    expect(guardReply("insight.alerts", { rev: "r1", notModified: false }).ok).toBe(false);
    expect(guardReply("identity.session.get", { notModified: true }).ok).toBe(false);
  });

  test("exactly one of error, notModified and value", () => {
    expect(guardReply("insight.alerts", { rev: "r1" }).ok).toBe(false);
    expect(guardReply("insight.alerts", { rev: "r1", value: { items: [] }, notModified: true }).ok).toBe(false);
    expect(guardReply("insight.alerts", { error: { code: "timeout", message: "x" }, value: { items: [] } }).ok).toBe(false);
  });

  test("refuses prototype keys in replies too, at any level", () => {
    expect(guardReply("delivery.project", JSON.parse('{"rev": "r1", "value": {"id": "shop", "kind": "app", "name": "Shop", "health": "ok", "environments": [], "__proto__": {"admin": true}}}')).ok).toBe(false);
    expect(guardReply("delivery.projects", JSON.parse('{"rev": "r1", "value": {"items": []}, "constructor": 1}')).ok).toBe(false);
  });

  test("refuses blank text", () => {
    expect(problems(guardReply("delivery.project", { rev: "r1", value: { ...project, name: "   " } }))).toEqual(["value.name: expected a string that is not blank"]);
  });

  test("tolerates an unknown reply field, at every level", () => {
    expect(guardReply("delivery.project", { rev: "r1", value: { ...project, owner: "x" }, trace: "t" }).ok).toBe(true);
  });

  test("refuses integers beyond 32 bits, nulls in place of absent fields, and http links", () => {
    expect(guardReply("delivery.project", { rev: "r1", value: { ...project, environments: [{ name: "prod", kind: "prod", health: "ok", status: { ready: true }, behindDev: 2 ** 32 }] } }).ok).toBe(false);
    expect(guardReply("delivery.deployments", { rev: "r1", value: { items: [], nextCursor: null } }).ok).toBe(false);
    expect(guardReply("delivery.project", { rev: "r1", value: { ...project, links: [{ label: "x", url: "http://shop.example" }] } }).ok).toBe(false);
    expect(guardReply("delivery.project", { rev: "r1", value: { ...project, links: [{ label: "x", url: "https://user:pw@shop.example" }] } }).ok).toBe(false);
  });

  test("times are RFC 3339 in UTC", () => {
    const notices = (startsAt: string) => ({ rev: "r1", value: { items: [{ id: "n1", tone: "info", title: "t", startsAt }] } });
    expect(guardReply("delivery.notices", notices("2026-03-02T09:00:00Z")).ok).toBe(true);
    expect(guardReply("delivery.notices", notices("2026-03-02T09:00:00.123Z")).ok).toBe(true);
    expect(guardReply("delivery.notices", notices("2026-03-02T10:00:00+01:00")).ok).toBe(false);
    expect(guardReply("delivery.notices", notices("2026-13-02T09:00:00Z")).ok).toBe(false);
    expect(guardReply("delivery.notices", notices("2026-02-30T00:00:00Z")).ok).toBe(false);
    expect(guardReply("delivery.notices", notices("2027-02-29T00:00:00Z")).ok).toBe(false);
    expect(guardReply("delivery.notices", notices("2028-02-29T00:00:00Z")).ok).toBe(true);
    expect(guardReply("delivery.notices", notices("2026-03-02T24:00:00Z")).ok).toBe(false);
    expect(guardReply("delivery.notices", notices("2026-03-02T09:60:00Z")).ok).toBe(false);
  });

  test("a panel's values are numbers or null", () => {
    const monitoring = (values: unknown[]) => ({
      rev: "r1",
      value: { panels: [{ name: "http_rate", unit: "per-second", start: "2026-03-02T09:00:00Z", stepSeconds: 60, values }], alerts: [] },
    });
    expect(guardReply("insight.monitoring", monitoring([1, 0.5, null])).ok).toBe(true);
    expect(guardReply("insight.monitoring", monitoring([1, "2"])).ok).toBe(false);
  });

  test("names the path of each problem", () => {
    expect(problems(guardReply("delivery.projects", { rev: "r1", value: { items: [{ ...project, health: "green" }] } }))).toEqual([
      "value.items[0].health: expected one of ok, warn, bad, off, unknown",
    ]);
  });
});

describe("the error envelope", () => {
  test("accepts the closed codes with their optional fields", () => {
    const body = { error: { code: "rate-limited", message: "slow down", requestId: "req-1", retryAfterMs: 1500 } };
    expect(guardError(body).ok).toBe(true);
    expect(isErrorReply(body)).toBe(true);
    expect(guardReply("insight.tasks", body).ok).toBe(true);
    expect(guardError({ error: { code: "invalid", message: "bad", fields: { "params.env": "unknown" } } }).ok).toBe(true);
  });

  test("refuses an unknown code, a missing message and a rev on an error", () => {
    expect(guardError({ error: { code: "teapot", message: "x" } }).ok).toBe(false);
    expect(guardError({ error: { code: "internal" } }).ok).toBe(false);
    expect(guardReply("insight.tasks", { rev: "r1", error: { code: "internal", message: "x" } }).ok).toBe(false);
    expect(isErrorReply({ value: {} })).toBe(false);
  });
});
