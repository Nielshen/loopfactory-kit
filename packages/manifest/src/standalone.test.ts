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
    expect(JSON.stringify(result)).not.toContain("postgres://");
  });

  test("objects do not share mutable label maps", () => {
    const result = renderStandalone({ schema: 1, network: { public: ["shop.example.com"] } }, CTX);
    result.objects[0]!.metadata.labels["extra"] = "x";
    expect(result.objects[1]!.metadata.labels).toEqual(LABELS);
    expect(result.podLabels).toEqual({ "app.kubernetes.io/name": "web" });
  });
});

describe("renderStandalone: invalid context", () => {
  test.each([
    [{ namespace: "Shop" }, "invalid namespace"],
    [{ appName: "web_1" }, "invalid appName"],
    [{ port: 0 }, "invalid port"],
    [{ port: 8080.5 }, "invalid port"],
    [{ postgresUrlSecret: { name: "Web DB" } }, "invalid postgresUrlSecret.name"],
    [{ postgresUrlSecret: { name: "web-db", key: "a/b" } }, "invalid postgresUrlSecret.key"],
    [{ natsUrl: "not a url" }, "invalid natsUrl"],
    [{ natsUrl: "http://nats.nats:4222" }, "nats:// or tls://"],
  ] as [Partial<StandaloneContext>, string][])("%j", (patch, message) => {
    expect(() => renderStandalone({ schema: 1 }, { ...CTX, ...patch })).toThrow(message);
  });

  test("credentials in natsUrl are refused and never echoed", () => {
    let message = "";
    try {
      renderStandalone({ schema: 1 }, { ...CTX, natsUrl: "nats://app:hunter2@nats.nats:4222" });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("carries credentials");
    expect(message).not.toContain("hunter2");
  });
});
