import { describe, expect, test } from "bun:test";
import schema from "../schema/app.v1.json";
import {
  APP_KINDS,
  DEFAULT_APP_KIND,
  DEFAULT_STATIC_DIR,
  DEFAULT_STATIC_SPA,
  KNOWN_FIELDS,
  LOGIN_USERS,
  MAX_IDLE_SECONDS,
  MAX_MANIFEST_BYTES,
  MAX_REPLICAS,
  MAX_SECRETS,
  MAX_SECRET_REASON,
  MIN_IDLE_SECONDS,
  MIN_MAX_REPLICAS,
  MIN_REPLICAS,
  PASSWORD_FILE_FORMS,
  PLATFORM_CAPABILITIES,
  outboundHost,
  parseAppManifest,
} from "./parse.ts";
import type { ManifestError, ParseResult } from "./types.ts";

const FULL = `
schema = 1

[network]
outbound = ["api.payments.example", "*.example.org", "smtp.example.net:587"]
public = ["shop.example.com"]

[capabilities]
postgres = true
blobstore = false
keyvalue = { buckets = ["sessions", "carts"] }
messaging = true
platform = ["identity", "insight"]

[[call]]
app = "billing"
subject = "billing.invoice.create"

[[service]]
name = "pdf"
runtime = "native"

[[service]]
name = "thumbs"
runtime = "wasm"
`;

function errors(result: ParseResult): ManifestError[] {
  if (!("errors" in result)) throw new Error(`expected errors, got ${JSON.stringify(result)}`);
  return result.errors;
}

function only(text: string): ManifestError {
  const list = errors(parseAppManifest(text));
  expect(list).toHaveLength(1);
  return list[0]!;
}

function outbound(entry: string): string {
  return `schema = 1\n[network]\noutbound = [${JSON.stringify(entry)}]\n`;
}

describe("parseAppManifest: valid files", () => {
  test("the smallest manifest denies everything", () => {
    expect(parseAppManifest("schema = 1\n")).toEqual({ manifest: { schema: 1 }, warnings: [] });
  });

  test("every section", () => {
    expect(parseAppManifest(FULL)).toEqual({
      manifest: {
        schema: 1,
        network: {
          outbound: ["api.payments.example", "*.example.org", "smtp.example.net:587"],
          public: ["shop.example.com"],
        },
        capabilities: {
          postgres: true,
          blobstore: false,
          keyvalue: { buckets: ["sessions", "carts"] },
          messaging: true,
          platform: ["identity", "insight"],
        },
        call: [{ app: "billing", subject: "billing.invoice.create" }],
        service: [
          { name: "pdf", runtime: "native" },
          { name: "thumbs", runtime: "wasm" },
        ],
      },
      warnings: [],
    });
  });

  test("a bun service passes with a warning", () => {
    const result = parseAppManifest('schema = 1\n[[service]]\nname = "render"\nruntime = "bun"\n');
    expect(result).toEqual({
      manifest: { schema: 1, service: [{ name: "render", runtime: "bun" }] },
      warnings: [{ code: "bun-exception", path: "service[0].runtime", message: expect.stringContaining("exception") }],
    });
  });
});

describe("parseAppManifest: refused files", () => {
  test("missing schema", () => {
    expect(only('[network]\noutbound = ["api.example.com"]\n')).toMatchObject({ code: "required", path: "schema" });
  });

  test("another schema version stops the check", () => {
    expect(only("schema = 2\nanything = true\n")).toMatchObject({ code: "schema-version", path: "schema" });
  });

  test("schema as a float or string", () => {
    expect(only("schema = 1.0\n")).toMatchObject({ code: "type", path: "schema" });
    expect(only('schema = "1"\n')).toMatchObject({ code: "type", path: "schema" });
  });

  test("unknown fields at every level, with a hint", () => {
    const list = errors(
      parseAppManifest(
        'schema = 1\nname = "x"\n[network]\noutbond = []\n[capabilities]\nredis = true\n[[service]]\nname = "a"\nruntime = "wasm"\nimage = "x"\n',
      ),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["unknown-field", "name"],
      ["unknown-field", "network.outbond"],
      ["unknown-field", "capabilities.redis"],
      ["unknown-field", "service[0].image"],
    ]);
    expect(list[1]!.message).toContain("did you mean outbound?");
    expect(list[0]!.message).toContain("allowed: schema, network");
  });

  test("TOML syntax errors carry line and column", () => {
    expect(only("schema = 1\n[network\n")).toMatchObject({ code: "toml", path: "", line: 2 });
    expect(only("schema = 1\nschema = 1\n")).toMatchObject({ code: "toml", line: 2 });
  });

  test("an oversized file is refused before parsing", () => {
    expect(only(`schema = 1\n# ${"x".repeat(MAX_MANIFEST_BYTES)}\n`)).toMatchObject({ code: "too-large" });
  });

  test("every error is reported, not only the first", () => {
    const list = errors(parseAppManifest('[network]\noutbound = ["*", "a.example.com:0"]\npublic = ["*.example.com"]\n'));
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["required", "schema"],
      ["wildcard", "network.outbound[0]"],
      ["port", "network.outbound[1]"],
      ["domain", "network.public[0]"],
    ]);
  });
});

describe("network.outbound", () => {
  test.each([
    ["*", "wildcard"],
    ["*:443", "wildcard"],
    ["*.*.example.com", "wildcard"],
    ["**.example.com", "wildcard"],
    ["a.*.example.com", "wildcard"],
    ["api*.example.com", "wildcard"],
    ["*.com", "wildcard"],
    ["api.example.com:0", "port"],
    ["api.example.com:65536", "port"],
    ["api.example.com:0443", "port"],
    ["api.example.com:", "port"],
    ["api.example.com:https", "port"],
    ["10.0.0.1", "host"],
    ["10.0.0.1:5432", "host"],
    ["::1", "host"],
    ["localhost", "host"],
    ["API.example.com", "host"],
    ["-api.example.com", "host"],
    ["api..example.com", "host"],
    ["api.example.com.", "host"],
    ["example.123", "host"],
    ["", "host"],
  ])("refuses %p (%s)", (entry, code) => {
    expect(only(outbound(entry))).toMatchObject({ code, path: "network.outbound[0]" });
  });

  test("duplicates and non-strings", () => {
    const list = errors(parseAppManifest('schema = 1\n[network]\noutbound = ["a.example.com", "a.example.com", 443]\n'));
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["duplicate", "network.outbound[1]"],
      ["type", "network.outbound[2]"],
    ]);
  });

  test("outboundHost splits valid entries", () => {
    expect(outboundHost("api.example.com")).toEqual({ host: "api.example.com", port: 443, wildcard: false });
    expect(outboundHost("*.example.com:8443")).toEqual({ host: "*.example.com", port: 8443, wildcard: true });
    expect(() => outboundHost("*")).toThrow("bare *");
  });
});

describe("capabilities, call and service", () => {
  test("capability types", () => {
    const list = errors(
      parseAppManifest(
        'schema = 1\n[capabilities]\npostgres = "yes"\nkeyvalue = { buckets = [] }\nmessaging = { streams = ["Orders"], extra = 1 }\n',
      ),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["type", "capabilities.postgres"],
      ["required", "capabilities.keyvalue.buckets"],
      ["unknown-field", "capabilities.messaging.extra"],
      ["name", "capabilities.messaging.streams[0]"],
    ]);
  });

  test("stores the backup leaves out are named among the app's own", () => {
    const text = (keyvalue: string, messaging: string) =>
      `schema = 1\n[capabilities]\nkeyvalue = ${keyvalue}\nmessaging = ${messaging}\n`;
    expect(
      parseAppManifest(
        text('{ buckets = ["carts", "cache"], no_backup = ["cache"] }', '{ streams = ["orders"], no_backup = [] }'),
      ),
    ).toEqual({
      manifest: {
        schema: 1,
        capabilities: {
          keyvalue: { buckets: ["carts", "cache"], no_backup: ["cache"] },
          messaging: { streams: ["orders"], no_backup: [] },
        },
      },
      warnings: [],
    });
    const list = errors(
      parseAppManifest(
        text('{ buckets = ["carts"], no_backup = ["cart", "carts", "carts"] }', '{ streams = ["orders"], no_backup = true }'),
      ),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["incompatible", "capabilities.keyvalue.no_backup[0]"],
      ["duplicate", "capabilities.keyvalue.no_backup[2]"],
      ["type", "capabilities.messaging.no_backup"],
    ]);
    expect(only('schema = 1\n[capabilities]\nkeyvalue = { no_backup = ["cache"] }\n')).toMatchObject({
      code: "required",
      path: "capabilities.keyvalue.buckets",
    });
  });

  test("platform capabilities: every known name passes", () => {
    expect(parseAppManifest('schema = 1\n[capabilities]\nplatform = ["identity", "delivery", "insight", "secrets"]\n')).toEqual({
      manifest: { schema: 1, capabilities: { platform: ["identity", "delivery", "insight", "secrets"] } },
      warnings: [],
    });
    // The capability sets values, the table reads them: neither asks for the other.
    expect(parseAppManifest('schema = 1\n[capabilities]\nplatform = ["secrets"]\n')).toEqual({ manifest: { schema: 1, capabilities: { platform: ["secrets"] } }, warnings: [] });
    expect(parseAppManifest('schema = 1\n[secrets]\nmail-key = "send mail"\n')).toEqual({ manifest: { schema: 1, secrets: { "mail-key": "send mail" } }, warnings: [] });
    expect(parseAppManifest("schema = 1\n[capabilities]\nplatform = []\n")).toEqual({
      manifest: { schema: 1, capabilities: { platform: [] } },
      warnings: [],
    });
  });

  test("platform capabilities: unknown names, duplicates and wrong types are refused", () => {
    const list = errors(
      parseAppManifest('schema = 1\n[capabilities]\nplatform = ["identity", "billing", "Identity", "identity", 1]\n'),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["platform-capability", "capabilities.platform[1]"],
      ["platform-capability", "capabilities.platform[2]"],
      ["duplicate", "capabilities.platform[3]"],
      ["type", "capabilities.platform[4]"],
    ]);
    expect(list[0]!.message).toContain("identity, delivery, insight, secrets");
    expect(only('schema = 1\n[capabilities]\nplatform = "identity"\n')).toMatchObject({
      code: "type",
      path: "capabilities.platform",
    });
  });

  test("call entries", () => {
    const list = errors(
      parseAppManifest(
        'schema = 1\n[[call]]\napp = "pdf"\nsubject = "pdf.>"\n[[call]]\nsubject = "x"\n[[call]]\napp = "pdf"\nsubject = "pdf render"\n',
      ),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["subject", "call[0].subject"],
      ["required", "call[1].app"],
      ["subject", "call[2].subject"],
    ]);
  });

  test("a single [call] table instead of [[call]]", () => {
    expect(only('schema = 1\n[call]\napp = "pdf"\nsubject = "pdf.render"\n')).toMatchObject({ code: "type", path: "call" });
  });

  test("duplicate calls and services", () => {
    const list = errors(
      parseAppManifest(
        'schema = 1\n[[call]]\napp = "a"\nsubject = "s"\n[[call]]\napp = "a"\nsubject = "s"\n[[service]]\nname = "x"\nruntime = "wasm"\n[[service]]\nname = "x"\nruntime = "native"\n',
      ),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["duplicate", "call[1]"],
      ["duplicate", "service[1].name"],
    ]);
  });

  test("service runtime and name", () => {
    const list = errors(parseAppManifest('schema = 1\n[[service]]\nname = "PDF"\nruntime = "node"\n[[service]]\nname = "x"\n'));
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["name", "service[0].name"],
      ["runtime", "service[0].runtime"],
      ["required", "service[1].runtime"],
    ]);
  });
});

const GOOD_ADDRESSES = [
  "https://shop.example.com/app/callback",
  "https://shop.example.com/app/",
  "https://shop.example.com/authors",
  "com.example.shop:/callback",
];
const BAD_ADDRESSES = [
  "http://shop.example.com/app/callback",
  "https://shop.example.com:8443/app",
  "https://user@shop.example.com/app",
  "https://shop.example.com/app?next=1",
  "https://shop.example.com/app#x",
  "https://shop.example.com/a/../b",
  "https://shop.example.com//app",
  "https://shop.example.com/%2e%2e/app",
  "https://shop.example.com",
  "https://shop.example.com/",
  "com.example.shop:/",
  "https://shop.example.com/auth",
  "https://shop.example.com/auth/callback",
  "https://*.example.com/app",
  "HTTPS://shop.example.com/app",
  "com.example.shop://callback",
  "com.example.shop:callback",
  "shop:/callback",
  "javascript:/alert",
  "Com.Example.Shop:/callback",
  "",
];
const login = (native: string) => `schema = 1
[network]
public = ["shop.example.com"]
[capabilities]
postgres = true
[login]
users = "team"
native = [${JSON.stringify(native)}]
`;

describe("[login]", () => {
  test("users alone, and with the phone's addresses", () => {
    const parsed = parseAppManifest('schema = 1\n[capabilities]\npostgres = true\n[login]\nusers = "team"\n');
    expect(parsed).toEqual({ manifest: { schema: 1, capabilities: { postgres: true }, login: { users: "team" } }, warnings: [] });
    for (const entry of GOOD_ADDRESSES) expect(parseAppManifest(login(entry))).toMatchObject({ manifest: { login: { users: "team", native: [entry] } } });
  });

  test("an address that is not the app's own, or not one plain form", () => {
    for (const entry of BAD_ADDRESSES) expect([entry, errors(parseAppManifest(login(entry))).map((e) => [e.code, e.path])]).toEqual([entry, [["login-address", "login.native[0]"]]]);
    expect(only(login("https://other.example.com/app")).message).toContain('"other.example.com" is not one of the domains in network.public');
    expect(only(login("http://shop.example.com/app")).message).toContain("use https");
    expect(only(login("https://shop.example.com")).message).toContain("must end in a plain path such as /app/callback");
  });

  test("own users, unknown ones, none", () => {
    const users = (line: string) => only(`schema = 1\n[capabilities]\npostgres = true\n[login]\n${line}\n`);
    expect(users('users = "own"')).toMatchObject({ code: "login-users", path: "login.users", message: expect.stringContaining("not supported yet") });
    expect(users('users = "everybody"')).toMatchObject({ code: "login-users", path: "login.users" });
    expect(users("")).toMatchObject({ code: "required", path: "login.users" });
    expect(users('users = "team"\nroles = ["owner"]')).toMatchObject({ code: "unknown-field", path: "login.roles" });
    expect(users('users = "team"\nnative = "com.example.shop:/callback"')).toMatchObject({ code: "type", path: "login.native" });
  });

  test("not without Postgres, not on a static site, not as a plain value", () => {
    expect(only('schema = 1\n[login]\nusers = "team"\n')).toMatchObject({ code: "incompatible", path: "login", message: expect.stringContaining("postgres = true") });
    expect(only('schema = 1\n[capabilities]\npostgres = false\n[login]\nusers = "team"\n')).toMatchObject({ code: "incompatible", path: "login" });
    expect(only('schema = 1\nkind = "static"\n[login]\nusers = "team"\n')).toMatchObject({ code: "incompatible", path: "login" });
    expect(only("schema = 1\nlogin = true\n[capabilities]\npostgres = true\n")).toMatchObject({ code: "type", path: "login" });
  });
});

describe("[postgres]", () => {
  const toml = (lines: string, capability = "postgres = true") => `schema = 1\n[capabilities]\n${capability}\n[postgres]\n${lines}\n`;

  test("the form of the password file the app reads, or nothing about it", () => {
    for (const form of PASSWORD_FILE_FORMS) {
      expect(parseAppManifest(toml(`password_file = ${form}`))).toEqual({ manifest: { schema: 1, capabilities: { postgres: true }, postgres: { password_file: form } }, warnings: [] });
    }
    expect(parseAppManifest(toml(""))).toMatchObject({ manifest: { postgres: {} } });
    // An app from before the field, and one without a database.
    expect(parseAppManifest("schema = 1\n[capabilities]\npostgres = true\n")).toEqual({ manifest: { schema: 1, capabilities: { postgres: true } }, warnings: [] });
    expect("manifest" in parseAppManifest("schema = 1\n")).toBe(true);
  });

  test("an unknown form is refused, and the error says what the known one is", () => {
    for (const form of ["1", "3", "0", "-2", "20000000000000000002"]) {
      const error = only(toml(`password_file = ${form}`));
      expect(error).toMatchObject({ code: "password-file", path: "postgres.password_file" });
      expect(error.message).toStartWith(`form ${form} is not known; expected 2, and only with code that reads it: the password now in line 1`);
    }
    for (const value of ['"2"', "2.0", "true", "[2]"]) expect([value, only(toml(`password_file = ${value}`))]).toMatchObject([value, { code: "type", path: "postgres.password_file", message: expect.stringContaining("expected the integer 2") }]);
    expect(only(toml("passwordfile = 2"))).toMatchObject({ code: "unknown-field", path: "postgres.passwordfile", message: expect.stringContaining("did you mean password_file?") });
  });

  test("not without a database, not on a static site, not as a plain value", () => {
    for (const text of ["schema = 1\n[postgres]\npassword_file = 2\n", toml("password_file = 2", "postgres = false"), toml("password_file = 2", "blobstore = true")]) {
      expect(only(text)).toMatchObject({ code: "incompatible", path: "postgres", message: expect.stringContaining("postgres = true") });
    }
    expect(only('schema = 1\nkind = "static"\n[postgres]\npassword_file = 2\n')).toMatchObject({ code: "incompatible", path: "postgres" });
    expect(only("schema = 1\npostgres = true\n[capabilities]\npostgres = true\n")).toMatchObject({ code: "type", path: "postgres" });
  });
});

const GOOD_REASONS = ["send mail", "send mail through the provider, sender@example.com", `x ${"y".repeat(MAX_SECRET_REASON - 2)}`, `x ${"\u{1F511}".repeat(MAX_SECRET_REASON - 2)}`];
const BAD_REASONS = ["", " ", "sk_live_4242", "send ", " send mail", "send\nmail now", "send\tmail", "send mail\u0007", "send\u2028mail now", `x ${"y".repeat(MAX_SECRET_REASON - 1)}`, `x ${"\u{1F511}".repeat(MAX_SECRET_REASON - 1)}`];
const secretsToml = (reason: string) => `schema = 1\n[secrets]\nmail-key = ${JSON.stringify(reason).replaceAll("\u2028", "\\u2028")}\n`;

describe("[secrets]", () => {
  test("names each secret with what it is for", () => {
    for (const reason of GOOD_REASONS) expect(parseAppManifest(secretsToml(reason))).toEqual({ manifest: { schema: 1, secrets: { "mail-key": reason } }, warnings: [] });
    expect(parseAppManifest("schema = 1\n[secrets]\n")).toEqual({ manifest: { schema: 1, secrets: {} }, warnings: [] });
  });

  test("refuses a reason that may be the value, and does not repeat it", () => {
    for (const reason of BAD_REASONS) {
      const error = only(secretsToml(reason));
      expect([reason, error.code, error.path]).toEqual([reason, "secret-reason", "secrets"]);
      expect(error.message).toStartWith("entry 1 of the table: ");
      if (reason.trim() !== "") expect(error.message).not.toContain(reason);
    }
  });

  test("repeats nothing that stands in the place of a name, and says which entry it is", () => {
    const first = 'mail-key = "send mail"\n';
    for (const [value, entries] of [
      ["HUNTERvalue", 'HUNTERvalue = "send mail"'],
      ["HUNTERvalue", 'HUNTERvalue = "HUNTERvalue"'],
      ["HUNTER value", '"HUNTER value" = "mail-key"'],
      ["HUNTER", "HUNTER.value = 1"],
      ["hunter2", 'hunter2 = "mail-key"'],
      ["hunter2", "hunter2 = true"],
      ["hunter2", "hunter2.value = 1"],
      ["4242", '4242 = "send mail"'],
    ] as const) {
      const error = only(`schema = 1\n[secrets]\n${first}${entries}\n`);
      expect(JSON.stringify(error)).not.toContain(value);
      expect([entries, error.path]).toEqual([entries, "secrets"]);
      expect(error.message).toStartWith(value === "4242" ? "an entry whose name has digits alone: " : "entry 2 of the table: ");
    }
  });

  test("refuses other names, other types, too many, and a static site", () => {
    expect(only('schema = 1\n[secrets]\nMAIL_KEY = "send mail"\n')).toMatchObject({ code: "name", path: "secrets" });
    expect(only("schema = 1\n[secrets]\nmail-key = true\n")).toMatchObject({ code: "type", path: "secrets" });
    expect(only('schema = 1\nsecrets = ["mail-key"]\n')).toMatchObject({ code: "type", path: "secrets" });
    const many = (count: number) => `schema = 1\n[secrets]\n${Array.from({ length: count }, (_, i) => `key-${i} = "for number ${i}"\n`).join("")}`;
    expect("manifest" in parseAppManifest(many(MAX_SECRETS))).toBe(true);
    expect(only(many(MAX_SECRETS + 1))).toMatchObject({ code: "range", path: "secrets" });
    expect(only('schema = 1\nkind = "static"\n[secrets]\nmail-key = "send mail"\n')).toMatchObject({ code: "incompatible", path: "secrets" });
  });
});

describe("schema/app.v1.json agrees with the parser", () => {
  type Node = {
    properties?: Record<string, Node>;
    items?: Node;
    oneOf?: Node[];
    allOf?: { if?: Node; then?: Node; else?: Node }[];
    not?: Node;
    required?: string[];
    const?: unknown;
    minimum?: number;
    maximum?: number;
    maxItems?: number;
    pattern?: string;
    default?: unknown;
  };
  const root = schema as unknown as Node;
  const props = (node: Node | undefined) => Object.keys(node?.properties ?? {});
  const p = root.properties!;

  test("the same fields", () => {
    expect(props(root)).toEqual([...KNOWN_FIELDS.root]);
    expect(props(p["network"])).toEqual([...KNOWN_FIELDS.network]);
    expect(props(p["capabilities"])).toEqual([...KNOWN_FIELDS.capabilities]);
    expect(props(p["capabilities"]!.properties!["keyvalue"]!.oneOf![1])).toEqual([...KNOWN_FIELDS.keyvalue]);
    expect(props(p["capabilities"]!.properties!["messaging"]!.oneOf![1])).toEqual([...KNOWN_FIELDS.messaging]);
    expect(props(p["call"]!.items)).toEqual([...KNOWN_FIELDS.call]);
    expect(props(p["service"]!.items)).toEqual([...KNOWN_FIELDS.service]);
    expect(props(p["static"])).toEqual([...KNOWN_FIELDS.static]);
    expect(props(p["scaling"])).toEqual([...KNOWN_FIELDS.scaling]);
    expect(props(p["login"])).toEqual([...KNOWN_FIELDS.login]);
    expect(props(p["postgres"])).toEqual([...KNOWN_FIELDS.postgres]);
  });

  test("the same app kinds", () => {
    const kind = p["kind"] as Node & { enum: string[] };
    expect(kind.enum).toEqual([...APP_KINDS]);
  });

  test("the same login: whose users, its addresses, what it needs", () => {
    const users = p["login"]!.properties!["users"] as Node & { enum: string[] };
    expect(users.enum).toEqual([...LOGIN_USERS]);
    expect(p["login"]!.required).toEqual(["users"]);
    const pattern = new RegExp(p["login"]!.properties!["native"]!.items!.pattern!);
    for (const entry of [...GOOD_ADDRESSES, ...BAD_ADDRESSES]) expect([entry, pattern.test(entry)]).toEqual([entry, "manifest" in parseAppManifest(login(entry))]);
    const needs = root.allOf?.[1];
    expect(needs?.if).toEqual({ required: ["login"] });
    expect(needs?.then).toEqual({ required: ["capabilities"], properties: { capabilities: { required: ["postgres"], properties: { postgres: { const: true } } } } });
    expect(root.allOf?.[0]?.then?.properties?.["login"] as unknown).toBe(false);
  });

  test("the same forms of the password file, and what the table needs", () => {
    const form = p["postgres"]!.properties!["password_file"] as Node & { enum: number[] };
    expect(form.enum).toEqual([...PASSWORD_FILE_FORMS]);
    expect(p["postgres"]!.required).toBeUndefined();
    const needs = root.allOf?.[2];
    expect(needs?.if).toEqual({ required: ["postgres"] });
    expect(needs?.then).toEqual(root.allOf?.[1]?.then as Node);
    expect(root.allOf?.[0]?.then?.properties?.["postgres"] as unknown).toBe(false);
  });

  test("the same secrets: how many, and what a reason is", () => {
    const secrets = p["secrets"] as unknown as { maxProperties: number; propertyNames: unknown; additionalProperties: { maxLength: number; pattern: string } };
    expect(secrets.maxProperties).toBe(MAX_SECRETS);
    // The TOML parser refuses this one name before ours sees it.
    expect(secrets.propertyNames).toEqual({ $ref: "#/$defs/name", not: { const: "constructor" } });
    expect("errors" in parseAppManifest('schema = 1\n[secrets]\nconstructor = "send mail"\n')).toBe(true);
    const { maxLength, pattern } = secrets.additionalProperties;
    expect(maxLength).toBe(MAX_SECRET_REASON);
    for (const reason of [...GOOD_REASONS, ...BAD_REASONS]) expect([reason, [...reason].length <= maxLength && new RegExp(pattern, "u").test(reason)]).toEqual([reason, "manifest" in parseAppManifest(secretsToml(reason))]);
    expect(root.allOf?.[0]?.then?.properties?.["secrets"] as unknown).toBe(false);
  });

  test("the same platform capabilities", () => {
    const platform = p["capabilities"]!.properties!["platform"] as Node & { items: { enum: string[] } };
    expect(platform.items.enum).toEqual([...PLATFORM_CAPABILITIES]);
  });

  test("the same verdict on outbound entries", () => {
    const pattern = new RegExp(p["network"]!.properties!["outbound"]!.items!.pattern!);
    const entries = [
      "api.example.com",
      "*.example.com",
      "a-b.example.co.uk:8443",
      "x.example.com:65535",
      "*",
      "*.*.example.com",
      "*.com",
      "api.example.com:65536",
      "api.example.com:0",
      "10.0.0.1",
      "localhost",
      "API.example.com",
      "-a.example.com",
    ];
    for (const entry of entries) {
      expect([entry, pattern.test(entry)]).toEqual([entry, "manifest" in parseAppManifest(outbound(entry))]);
    }
  });

  test("the same defaults", () => {
    expect(p["kind"]!.default).toBe(DEFAULT_APP_KIND);
    expect(p["static"]!.properties!["dir"]!.default).toBe(DEFAULT_STATIC_DIR);
    expect(p["static"]!.properties!["spa"]!.default).toBe(DEFAULT_STATIC_SPA);
  });

  test("the same verdict on static.dir entries", () => {
    const pattern = new RegExp(p["static"]!.properties!["dir"]!.pattern!);
    const entries = [
      "dist",
      ".well-known/public",
      "a/b-c_1.0",
      "_site",
      "-rf",
      "dist/-rf",
      "dist;id",
      "dist/$(id)",
      " .. ",
      "dist*",
      "~user",
      "dist\u0085",
      "dist\u202e",
      "..",
      ".",
      "../dist",
      "dist/../other",
      "..hidden",
      "/dist",
      "dist/",
      "a//b",
      "a\\b",
      "dist\u0000",
      "C:dist",
      "",
    ];
    for (const entry of entries) {
      const parsed = parseAppManifest(`schema = 1\nkind = "static"\n[static]\ndir = ${JSON.stringify(entry)}\n`);
      expect([entry, pattern.test(entry)]).toEqual([entry, "manifest" in parsed]);
    }
  });

  test("the same scaling bounds and cross-field rules", () => {
    const scalingProps = p["scaling"]!.properties!;
    expect([scalingProps["idle_seconds"]!.minimum, scalingProps["idle_seconds"]!.maximum]).toEqual([
      MIN_IDLE_SECONDS,
      MAX_IDLE_SECONDS,
    ]);
    expect([scalingProps["min_replicas"]!.minimum, scalingProps["min_replicas"]!.maximum]).toEqual([
      MIN_REPLICAS,
      MAX_REPLICAS,
    ]);
    expect([scalingProps["max_replicas"]!.minimum, scalingProps["max_replicas"]!.maximum]).toEqual([
      MIN_MAX_REPLICAS,
      MAX_REPLICAS,
    ]);

    // Root kind cross-field rule: static forbids dynamic fields; non-static forbids static.
    const kindRule = root.allOf?.[0];
    expect(kindRule?.if).toEqual({ properties: { kind: { const: "static" } }, required: ["kind"] });
    expect(kindRule?.then?.not).toEqual({ required: ["scaling"] });
    expect(kindRule?.then?.properties?.["network"]?.properties?.["outbound"]?.maxItems).toBe(0);
    expect(kindRule?.then?.properties?.["capabilities"]?.properties).toEqual({
      postgres: { const: false },
      blobstore: { const: false },
      keyvalue: { const: false },
      messaging: { const: false },
      platform: { maxItems: 0 },
    });
    expect(kindRule?.then?.properties?.["call"]?.maxItems).toBe(0);
    expect(kindRule?.then?.properties?.["service"]?.maxItems).toBe(0);
    expect(kindRule?.else).toEqual({ not: { required: ["static"] } });

    // Scaling scale_to_zero cross-field rule.
    const scalingRule = p["scaling"]?.allOf?.[0];
    expect(scalingRule?.if).toEqual({ properties: { scale_to_zero: { const: true } }, required: ["scale_to_zero"] });
    expect(scalingRule?.then).toEqual({ properties: { min_replicas: { const: 0 } } });
    expect(scalingRule?.else).toEqual({
      not: { required: ["idle_seconds"] },
      properties: { min_replicas: { minimum: 1 } },
    });
  });
});

describe("kind, [static] and [scaling]", () => {
  test("kind = service works explicitly and with scaling", () => {
    expect(
      parseAppManifest(`
schema = 1
kind = "service"

[scaling]
scale_to_zero = true
idle_seconds = 300
max_replicas = 5
`),
    ).toEqual({
      manifest: {
        schema: 1,
        kind: "service",
        scaling: { scale_to_zero: true, idle_seconds: 300, min_replicas: 0, max_replicas: 5 },
      },
      warnings: [],
    });
  });

  test("kind = static defaults static.dir to dist and static.spa to false", () => {
    expect(parseAppManifest('schema = 1\nkind = "static"\n')).toEqual({
      manifest: { schema: 1, kind: "static", static: { dir: "dist", spa: false } },
      warnings: [],
    });
  });

  test("kind = static with custom [static] and public domains", () => {
    expect(
      parseAppManifest(`
schema = 1
kind = "static"

[network]
public = ["docs.example.com"]

[static]
dir = "web/dist"
spa = true
`),
    ).toEqual({
      manifest: {
        schema: 1,
        kind: "static",
        network: { public: ["docs.example.com"] },
        static: { dir: "web/dist", spa: true },
      },
      warnings: [],
    });
  });

  test("invalid kind values are refused", () => {
    expect(only('schema = 1\nkind = "worker"\n')).toMatchObject({ code: "kind", path: "kind" });
    expect(only("schema = 1\nkind = 1\n")).toMatchObject({ code: "type", path: "kind" });
  });

  test("[static] is refused on service apps (explicit or default)", () => {
    expect(only('schema = 1\n[static]\ndir = "dist"\n')).toMatchObject({ code: "incompatible", path: "static" });
    expect(only('schema = 1\nkind = "service"\n[static]\ndir = "dist"\n')).toMatchObject({
      code: "incompatible",
      path: "static",
    });
  });

  test.each([
    "",
    "/",
    "/dist",
    "..",
    "../dist",
    "dist/../other",
    "dist/..",
    "..hidden",
    ".",
    "./dist",
    "dist/",
    "a//b",
    "a\\b",
    "-rf",
    "dist/-rf",
    "dist;id",
    "dist/$(id)",
    " .. ",
    "dist*",
    "~",
    "dist\u0000",
    "dist\n",
    "dist\u0085",
    "dist\u202e",
    "C:dist",
    "   ",
    "a".repeat(256),
  ])("static.dir refuses unsafe path %p", (dir) => {
    const result = parseAppManifest(`schema = 1\nkind = "static"\n[static]\ndir = ${JSON.stringify(dir)}\n`);
    expect(errors(result)).toEqual([expect.objectContaining({ code: "path", path: "static.dir" })]);
  });

  test.each(["dist", ".well-known/public", "a/b-c_1.0", "_site"])("static.dir accepts safe path %p", (dir) => {
    expect(parseAppManifest(`schema = 1\nkind = "static"\n[static]\ndir = ${JSON.stringify(dir)}\n`)).toEqual({
      manifest: { schema: 1, kind: "static", static: { dir, spa: false } },
      warnings: [],
    });
  });

  test("static field types and unknown fields", () => {
    const list = errors(parseAppManifest('schema = 1\nkind = "static"\n[static]\ndir = 123\nspa = "yes"\nextra = true\n'));
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["unknown-field", "static.extra"],
      ["type", "static.dir"],
      ["type", "static.spa"],
    ]);
  });

  test("kind = static refuses incompatible dynamic-only capabilities and scaling", () => {
    const list = errors(
      parseAppManifest(`
schema = 1
kind = "static"

[network]
outbound = ["api.example.com"]
public = ["site.example.com"]

[capabilities]
postgres = true
blobstore = true
keyvalue = { buckets = ["sessions"] }
messaging = true
platform = ["identity"]

[[call]]
app = "billing"
subject = "billing.create"

[[service]]
name = "worker"
runtime = "native"

[scaling]
scale_to_zero = true
idle_seconds = 300
`),
    );
    expect(list.map((e) => [e.code, e.path])).toEqual([
      ["incompatible", "scaling"],
      ["incompatible", "capabilities.postgres"],
      ["incompatible", "capabilities.blobstore"],
      ["incompatible", "capabilities.keyvalue"],
      ["incompatible", "capabilities.messaging"],
      ["incompatible", "capabilities.platform"],
      ["incompatible", "call"],
      ["incompatible", "service"],
      ["incompatible", "network.outbound"],
    ]);
  });

  test("kind = static allows explicit false dynamic flags", () => {
    expect(
      parseAppManifest('schema = 1\nkind = "static"\n[capabilities]\npostgres = false\nkeyvalue = false\n'),
    ).toEqual({
      manifest: {
        schema: 1,
        kind: "static",
        capabilities: { postgres: false, keyvalue: false },
        static: { dir: "dist", spa: false },
      },
      warnings: [],
    });
  });

  test("[scaling] accepts valid bounds and default service kind", () => {
    expect(
      parseAppManifest(`
schema = 1
[scaling]
scale_to_zero = true
idle_seconds = 60
min_replicas = 0
max_replicas = 10
`),
    ).toEqual({
      manifest: {
        schema: 1,
        scaling: { scale_to_zero: true, idle_seconds: 60, min_replicas: 0, max_replicas: 10 },
      },
      warnings: [],
    });

    expect(
      parseAppManifest(`
schema = 1
[scaling]
scale_to_zero = false
min_replicas = 2
max_replicas = 4
`),
    ).toEqual({
      manifest: {
        schema: 1,
        scaling: { scale_to_zero: false, min_replicas: 2, max_replicas: 4 },
      },
      warnings: [],
    });

    expect(
      parseAppManifest(`
schema = 1
[scaling]
min_replicas = 1
max_replicas = 3
`),
    ).toEqual({
      manifest: {
        schema: 1,
        scaling: { min_replicas: 1, max_replicas: 3 },
      },
      warnings: [],
    });
  });

  test("[scaling] refuses out-of-range, non-integer and inconsistent values", () => {
    expect(only("schema = 1\n[scaling]\nscale_to_zero = true\nidle_seconds = 59\n")).toMatchObject({
      code: "range",
      path: "scaling.idle_seconds",
    });
    expect(only("schema = 1\n[scaling]\nscale_to_zero = true\nidle_seconds = 3601\n")).toMatchObject({
      code: "range",
      path: "scaling.idle_seconds",
    });
    expect(only("schema = 1\n[scaling]\nscale_to_zero = true\nidle_seconds = 120.5\n")).toMatchObject({
      code: "type",
      path: "scaling.idle_seconds",
    });
    expect(only("schema = 1\n[scaling]\nmin_replicas = -1\n")).toMatchObject({ code: "range", path: "scaling.min_replicas" });
    expect(only("schema = 1\n[scaling]\nmax_replicas = 0\n")).toMatchObject({ code: "range", path: "scaling.max_replicas" });
    expect(only("schema = 1\n[scaling]\nmax_replicas = 11\n")).toMatchObject({ code: "range", path: "scaling.max_replicas" });
    expect(only("schema = 1\n[scaling]\nmin_replicas = 4\nmax_replicas = 2\n")).toMatchObject({
      code: "range",
      path: "scaling.min_replicas",
    });
    expect(only("schema = 1\n[scaling]\nscale_to_zero = true\nmin_replicas = 1\n")).toMatchObject({
      code: "incompatible",
      path: "scaling.min_replicas",
    });
    expect(only("schema = 1\n[scaling]\nscale_to_zero = false\nidle_seconds = 300\n")).toMatchObject({
      code: "incompatible",
      path: "scaling.idle_seconds",
    });
    expect(only("schema = 1\n[scaling]\nscale_to_zero = false\nmin_replicas = 0\n")).toMatchObject({
      code: "incompatible",
      path: "scaling.min_replicas",
    });
    expect(only("schema = 1\n[scaling]\nidle_seconds = 300\n")).toMatchObject({
      code: "incompatible",
      path: "scaling.idle_seconds",
    });
    expect(only("schema = 1\n[scaling]\nmin_replicas = 0\n")).toMatchObject({
      code: "incompatible",
      path: "scaling.min_replicas",
    });
  });
});
