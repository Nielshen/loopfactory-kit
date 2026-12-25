import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { STABLE_OPS, allowed, permissionsFor } from "./ops.ts";
import {
  FIXTURE_NOW,
  SCENARIOS,
  answer,
  listFiles,
  loadScenario,
  matchExchange,
  opFile,
  parseOpFixture,
  readMeta,
  scenariosDir,
  type OpFixture,
  type Scenario,
  type ScenarioName,
} from "./scenarios.ts";
import { deniedFromEnv, isReservedHost, scanText } from "./scan.ts";
import type { OpId, Role, Session } from "./types.ts";

const scenarios = new Map<ScenarioName, Scenario>(SCENARIOS.map((name) => [name, loadScenario(name)]));
const get = (name: ScenarioName) => scenarios.get(name)!;
const read = (file: string) => readFileSync(`${scenariosDir()}${file}`, "utf8");

/** The organisations fixtures may name: all made up. */
const FIXTURE_ORGANISATIONS = [{ id: "nordwerk", name: "Nordwerk" }];

function reply(fixture: OpFixture | undefined, call: { session?: string; request?: Record<string, unknown> }) {
  if (fixture === undefined || fixture.fault !== undefined) return undefined;
  return matchExchange(fixture, { request: {}, ...call })?.reply as Record<string, unknown> | undefined;
}

/** The accounts of a scenario: each handle with a session.get exchange that answers a session. */
function accounts(scenario: Scenario): { handle: string; session: Session }[] {
  const fixture = scenario.ops.get("identity.session.get")?.fixture;
  if (fixture === undefined || fixture.fault !== undefined) return [];
  return fixture.exchanges.flatMap((e) => {
    if (e.session === undefined || e.malformed) return [];
    const value = (e.reply as { value?: Session }).value;
    return value === undefined ? [] : [{ handle: e.session, session: value }];
  });
}

describe("the catalogue's layout", () => {
  test("holds exactly the planned scenarios", () => {
    expect(readdirSync(scenariosDir()).sort()).toEqual([...SCENARIOS].sort());
  });

  test("each scenario has a description and only known files", () => {
    const allowedFiles = new Set(["scenario.json", ...STABLE_OPS.map((spec) => opFile(spec.id))]);
    for (const name of SCENARIOS) {
      expect(readMeta(name).description.length).toBeGreaterThan(20);
      for (const file of listFiles(name)) expect({ file, known: allowedFiles.has(file.slice(name.length + 1)) }).toEqual({ file, known: true });
    }
  });

  test("every file is canonical JSON: two-space indent, one trailing newline", () => {
    for (const name of SCENARIOS) {
      for (const file of listFiles(name)) {
        const text = read(file);
        expect({ file, canonical: text === `${JSON.stringify(JSON.parse(text), null, 2)}\n` }).toEqual({ file, canonical: true });
      }
    }
  });

  test("every op file has a valid shape", () => {
    for (const name of SCENARIOS) {
      for (const file of listFiles(name).filter((f) => !f.endsWith("/scenario.json"))) {
        expect(() => parseOpFixture(JSON.parse(read(file)), file)).not.toThrow();
      }
    }
  });
});

describe("completeness", () => {
  test("every scenario is complete for every op, through its base", () => {
    for (const [name, scenario] of scenarios) {
      const missing = STABLE_OPS.filter((spec) => !scenario.ops.has(spec.id)).map((spec) => spec.id);
      expect({ name, missing }).toEqual({ name, missing: [] });
    }
  });

  test("scenarios without a base hold every op themselves", () => {
    for (const [name, scenario] of scenarios) {
      if (scenario.meta.base !== undefined) continue;
      const borrowed = [...scenario.ops.values()].filter((r) => r.from !== name).map((r) => r.file);
      expect({ name, borrowed }).toEqual({ name, borrowed: [] });
    }
  });

  test("a base is a scenario without a base of its own", () => {
    for (const [, scenario] of scenarios) {
      if (scenario.meta.base !== undefined) expect(get(scenario.meta.base).meta.base).toBeUndefined();
    }
  });

  test("faults are where the plan puts them", () => {
    const faults = (name: ScenarioName) =>
      Object.fromEntries([...get(name).ops].filter(([, r]) => r.fixture.fault !== undefined).map(([id, r]) => [id, r.fixture.fault]));
    expect(faults("degraded-insight")).toEqual({
      "insight.monitoring": "timeout",
      "insight.alerts": "timeout",
      "insight.tasks": "timeout",
      "insight.health": "timeout",
    });
    expect(Object.keys(faults("degraded-delivery"))).toEqual(["delivery.projects", "delivery.project", "delivery.deployments", "delivery.notices"]);
    expect(Object.keys(faults("identity-down"))).toEqual(["identity.login.begin", "identity.login.complete", "identity.session.get", "identity.logout"]);
    for (const name of SCENARIOS.filter((n) => !["degraded-insight", "degraded-delivery", "identity-down"].includes(n))) {
      expect({ name, faults: faults(name) }).toEqual({ name, faults: {} });
    }
    expect(get("slow").delayMs).toBe(2000);
  });

  test("expired answers unauthenticated on every op that needs a session", () => {
    const scenario = get("expired");
    for (const spec of STABLE_OPS.filter((s) => s.session)) {
      const body = reply(scenario.ops.get(spec.id)?.fixture, { session: "fx-default-owner-0001" });
      expect({ id: spec.id, code: (body?.error as { code?: string } | undefined)?.code }).toEqual({ id: spec.id, code: "unauthenticated" });
    }
  });

  test("busy is busy: 60 apps, 500 items for Offen, 250 deploys over linked pages", () => {
    const scenario = get("busy");
    const projects = reply(scenario.ops.get("delivery.projects")?.fixture, {}) as { value: { items: unknown[] } };
    expect(projects.value.items.length).toBeGreaterThanOrEqual(60);
    const alerts = reply(scenario.ops.get("insight.alerts")?.fixture, {}) as { value: { items: { state: string }[] } };
    const tasks = reply(scenario.ops.get("insight.tasks")?.fixture, {}) as { value: { items: unknown[] } };
    const open = alerts.value.items.filter((a) => a.state === "firing").length;
    expect(open + tasks.value.items.length).toBeGreaterThanOrEqual(500);

    const ids: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const a = answer(scenario, "delivery.deployments", { request: after === undefined ? {} : { after } });
      if (a.kind !== "reply") throw new Error("no page");
      const body = JSON.parse(a.body) as { value: { items: { id: string }[]; nextCursor?: string } };
      ids.push(...body.value.items.map((d) => d.id));
      after = body.value.nextCursor;
      if (after === undefined) break;
    }
    expect(after).toBeUndefined();
    expect(ids.length).toBe(250);
    expect(new Set(ids).size).toBe(250);
  });

  test("empty has no apps and nothing open", () => {
    const scenario = get("empty");
    for (const id of ["delivery.projects", "delivery.deployments", "insight.alerts", "insight.tasks", "insight.health"] as OpId[]) {
      const body = reply(scenario.ops.get(id)?.fixture, {}) as { value: { items: unknown[] } };
      expect({ id, items: body.value.items }).toEqual({ id, items: [] });
    }
  });
});

describe("consistency with the permission table", () => {
  test("every session's permissions are what its roles allow", () => {
    for (const [name, scenario] of scenarios) {
      for (const { handle, session } of accounts(scenario)) {
        expect({ name, handle, permissions: session.permissions }).toEqual({ name, handle, permissions: permissionsFor(session.roles) });
      }
    }
  });

  test("a reply is forbidden exactly where the table refuses the account's roles", () => {
    for (const [name, scenario] of scenarios) {
      for (const { handle, session } of accounts(scenario)) {
        for (const spec of STABLE_OPS.filter((s) => s.kind === "read" || s.kind === "write")) {
          const fixture = scenario.ops.get(spec.id)?.fixture;
          if (fixture === undefined || fixture.fault !== undefined) continue;
          const requests = [{}, ...fixture.exchanges.flatMap((e) => (e.request === undefined ? [] : [e.request]))];
          for (const request of requests) {
            const exchange = matchExchange(fixture, { session: handle, request });
            // Inheritance must never leave an account without an answer.
            expect({ name, handle, id: spec.id, request, answered: exchange !== undefined }).toEqual({ name, handle, id: spec.id, request, answered: true });
            if (exchange === undefined || exchange.malformed) continue;
            const code = (exchange.reply as { error?: { code: string } }).error?.code;
            const may = allowed(spec.id, session.roles);
            expect({ name, handle, id: spec.id, forbidden: code === "forbidden" }).toEqual({ name, handle, id: spec.id, forbidden: !may });
          }
        }
      }
    }
  });

  test("only roles with console.platform.view see the platform's project", () => {
    for (const [name, scenario] of scenarios) {
      for (const { handle, session } of accounts(scenario)) {
        const body = reply(scenario.ops.get("delivery.projects")?.fixture, { session: handle }) as { value?: { items: { kind: string }[] } } | undefined;
        const seesPlatform = (body?.value?.items ?? []).some((p) => p.kind === "platform");
        if (seesPlatform) expect({ name, handle, may: allowed("console.platform.view", session.roles) }).toEqual({ name, handle, may: true });
      }
    }
    // The demo shows both sides.
    const demo = get("demo");
    const kinds = (handle: string) =>
      ((reply(demo.ops.get("delivery.projects")?.fixture, { session: handle }) as { value: { items: { kind: string }[] } }).value.items).map((p) => p.kind);
    expect(kinds("fx-demo-mara-000001")).toContain("platform");
    expect(kinds("fx-demo-lea-0000001")).not.toContain("platform");
  });

  test("every handle a sign-in returns has a session", () => {
    for (const [name, scenario] of scenarios) {
      const complete = scenario.ops.get("identity.login.complete")?.fixture;
      if (complete === undefined || complete.fault !== undefined) continue;
      const known = accounts(scenario).map((a) => a.handle);
      if (known.length === 0) continue;
      for (const e of complete.exchanges) {
        const handle = (e.reply as { value?: { handle?: string } } | undefined)?.value?.handle;
        if (handle === undefined || e.malformed) continue;
        expect({ name, handle, known: known.includes(handle) }).toEqual({ name, handle, known: true });
      }
    }
  });

  test("the role scenarios cover the roles", () => {
    const roles = (name: ScenarioName): Role[][] => accounts(get(name)).map((a) => a.session.roles);
    expect(roles("default")).toEqual([["owner"]]);
    expect(roles("lesen")).toEqual([["lesen"]]);
    expect(roles("demo")).toEqual([["owner", "platform-admin"], ["entwickler"], ["lesen"]]);
  });
});

describe("no real names in the public fixtures", () => {
  const denied = deniedFromEnv();
  const files = [
    ...SCENARIOS.flatMap((name) => listFiles(name).map((file) => `${scenariosDir()}${file}`)),
    `${scenariosDir()}../ops.v1.json`,
    `${scenariosDir()}../permissions.v1.json`,
  ];

  test("hosts, URLs, e-mail addresses and IPs are reserved for documentation, and no denied name appears", () => {
    // expectProblems holds guard paths such as `value.items`, which read like
    // host names; the guards test pins those paths exactly.
    const withoutPaths = (text: string) =>
      JSON.stringify(JSON.parse(text, (key, value) => (key === "expectProblems" ? undefined : value)), null, 2);
    const findings = files.flatMap((path) =>
      scanText(withoutPaths(readFileSync(path, "utf8")), denied).map((f) => `${path}: ${f.reason}: ${f.match}`),
    );
    expect(findings).toEqual([]);
  });

  test("organisations are the made-up ones", () => {
    for (const [name, scenario] of scenarios) {
      for (const { session } of accounts(scenario)) {
        expect({ name, organisation: FIXTURE_ORGANISATIONS.some((o) => o.id === session.organisation.id && o.name === session.organisation.name) }).toEqual({
          name,
          organisation: true,
        });
      }
    }
  });

  test("the scan finds real hosts, addresses and denied names", () => {
    const reasons = (text: string, deny: string[] = []) => scanText(text, deny).map((f) => f.match);
    expect(reasons('"https://console.acme.com/x"')).toEqual(["https://console.acme.com/x"]);
    expect(reasons('"ops@acme.de"')).toEqual(["ops@acme.de"]);
    expect(reasons('"see grafana.internal.io"')).toEqual(["grafana.internal.io"]);
    expect(reasons('"10.0.0.12"')).toEqual(["10.0.0.12"]);
    expect(reasons('"http://10.0.0.12:8080/"')).toEqual(["10.0.0.12"]);
    expect(reasons('"Acme Holding"', ["acme"])).toEqual(["acme"]);
    expect(reasons('"https://shop.nordwerk.test", "a@b.example", "https://x.example.com", "192.0.2.4", "identity.session.get"')).toEqual([]);
    expect(isReservedHost("localhost")).toBe(true);
    expect(isReservedHost("shop.example.org")).toBe(true);
    expect(isReservedHost("test")).toBe(true);
    expect(isReservedHost("notexample.com")).toBe(false);
  });

  test.each([
    "grafana.acme.internal",
    "host.k8s.local",
    "tenant.lan",
    "nats.platform.svc",
    "api.platform.svc.cluster.local",
    "printer.home.arpa",
    "build.acme.corp",
    "shop.acme.shop",
    "brand.berlin",
    "studio.acme.digital",
  ])("flags the bare host name %s", (host) => {
    expect(scanText(`"seen on ${host} today"`).map((f) => f.match)).toEqual([host]);
  });

  test.each(["2a01:db9::1", "fd00::12", "::ffff:10.0.0.1", "fe80::1"])("flags the IPv6 address %s", (ip) => {
    expect(scanText(`"node ${ip} down"`).map((f) => f.reason)).toContain("an IPv6 address outside 2001:db8::/32");
    expect(scanText(`"http://[${ip}]:9090/"`).map((f) => f.reason)).toContain("an IPv6 address outside 2001:db8::/32");
  });

  test("passes documentation IPv6, times, op and action ids, subjects and file names", () => {
    const text =
      '"2001:db8::1", "http://[2001:db8:0:1::5]/", "2026-03-02T09:00:00Z", "10:15", "identity.session.get", "login.begin", ' +
      '"console.chat.send", "lf.cap.<cap>.v1.<op>", "ops.v1.json", "v2.15", "1.14.8", "Stand 09:00 · ok"';
    expect(scanText(text)).toEqual([]);
  });

  test("the deny list comes from the environment, comma-separated", () => {
    expect(deniedFromEnv({ LF_FIXTURE_DENY: " acme, ,beta.example " })).toEqual(["acme", "beta.example"]);
    expect(deniedFromEnv({})).toEqual([]);
  });
});

describe("answering a call like a fake capability", () => {
  const scenario = get("default");

  test("matches by session and by the request's named fields, extra fields allowed", () => {
    const a = answer(scenario, "delivery.project", { request: { project: "lager", ifRev: "old" } });
    expect(a.kind === "reply" && JSON.parse(a.body).value.id).toBe("lager");
    const other = answer(scenario, "identity.session.get", { session: "fx-unknown-handle-0001", request: {} });
    expect(other.kind === "reply" && JSON.parse(other.body).error.code).toBe("unauthenticated");
  });

  test("answers notModified when ifRev is the reply's rev", () => {
    const a = answer(scenario, "delivery.projects", { request: { ifRev: "fx-default-projects-1" } });
    expect(a).toEqual({ kind: "reply", body: JSON.stringify({ rev: "fx-default-projects-1", notModified: true }), delayMs: 0 });
  });

  test("faults and delays", () => {
    expect(answer(get("degraded-insight"), "insight.alerts", { request: {} })).toEqual({ kind: "fault", fault: "timeout", delayMs: 0 });
    expect(answer(get("slow"), "delivery.projects", { request: {} }).delayMs).toBe(2000);
  });

  test("raw bytes pass through, and an unmatched call has no answer", () => {
    const raw = answer(get("malformed"), "delivery.notices", { request: {} });
    expect(raw.kind === "reply" && raw.body.startsWith("{")).toBe(true);
    expect(() => JSON.parse(raw.kind === "reply" ? raw.body : "")).toThrow();
    const only: Scenario = {
      name: "default",
      meta: { description: "one exchange" },
      delayMs: 0,
      ops: new Map([
        ["delivery.project", { from: "default", file: "", fixture: { exchanges: [{ request: { project: "shop" }, reply: { error: { code: "internal", message: "x" } } }] } }],
      ]),
    };
    expect(answer(only, "delivery.project", { request: { project: "lager" } }).kind).toBe("none");
    expect(answer(only, "delivery.projects", { request: {} }).kind).toBe("none");
  });

  test("fixture times sit around FIXTURE_NOW", () => {
    expect(FIXTURE_NOW).toBe("2026-03-02T09:00:00Z");
    const session = reply(scenario.ops.get("identity.session.get")?.fixture, { session: "fx-default-owner-0001" }) as { value: Session };
    expect(Date.parse(session.value.authenticatedAt)).toBeLessThan(Date.parse(FIXTURE_NOW));
    expect(Date.parse(session.value.idleExpiresAt)).toBeGreaterThan(Date.parse(FIXTURE_NOW));
  });
});
