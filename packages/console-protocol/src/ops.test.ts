import { describe, expect, test } from "bun:test";
import opsFile from "../v1/ops.v1.json";
import permissionsFile from "../v1/permissions.v1.json";
import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  OPS,
  OP_IDS,
  PERMISSION_ROWS,
  ROLES,
  allowed,
  permissionRow,
  permissionsFor,
} from "./ops.ts";
import { CAPABILITIES, HEADERS } from "./subjects.ts";

describe("ops.v1.json", () => {
  test("its revision is the last one the README names", async () => {
    const readme = await Bun.file(new URL("../README.md", import.meta.url)).text();
    const table = readme.slice(readme.indexOf("| `revision` | Added |"));
    const rows = [...table.slice(0, table.indexOf("\n\n")).matchAll(/^ *\| (\d+) \|/gm)];
    expect(rows.map(([, revision]) => Number(revision))).toEqual(Array.from({ length: opsFile.revision }, (_, i) => i + 1));
  });

  test("lists exactly the ops of the TypeScript op map, in order", () => {
    expect(opsFile.ops.map((op) => op.id)).toEqual([...OP_IDS]);
  });

  test("each id is <cap>.<op> of a known capability", () => {
    for (const spec of OPS) {
      expect(CAPABILITIES).toContain(spec.cap);
      expect(spec.id as string).toBe(`${spec.cap}.${spec.op}`);
    }
  });

  test("the flags follow the kind", () => {
    for (const spec of OPS) {
      expect({ id: spec.id, session: spec.session }).toEqual({ id: spec.id, session: spec.kind !== "login" });
      expect({ id: spec.id, ifRev: spec.ifRev }).toEqual({ id: spec.id, ifRev: spec.kind === "read" });
      expect({ id: spec.id, status: spec.status }).toEqual({ id: spec.id, status: spec.kind === "intent" ? "reserved" : "stable" });
    }
    expect(OPS.filter((spec) => spec.paged).map((spec) => spec.id)).toEqual(["delivery.deployments"]);
  });

  test("the plan's ops are there, and intents are reserved for every capability", () => {
    const stable = OPS.filter((spec) => spec.status === "stable").map((spec) => spec.id);
    expect(stable).toEqual([
      "identity.login.begin",
      "identity.login.complete",
      "identity.session.get",
      "identity.logout",
      "delivery.projects",
      "delivery.project",
      "delivery.deployments",
      "delivery.notices",
      "insight.monitoring",
      "insight.alerts",
      "insight.tasks",
      "insight.health",
      "secrets.set",
      "secrets.list",
    ]);
    for (const cap of CAPABILITIES) {
      expect(OP_IDS).toContain(`${cap}.intent.create` as never);
      expect(OP_IDS).toContain(`${cap}.intent.status` as never);
    }
  });

  test("the error codes are the closed list, each with one HTTP status", () => {
    expect(opsFile.errors.map((e) => e.code)).toEqual([...ERROR_CODES]);
    expect(ERROR_HTTP_STATUS).toEqual({
      unauthenticated: 401,
      forbidden: 403,
      "not-found": 404,
      invalid: 400,
      conflict: 409,
      "rate-limited": 429,
      timeout: 504,
      unavailable: 503,
      internal: 500,
      gone: 410,
    });
  });

  test("headers and subjects agree with the TypeScript constants", () => {
    expect(opsFile.headers).toEqual({ ...HEADERS });
    expect(opsFile.capabilities).toEqual([...CAPABILITIES]);
    expect(opsFile.protocol).toBe("v1");
    expect(opsFile.page).toEqual({ defaultLimit: 50, maxLimit: 100 });
  });
});

describe("permissions.v1.json", () => {
  test("every op has exactly one row: an op without a row fails here", () => {
    const opRows = PERMISSION_ROWS.filter((row) => row.kind === "op").map((row) => row.id);
    expect(opRows).toEqual([...OP_IDS]);
  });

  test("ids are unique; actions are console.<area>.<verb>; every op row names an op", () => {
    const ids = PERMISSION_ROWS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of PERMISSION_ROWS) {
      if (row.kind === "action") expect(row.id).toMatch(/^console\.[a-z][a-z-]*\.[a-z][a-z-]*$/);
      else expect(OP_IDS).toContain(row.id as never);
    }
  });

  test("roles appear exactly on access roles, known and without duplicates", () => {
    for (const row of PERMISSION_ROWS) {
      if (row.access === "roles") {
        expect(row.roles?.length ?? 0).toBeGreaterThan(0);
        expect(new Set(row.roles).size).toBe(row.roles?.length ?? 0);
        for (const role of row.roles ?? []) expect(ROLES).toContain(role);
      } else {
        expect(row).not.toHaveProperty("roles");
      }
      expect(row.scope).toBe("org");
      expect(["public", "session", "roles", "nobody"]).toContain(row.access);
      expect(row.summary.length).toBeGreaterThan(0);
    }
  });

  test("the file names its roles and scopes", () => {
    expect(Object.keys(permissionsFile.roles)).toEqual([...ROLES]);
    expect(permissionsFile.scopes).toEqual(["org"]);
  });

  test("reserved ops are refused for everyone", () => {
    for (const spec of OPS.filter((s) => s.status === "reserved")) {
      expect(permissionRow(spec.id)?.access).toBe("nobody");
      expect(allowed(spec.id, ROLES)).toBe(false);
    }
  });

  test("only sign-in is public", () => {
    expect(PERMISSION_ROWS.filter((row) => row.access === "public").map((row) => row.id)).toEqual([
      "identity.login.begin",
      "identity.login.complete",
    ]);
  });
});

describe("allowed", () => {
  test("only who administers the organisation sets a secret, and nobody of the platform", () => {
    expect(ROLES.filter((role) => allowed("secrets.set", [role]))).toEqual(["owner", "admin"]);
    expect(allowed("secrets.set", ["platform-admin", "entwickler", "lesen"])).toBe(false);
    expect(allowed("secrets.set", [])).toBe(false);
    expect(allowed("secrets.set", undefined)).toBe(false);
  });

  test("who builds the apps sees what is set, and nobody of the platform", () => {
    expect(ROLES.filter((role) => allowed("secrets.list", [role]))).toEqual(["owner", "admin", "entwickler"]);
    expect(allowed("secrets.list", [])).toBe(false);
  });

  test("denies an id without a row, for every role", () => {
    expect(allowed("delivery.secrets", ROLES)).toBe(false);
    expect(allowed("console.chat.delete", ROLES)).toBe(false);
  });

  test("public needs no session; session needs one but no role; roles needs a listed role", () => {
    expect(allowed("identity.login.begin", undefined)).toBe(true);
    expect(allowed("identity.session.get", undefined)).toBe(false);
    expect(allowed("identity.session.get", [])).toBe(true);
    expect(allowed("delivery.projects", [])).toBe(false);
    expect(allowed("delivery.projects", ["lesen"])).toBe(true);
    expect(allowed("insight.tasks", ["lesen"])).toBe(false);
    expect(allowed("insight.tasks", ["entwickler"])).toBe(false);
    expect(allowed("insight.tasks", ["admin"])).toBe(true);
    expect(allowed("console.chat.export", ["admin", "platform-admin"])).toBe(false);
    expect(allowed("console.chat.export", ["owner"])).toBe(true);
    expect(allowed("console.platform.view", ["owner"])).toBe(false);
  });

  test("permissionsFor lists what the roles allow in table order, without public rows", () => {
    expect(permissionsFor([])).toEqual(["identity.session.get", "identity.logout", "delivery.notices"]);
    const reader = permissionsFor(["lesen"]);
    expect(reader).toContain("delivery.projects");
    expect(reader).not.toContain("insight.tasks");
    expect(reader).not.toContain("console.chat.send");
    expect(reader).not.toContain("identity.login.begin");
    const order = PERMISSION_ROWS.map((row) => row.id);
    expect(reader).toEqual(order.filter((id) => reader.includes(id)));
  });
});
