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
