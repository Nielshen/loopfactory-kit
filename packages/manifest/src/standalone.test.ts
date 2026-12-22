import { describe, expect, test } from "bun:test";
import { parseAppManifest } from "./parse.ts";
import { renderStandalone } from "./standalone.ts";
import type { AppManifestV1, KubeObject, StandaloneContext } from "./types.ts";

const CTX: StandaloneContext = { namespace: "shop", appName: "web" };
const LABELS = { "app.kubernetes.io/name": "web", "app.kubernetes.io/managed-by": "lf-manifest" };
const DNS = {
  to: [
    {
      namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } },
      podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
    },
  ],
  ports: [
    { protocol: "UDP", port: 53 },
    { protocol: "TCP", port: 53 },
  ],
};

function policy(objects: KubeObject[]): KubeObject {
  const found = objects.find((o) => o.kind === "NetworkPolicy");
  if (!found) throw new Error("no NetworkPolicy");
  return found;
}

function manifest(text: string): AppManifestV1 {
  const result = parseAppManifest(text);
  if ("errors" in result) throw new Error(JSON.stringify(result.errors));
  return result.manifest;
}

describe("renderStandalone", () => {
  test("the smallest manifest: one policy, DNS out, nothing in", () => {
    expect(renderStandalone({ schema: 1 }, CTX)).toEqual({
      podLabels: { "app.kubernetes.io/name": "web" },
      env: [],
      objects: [
        {
          apiVersion: "networking.k8s.io/v1",
          kind: "NetworkPolicy",
          metadata: { name: "web", namespace: "shop", labels: LABELS },
          spec: {
            podSelector: { matchLabels: { "app.kubernetes.io/name": "web" } },
            policyTypes: ["Ingress", "Egress"],
            ingress: [],
            egress: [DNS],
          },
        },
      ],
      warnings: [],
    });
  });

  test("outbound stays closed and each entry is a warning", () => {
    const result = renderStandalone(
      { schema: 1, network: { outbound: ["api.payments.example", "smtp.example.net:587"] } },
      CTX,
    );
    expect(policy(result.objects).spec["egress"]).toEqual([DNS]);
    expect(result.warnings).toEqual([
      { code: "outbound-not-enforced", path: "network.outbound[0]", message: expect.stringContaining("api.payments.example stays closed") },
      { code: "outbound-not-enforced", path: "network.outbound[1]", message: expect.stringContaining("smtp.example.net:587 stays closed") },
    ]);
    expect(result.warnings[0]!.message).toContain("cannot name hosts");
  });

  test("public domains add ingress, a Service and an Ingress with TLS", () => {
    const result = renderStandalone({ schema: 1, network: { public: ["shop.example.com", "www.example.com"] } }, { ...CTX, port: 3000 });
    expect(policy(result.objects).spec["ingress"]).toEqual([{ from: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port: 3000 }] }]);
    expect(result.objects.slice(1)).toEqual([
      {
        apiVersion: "v1",
        kind: "Service",
        metadata: { name: "web", namespace: "shop", labels: LABELS },
        spec: {
          selector: { "app.kubernetes.io/name": "web" },
          ports: [{ name: "http", protocol: "TCP", port: 80, targetPort: 3000 }],
        },
      },
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "Ingress",
        metadata: { name: "web", namespace: "shop", labels: LABELS },
        spec: {
          tls: [{ hosts: ["shop.example.com", "www.example.com"], secretName: "web-tls" }],
          rules: ["shop.example.com", "www.example.com"].map((host) => ({
            host,
            http: { paths: [{ path: "/", pathType: "Prefix", backend: { service: { name: "web", port: { name: "http" } } } }] },
          })),
        },
      },
    ]);
  });

  test("no public domains: no Service, no Ingress", () => {
    const kinds = renderStandalone({ schema: 1, capabilities: { postgres: true } }, CTX).objects.map((o) => o.kind);
    expect(kinds).toEqual(["NetworkPolicy"]);
  });

  test("postgres is wired from a Secret reference and opened inside the cluster", () => {
    const result = renderStandalone(
      { schema: 1, capabilities: { postgres: true } },
      { ...CTX, postgresUrlSecret: { name: "web-db" } },
    );
    expect(result.env).toEqual([{ name: "DATABASE_URL", valueFrom: { secretKeyRef: { name: "web-db", key: "url" } } }]);
    expect(policy(result.objects).spec["egress"]).toEqual([DNS, { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port: 5432 }] }]);
    expect(result.warnings).toEqual([]);
  });

  test("a Secret key can be named", () => {
    const result = renderStandalone(
      { schema: 1, capabilities: { postgres: true } },
      { ...CTX, postgresUrlSecret: { name: "web-db", key: "uri" } },
    );
    expect(result.env).toEqual([{ name: "DATABASE_URL", valueFrom: { secretKeyRef: { name: "web-db", key: "uri" } } }]);
  });

  test("postgres without a Secret stays closed with a warning", () => {
    const result = renderStandalone({ schema: 1, capabilities: { postgres: true } }, CTX);
    expect(result.env).toEqual([]);
    expect(policy(result.objects).spec["egress"]).toEqual([DNS]);
    expect(result.warnings).toEqual([{ code: "postgres-unwired", path: "capabilities.postgres", message: expect.any(String) }]);
  });

  test("a Secret without the postgres capability is not wired", () => {
    const result = renderStandalone({ schema: 1 }, { ...CTX, postgresUrlSecret: { name: "web-db" } });
    expect(result.env).toEqual([]);
    expect(policy(result.objects).spec["egress"]).toEqual([DNS]);
  });

  test("NATS is wired for keyvalue, messaging or a call, on the URL's port", () => {
    for (const m of [
      { schema: 1, capabilities: { keyvalue: true } },
      { schema: 1, capabilities: { messaging: { streams: ["orders"] } } },
      { schema: 1, call: [{ app: "billing", subject: "billing.invoice.create" }] },
    ] satisfies AppManifestV1[]) {
      const result = renderStandalone(m, { ...CTX, natsUrl: "nats://nats.nats:4223" });
      expect(result.env).toEqual([{ name: "NATS_URL", value: "nats://nats.nats:4223" }]);
      expect(policy(result.objects).spec["egress"]).toEqual([DNS, { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port: 4223 }] }]);
    }
  });

  test("NATS defaults to port 4222", () => {
    const result = renderStandalone({ schema: 1, capabilities: { keyvalue: true } }, { ...CTX, natsUrl: "tls://nats.example.com" });
    expect(policy(result.objects).spec["egress"]).toEqual([DNS, { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port: 4222 }] }]);
  });

  test("NATS without a URL stays closed with a warning; a URL without a need is not wired", () => {
    const unwired = renderStandalone({ schema: 1, capabilities: { messaging: true } }, CTX);
    expect(unwired.env).toEqual([]);
    expect(unwired.warnings).toEqual([{ code: "nats-unwired", path: "capabilities.messaging", message: expect.any(String) }]);
    const unused = renderStandalone({ schema: 1 }, { ...CTX, natsUrl: "nats://nats.nats:4222" });
    expect(unused.env).toEqual([]);
    expect(policy(unused.objects).spec["egress"]).toEqual([DNS]);
  });

  test("natsPort overrides the URL's port for the policy", () => {
    const result = renderStandalone({ schema: 1, capabilities: { keyvalue: true } }, { ...CTX, natsUrl: "nats://nats.nats:4222", natsPort: 14222 });
    expect(result.env).toEqual([{ name: "NATS_URL", value: "nats://nats.nats:4222" }]);
    expect(policy(result.objects).spec["egress"]).toEqual([DNS, { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port: 14222 }] }]);
  });

  test("ingressNamespace narrows ingress; ingressClassName is set on the Ingress", () => {
    const result = renderStandalone(
      { schema: 1, network: { public: ["shop.example.com"] } },
      { ...CTX, ingressNamespace: "ingress-nginx", ingressClassName: "nginx" },
    );
    expect(policy(result.objects).spec["ingress"]).toEqual([
      { from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "ingress-nginx" } } }], ports: [{ protocol: "TCP", port: 8080 }] },
    ]);
    expect(result.objects[2]!.spec["ingressClassName"]).toBe("nginx");
    const plain = renderStandalone({ schema: 1, network: { public: ["shop.example.com"] } }, CTX);
    expect("ingressClassName" in plain.objects[2]!.spec).toBe(false);
  });

  test("blobstore and services are reported, not rendered", () => {
    const result = renderStandalone(
      { schema: 1, capabilities: { blobstore: true }, service: [{ name: "pdf", runtime: "native" }] },
      CTX,
    );
    expect(result.objects.map((o) => o.kind)).toEqual(["NetworkPolicy"]);
    expect(result.warnings.map((w) => [w.code, w.path])).toEqual([
      ["blobstore-unsupported", "capabilities.blobstore"],
      ["service-not-rendered", "service[0]"],
    ]);
  });

  test("platform capabilities render nothing and each is a warning", () => {
    const plain = renderStandalone({ schema: 1 }, CTX);
    const result = renderStandalone(
      manifest('schema = 1\n[capabilities]\nplatform = ["identity", "delivery", "insight"]\n'),
      { ...CTX, natsUrl: "nats://nats.nats:4222" },
    );
    expect(result.objects).toEqual(plain.objects);
    expect(result.env).toEqual([]);
    expect(result.warnings.map((w) => [w.code, w.path])).toEqual([
      ["platform-capability-not-available", "capabilities.platform[0]"],
      ["platform-capability-not-available", "capabilities.platform[1]"],
      ["platform-capability-not-available", "capabilities.platform[2]"],
    ]);
    expect(result.warnings[0]!.message).toContain("identity");
  });

  test("a full app.toml: no literal connection string anywhere", () => {
    const result = renderStandalone(
      manifest(`
schema = 1
[network]
outbound = ["*.example.org"]
public = ["shop.example.com"]
[capabilities]
postgres = true
keyvalue = { buckets = ["sessions"] }
`),
      { ...CTX, postgresUrlSecret: { name: "web-db" }, natsUrl: "nats://nats.nats:4222" },
    );
    expect(result.objects.map((o) => o.kind)).toEqual(["NetworkPolicy", "Service", "Ingress"]);
    expect(result.warnings.map((w) => w.code)).toEqual(["outbound-not-enforced"]);
    expect(result.env).toEqual([
      { name: "DATABASE_URL", valueFrom: { secretKeyRef: { name: "web-db", key: "url" } } },
      { name: "NATS_URL", value: "nats://nats.nats:4222" },
    ]);
    expect(result.env.some((e) => e.name === "DATABASE_URL" && "value" in e)).toBe(false);
  });

  test("objects do not share mutable label maps", () => {
    const result = renderStandalone({ schema: 1, network: { public: ["shop.example.com"] } }, CTX);
    result.objects[0]!.metadata.labels["extra"] = "x";
    expect(result.objects[1]!.metadata.labels).toEqual(LABELS);
    expect(result.podLabels).toEqual({ "app.kubernetes.io/name": "web" });
  });

  test("kind = static renders no cluster objects and returns staticSite metadata", () => {
    const result = renderStandalone(
      manifest(`
schema = 1
kind = "static"

[network]
public = ["site.example.com"]

[static]
dir = "dist"
spa = true
`),
      CTX,
    );
    expect(result).toEqual({
      podLabels: {},
      env: [],
      objects: [],
      staticSite: { dir: "dist", spa: true, hosts: ["site.example.com"] },
      warnings: [
        {
          code: "static-not-in-cluster",
          path: "kind",
          message: expect.stringContaining("dist/"),
        },
      ],
    });
    expect(result.warnings[0]?.message).toContain("without pods");
  });

  test("kind = static defaults dir to dist and spa to false when [static] is omitted", () => {
    const result = renderStandalone({ schema: 1, kind: "static" }, CTX);
    expect(result.objects).toEqual([]);
    expect(result.podLabels).toEqual({});
    expect(result.staticSite).toEqual({ dir: "dist", spa: false, hosts: [] });
  });

  test("kind = service with [scaling] renders cluster objects and warns that scaling is not rendered", () => {
    const result = renderStandalone(
      manifest(`
schema = 1
kind = "service"

[network]
public = ["api.example.com"]

[scaling]
scale_to_zero = true
idle_seconds = 300
`),
      CTX,
    );
    expect(result.objects.map((o) => o.kind)).toEqual(["NetworkPolicy", "Service", "Ingress"]);
    expect(result.staticSite).toBeUndefined();
    expect(result.warnings).toEqual([
      {
        code: "scaling-not-rendered",
        path: "scaling",
        message: expect.stringContaining("scale-to-zero"),
      },
    ]);
  });
});

describe("renderStandalone: invalid context", () => {
  test.each([
    [{ namespace: "Shop" }, "invalid namespace"],
    [{ appName: "web_1" }, "invalid appName"],
    [{ appName: "9shop" }, "invalid appName"],
    [{ namespace: undefined }, "invalid namespace"],
    [{ namespace: null }, "invalid namespace"],
    [{ appName: undefined }, "invalid appName"],
    [{ appName: null }, "invalid appName"],
    [{ appName: 7 }, "invalid appName"],
    [{ natsPort: 0 }, "invalid natsPort"],
    [{ ingressNamespace: null }, "invalid ingressNamespace"],
    [{ ingressNamespace: "Ingress" }, "invalid ingressNamespace"],
    [{ ingressClassName: "a..b" }, "invalid ingressClassName"],
    [{ postgresUrlSecret: null }, "invalid postgresUrlSecret"],
    [{ postgresUrlSecret: {} }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: null } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: "a..b" } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: "a.-b" } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: `${"a".repeat(63)}.`.repeat(4) + "a" } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: "web-db", key: null } }, "invalid postgresUrlSecret.key"],
    [{ natsUrl: null }, "invalid natsUrl"],
    [{ natsUrl: "nats://nats.nats:0" }, "port 0"],
    [{ port: 0 }, "invalid port"],
    [{ port: 8080.5 }, "invalid port"],
    [{ postgresUrlSecret: { name: "Web DB" } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: "web-db", key: "a/b" } }, "invalid postgresUrlSecret.key"],
    [{ natsUrl: "not a url" }, "invalid natsUrl"],
    [{ natsUrl: "http://nats.nats:4222" }, "nats:// or tls://"],
  ] as [Record<string, unknown>, string][])("%j", (patch, message) => {
    expect(() => renderStandalone({ schema: 1 }, { ...CTX, ...patch } as StandaloneContext)).toThrow(message);
  });

  test("a valid dotted Secret name passes", () => {
    expect(() => renderStandalone({ schema: 1 }, { ...CTX, postgresUrlSecret: { name: "web.db-1" } })).not.toThrow();
  });

  test.each([
    ["user and password", "nats://app:hunter2@nats.nats:4222", "carries credentials"],
    ["token only", "nats://hunter2@nats.nats:4222", "carries credentials"],
    ["password only", "nats://:hunter2@nats.nats:4222", "carries credentials"],
    ["in an invalid URL", "nats://app:hunter2@nats nats", "invalid natsUrl"],
    ["with a wrong scheme", "http://app:hunter2@nats.nats", "carries credentials"],
  ])("credentials in natsUrl (%s) are refused and never echoed", (_, natsUrl, expected) => {
    let message = "";
    try {
      renderStandalone({ schema: 1 }, { ...CTX, natsUrl });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(expected);
    expect(message).not.toContain("hunter2");
  });
});
