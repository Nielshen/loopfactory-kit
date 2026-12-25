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
      manifest('schema = 1\n[capabilities]\nplatform = ["identity", "delivery", "insight", "secrets"]\n'),
      { ...CTX, natsUrl: "nats://nats.nats:4222" },
    );
    expect(result.objects).toEqual(plain.objects);
    expect(result.env).toEqual([]);
    expect(result.warnings.map((w) => [w.code, w.path])).toEqual([
      ["platform-capability-not-available", "capabilities.platform[0]"],
      ["platform-capability-not-available", "capabilities.platform[1]"],
      ["platform-capability-not-available", "capabilities.platform[2]"],
      ["platform-capability-not-available", "capabilities.platform[3]"],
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
    expect(result.warnings.map((w) => w.code)).toEqual(["outbound-not-enforced", "nats-resources-not-created"]);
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

const IMAGE = `registry.example.com/web@sha256:${"a".repeat(64)}`;

function spec(objects: KubeObject[], kind: string): Record<string, unknown> {
  const found = objects.find((o) => o.kind === kind);
  if (!found) throw new Error(`no ${kind}`);
  return found.spec;
}

describe("renderStandalone: with an image and a Gateway", () => {
  const PUBLIC: AppManifestV1 = { schema: 1, network: { public: ["shop.example.com"] } };

  test("the objects come in the order to apply them, the policy before the first pod", () => {
    const { objects } = renderStandalone(PUBLIC, { ...CTX, image: IMAGE, gateway: { name: "public", namespace: "edge" } });
    expect(objects.map((o) => o.kind)).toEqual(["NetworkPolicy", "Service", "Deployment", "HTTPRoute"]);
    expect(renderStandalone({ schema: 1 }, { ...CTX, image: IMAGE }).objects.map((o) => o.kind)).toEqual(["NetworkPolicy", "Deployment"]);
  });

  test("an HTTPRoute takes at most 16 hosts; more make another route", () => {
    const hosts = Array.from({ length: 17 }, (_, i) => `h${i}.example.com`);
    const { objects } = renderStandalone({ schema: 1, network: { public: hosts } }, { ...CTX, gateway: { name: "public" } });
    const routes = objects.filter((o) => o.kind === "HTTPRoute");
    expect(routes.map((o) => o.metadata.name)).toEqual(["web", "web-2"]);
    expect(routes.flatMap((o) => o.spec["hostnames"])).toEqual(hosts);
    expect(routes[0]!.spec["parentRefs"]).toEqual([{ name: "public" }]);
  });

  test("an app that sleeps on the platform always runs, at least one replica", () => {
    const replicas = (scaling: string) => {
      const result = renderStandalone(manifest(`schema = 1\n[scaling]\n${scaling}\n`), { ...CTX, image: IMAGE });
      return [spec(result.objects, "Deployment")["replicas"], result.warnings.map((w) => w.code)];
    };
    expect(replicas("scale_to_zero = true")).toEqual([1, ["scaling-not-rendered"]]);
    expect(replicas("min_replicas = 3")).toEqual([3, ["scaling-not-rendered"]]);
  });

  test("an image without a digest is a warning", () => {
    expect(renderStandalone({ schema: 1 }, { ...CTX, image: "web:1.2" }).warnings.map((w) => w.code)).toEqual(["image-not-pinned"]);
    expect(renderStandalone({ schema: 1 }, { ...CTX, image: IMAGE }).warnings).toEqual([]);
  });

  test("without an image the files the variables name come back for the operator's own Deployment", () => {
    const result = renderStandalone({ schema: 1, capabilities: { keyvalue: true } }, { ...CTX, natsSecret: { name: "web-nats" } });
    expect(result.volumes?.map((v) => v.secret.secretName)).toEqual(["web-nats"]);
    expect(result.volumeMounts).toEqual([{ name: "nats", mountPath: "/etc/app/nats", readOnly: true }]);
    expect(result.env.find((e) => e.name === "NATS_CREDS")).toEqual({ name: "NATS_CREDS", value: "/etc/app/nats/creds" });
  });
});

describe("renderStandalone: outside addresses", () => {
  const egress = (m: AppManifestV1, ctx: Partial<StandaloneContext>) => policy(renderStandalone(m, { ...CTX, ...ctx }).objects).spec["egress"] as unknown[];

  test("openOutbound opens the declared ports to public addresses only, never to private ones", () => {
    const m: AppManifestV1 = { schema: 1, network: { outbound: ["a.example.com", "b.example.com", "smtp.example.net:587"] } };
    const [, open, ...rest] = egress(m, { openOutbound: true }) as { to: { ipBlock: { cidr: string; except: string[] } }[]; ports: unknown[] }[];
    expect(rest).toEqual([]);
    expect(open?.ports).toEqual([
      { protocol: "TCP", port: 443 },
      { protocol: "TCP", port: 587 },
    ]);
    expect(open?.to.map((t) => t.ipBlock.cidr)).toEqual(["0.0.0.0/0", "::/0"]);
    for (const range of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16"]) expect(open?.to[0]?.ipBlock.except).toContain(range);
    expect(egress({ schema: 1 }, { openOutbound: true })).toEqual([DNS]);
  });

  test("allowEgress opens one address and port, whatever app.toml says", () => {
    expect(egress({ schema: 1 }, { allowEgress: [{ cidr: "2001:db8::/48", port: 5432 }] })).toEqual([
      DNS,
      { to: [{ ipBlock: { cidr: "2001:db8::/48" } }], ports: [{ protocol: "TCP", port: 5432 }] },
    ]);
  });

  test("a wired S3 or OIDC that the policy keeps closed is a warning, not a surprise", () => {
    const m: AppManifestV1 = { schema: 1, capabilities: { blobstore: true } };
    const ctx = { ...CTX, s3Secret: { name: "web-s3" }, oidcSecret: { name: "web-oidc" } };
    const closed = (more: Partial<StandaloneContext>) =>
      renderStandalone(m, { ...ctx, ...more }).warnings.filter((w) => w.code === "egress-closed").map((w) => [w.path, w.message]);
    const both = (message: string) => [
      ["capabilities.blobstore", expect.stringContaining(message)],
      ["oidcSecret", expect.stringContaining(message)],
    ];
    expect(closed({})).toEqual(both("opens no port 443"));
    // A rule for something else opens nothing for them.
    expect(closed({ allowEgress: [{ cidr: "203.0.113.7/32", port: 5432 }] })).toEqual(both("opens no port 443"));
    expect(closed({ openOutbound: true })).toEqual(both("on another port, or at a private address, it stays closed"));
    // One rule for 443 may be meant for one of the two; alone, a store has it for itself.
    const https = { cidr: "203.0.113.7/32", port: 443 };
    expect(closed({ allowEgress: [https] })).toEqual(both("one address may not cover both"));
    expect(closed({ allowEgress: [https, { ...https, cidr: "203.0.113.8/32" }] })).toEqual([]);
    const alone = renderStandalone(m, { ...CTX, s3Secret: ctx.s3Secret, allowEgress: [https] });
    expect(alone.warnings.map((w) => w.code)).not.toContain("egress-closed");
  });

  test("[login] gets what the auth package reads, and a person the addresses to register", () => {
    const m: AppManifestV1 = {
      schema: 1,
      network: { public: ["shop.example.com", "www.example.com"] },
      capabilities: { postgres: true },
      login: { users: "team", native: ["com.example.shop:/callback"] },
    };
    const secret = (name: string, key: string, optional = false) => ({ name, valueFrom: { secretKeyRef: { name: "web-oidc", key, ...(optional ? { optional: true } : {}) } } });
    const { env, volumes, volumeMounts, warnings } = renderStandalone(m, { ...CTX, oidcSecret: { name: "web-oidc" } });
    expect(env.filter(({ name }) => /^(OIDC|AUTH)_/.test(name))).toEqual([
      secret("OIDC_ISSUER", "issuer"),
      secret("OIDC_CLIENT_ID", "client-id"),
      { name: "OIDC_CLIENT_KEY_FILE", value: "/etc/app/oidc/client-key" },
      secret("OIDC_PROJECT", "project", true),
      secret("OIDC_ORGANISATION", "organisation", true),
      { name: "AUTH_HOSTS", value: "shop.example.com,www.example.com" },
    ] as never);
    expect(volumes).toEqual([{ name: "oidc", secret: { secretName: "web-oidc", defaultMode: 0o440, items: [{ key: "client-key", path: "client-key" }] } }]);
    expect(volumeMounts).toEqual([{ name: "oidc", mountPath: "/etc/app/oidc", readOnly: true }]);
    const note = warnings.find(({ code }) => code === "login-client")?.message ?? "";
    for (const address of ["https://shop.example.com/auth/callback", "https://www.example.com/auth/callback", "after signing out https://shop.example.com/, https://www.example.com/.", "com.example.shop:/callback", "OIDC_ANY_USER=true"]) {
      expect(note).toContain(address);
    }
  });

  test("[secrets] become files of one Secret, and without it that is said", () => {
    const m: AppManifestV1 = { schema: 1, secrets: { "mail-key": "send mail", "signing-key": "sign invoices" } };
    const { env, volumes, volumeMounts, warnings } = renderStandalone(m, { ...CTX, appSecret: { name: "web-secrets" } });
    expect(env).toContainEqual({ name: "APP_SECRETS_DIR", value: "/etc/app/secrets" });
    const items = ["mail-key", "signing-key"].map((name) => ({ key: name, path: name }));
    expect(volumes).toEqual([{ name: "secrets", secret: { secretName: "web-secrets", defaultMode: 0o440, items } }]);
    expect(volumeMounts).toEqual([{ name: "secrets", mountPath: "/etc/app/secrets", readOnly: true }]);
    expect(warnings.filter(({ path }) => path === "secrets")).toEqual([]);
    const without = renderStandalone(m, CTX);
    expect(without.warnings).toContainEqual({ code: "secrets-unwired", path: "secrets", message: expect.stringContaining("mail-key, signing-key") });
    expect(without.volumes).toBeUndefined();
    // An empty table asks for nothing.
    expect(renderStandalone({ schema: 1, secrets: {} }, { ...CTX, appSecret: { name: "web-secrets" } }).volumes).toBeUndefined();
  });

  test("[login] without a client or without a domain is said", () => {
    const m: AppManifestV1 = { schema: 1, capabilities: { postgres: true }, login: { users: "team" } };
    const codes = (more: Partial<StandaloneContext>) => renderStandalone(m, { ...CTX, ...more }).warnings.filter(({ path }) => path === "login").map(({ code }) => code);
    expect(codes({})).toEqual(["login-unwired"]);
    expect(codes({ oidcSecret: { name: "o" } })).toEqual(["login-client", "variable-missing"]);
    expect(codes({ oidcSecret: { name: "o" }, env: { AUTH_HOSTS: "shop.example.com" } })).toEqual(["login-client"]);
  });

  test("the variable the files package does not start without is named until it is given", () => {
    const codes = (env: Record<string, string>) =>
      renderStandalone({ schema: 1, capabilities: { blobstore: true } }, { ...CTX, s3Secret: { name: "web-s3" }, env }).warnings.map((w) => w.code);
    expect(codes({})).toContain("variable-missing");
    expect(codes({ FILES_TENANT_QUOTA_BYTES: "1" })).not.toContain("variable-missing");
  });

  test("a port of the context reaches the app as PORT, and the pod ports of the servers the policy", () => {
    const m: AppManifestV1 = { schema: 1, capabilities: { postgres: true, keyvalue: true } };
    const ctx = { ...CTX, port: 3000, postgresUrlSecret: { name: "db" }, postgresPort: 6432, natsSecret: { name: "n" }, natsPort: 14222 };
    expect(renderStandalone(m, ctx).env[0]).toEqual({ name: "PORT", value: "3000" });
    expect(egress(m, ctx).slice(1).map((rule) => (rule as { ports: { port: number }[] }).ports[0]?.port)).toEqual([6432, 14222]);
    expect(renderStandalone({ schema: 1 }, { ...CTX, healthPort: 9000 }).env).toEqual([{ name: "HEALTH_PORT", value: "9000" }]);
    expect(renderStandalone({ schema: 1 }, CTX).env).toEqual([]);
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
    [{ natsUrl: "nats://nats.nats:4222", natsSecret: { name: "web-nats" } }, "choose one"],
    [{ natsUrl: "nats://nats.nats:4222?token=hunter2" }, "it carries a query"],
    [{ natsUrl: "nats://nats.nats:4222#x" }, "it carries a query"],
    [{ postgresPort: 0 }, "invalid postgresPort"],
    [{ image: "Web" }, "invalid image"],
    [{ image: "web@sha256:abc" }, "invalid image"],
    [{ image: "web\nx" }, "invalid image"],
    [{ healthPort: 0 }, "invalid healthPort"],
    [{ gateway: { name: "a", namespace: "B" } }, "invalid gateway.namespace"],
    [{ gateway: { name: "a" }, ingressClassName: "nginx" }, "choose one"],
    [{ s3Secret: { name: "S3" } }, "invalid s3Secret.name"],
    [{ postgresUrlSecret: { name: "web-db", caKey: "a/b" } }, "invalid postgresUrlSecret.caKey"],
    [{ env: { "A-B": "x" } }, "invalid env"],
    [{ allowEgress: [{ cidr: "10.0.0.0", port: 1 }] }, "invalid allowEgress"],
    [{ allowEgress: [{ cidr: "::/129", port: 1 }] }, "invalid allowEgress"],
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
