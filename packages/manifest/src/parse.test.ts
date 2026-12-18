import { describe, expect, test } from "bun:test";
import schema from "../schema/app.v1.json";
import { KNOWN_FIELDS, MAX_MANIFEST_BYTES, PLATFORM_CAPABILITIES, outboundHost, parseAppManifest } from "./parse.ts";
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

  test("platform capabilities: every known name passes", () => {
    expect(parseAppManifest('schema = 1\n[capabilities]\nplatform = ["identity", "delivery", "insight"]\n')).toEqual({
      manifest: { schema: 1, capabilities: { platform: ["identity", "delivery", "insight"] } },
      warnings: [],
    });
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
    expect(list[0]!.message).toContain("identity, delivery, insight");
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

describe("schema/app.v1.json agrees with the parser", () => {
  type Node = { properties?: Record<string, Node>; items?: Node; oneOf?: Node[]; pattern?: string };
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
});
