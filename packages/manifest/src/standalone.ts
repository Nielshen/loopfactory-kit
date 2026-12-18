import type {
  AppManifestV1,
  KubeObject,
  StandaloneContext,
  StandaloneEnvVar,
  StandaloneResult,
  StandaloneWarning,
} from "./types.ts";

/** The container port when the context names none. */
export const DEFAULT_APP_PORT = 8080;
const POSTGRES_PORT = 5432;
const NATS_PORT = 4222;

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const SECRET_KEY = /^[-._a-zA-Z0-9]{1,253}$/;

/**
 * Renders a manifest into plain Kubernetes objects, for running the app on
 * a cluster outside the platform. Nothing here needs a platform component:
 * a `NetworkPolicy`, and a `Service` and `Ingress` only for `public`
 * domains. The app's own Deployment stays the operator's; it carries
 * `podLabels` and `env` from the result.
 *
 * Egress is closed except DNS, plus Postgres and NATS inside the cluster
 * when the manifest asks for them and the context wires them. A plain
 * `NetworkPolicy` cannot name hosts, so each `outbound` entry stays closed
 * and becomes a warning. Connection strings come from referenced Secrets,
 * never as literal values.
 *
 * Throws on a context that is not valid; the manifest is taken as
 * `parseAppManifest` returned it.
 */
export function renderStandalone(manifest: AppManifestV1, ctx: StandaloneContext): StandaloneResult {
  checkContext(ctx);
  const port = ctx.port ?? DEFAULT_APP_PORT;
  const podLabels = { "app.kubernetes.io/name": ctx.appName };
  const labels = { ...podLabels, "app.kubernetes.io/managed-by": "lf-manifest" };
  const metadata = (name: string) => ({ name, namespace: ctx.namespace, labels: { ...labels } });
  const warnings: StandaloneWarning[] = [];
  const env: StandaloneEnvVar[] = [];
  const egress: Record<string, unknown>[] = [
    {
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
    },
  ];

  (manifest.network?.outbound ?? []).forEach((entry, i) => {
    warnings.push({
      code: "outbound-not-enforced",
      path: `network.outbound[${i}]`,
      message: `${entry} stays closed: a plain NetworkPolicy cannot name hosts; open it with a policy of your own, or a CNI that filters by name`,
    });
  });

  const caps = manifest.capabilities ?? {};
  if (caps.postgres) {
    if (ctx.postgresUrlSecret) {
      const { name, key = "url" } = ctx.postgresUrlSecret;
      env.push({ name: "DATABASE_URL", valueFrom: { secretKeyRef: { name, key } } });
      egress.push(inCluster(POSTGRES_PORT));
    } else {
      warnings.push({
        code: "postgres-unwired",
        path: "capabilities.postgres",
        message: "no postgresUrlSecret given: DATABASE_URL is not set and Postgres stays closed",
      });
    }
  }

  if (caps.blobstore) {
    warnings.push({
      code: "blobstore-unsupported",
      path: "capabilities.blobstore",
      message: "the standalone target renders no blob store; the app gets no presigned URLs",
    });
  }

  const natsPath = caps.keyvalue ? "capabilities.keyvalue" : caps.messaging ? "capabilities.messaging" : manifest.call?.length ? "call" : undefined;
  if (natsPath) {
    if (ctx.natsUrl) {
      env.push({ name: "NATS_URL", value: ctx.natsUrl });
      egress.push(inCluster(natsPort(ctx.natsUrl)));
    } else {
      warnings.push({
        code: "nats-unwired",
        path: natsPath,
        message: "no natsUrl given: NATS_URL is not set and NATS stays closed",
      });
    }
  }

  (manifest.service ?? []).forEach((service, i) => {
    warnings.push({
      code: "service-not-rendered",
      path: `service[${i}]`,
      message: `service ${service.name} is not rendered; the standalone target renders the app alone`,
    });
  });

  const hosts = manifest.network?.public ?? [];
  const objects: KubeObject[] = [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: metadata(ctx.appName),
      spec: {
        podSelector: { matchLabels: { ...podLabels } },
        policyTypes: ["Ingress", "Egress"],
        ingress: hosts.length ? [{ from: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port }] }] : [],
        egress,
      },
    },
  ];

  if (hosts.length) {
    objects.push(
      {
        apiVersion: "v1",
        kind: "Service",
        metadata: metadata(ctx.appName),
        spec: {
          selector: { ...podLabels },
          ports: [{ name: "http", protocol: "TCP", port: 80, targetPort: port }],
        },
      },
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "Ingress",
        metadata: metadata(ctx.appName),
        spec: {
          tls: [{ hosts: [...hosts], secretName: `${ctx.appName}-tls` }],
          rules: hosts.map((host) => ({
            host,
            http: {
              paths: [
                {
                  path: "/",
                  pathType: "Prefix",
                  backend: { service: { name: ctx.appName, port: { name: "http" } } },
                },
              ],
            },
          })),
        },
      },
    );
  }

  return { podLabels, env, objects, warnings };
}

/** Pods in any namespace of the cluster on one TCP port; no outside address. */
function inCluster(port: number): Record<string, unknown> {
  return { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port }] };
}

function natsPort(url: string): number {
  return Number(new URL(url).port || NATS_PORT);
}

function checkContext(ctx: StandaloneContext): void {
  if (!DNS_LABEL.test(ctx.namespace)) fail("namespace", ctx.namespace, "a DNS label");
  if (!DNS_LABEL.test(ctx.appName)) fail("appName", ctx.appName, "a DNS label");
  if (ctx.port !== undefined && !(Number.isInteger(ctx.port) && ctx.port >= 1 && ctx.port <= 65535)) {
    fail("port", ctx.port, "a port from 1 to 65535");
  }
  const secret = ctx.postgresUrlSecret;
  if (secret) {
    if (!DNS_SUBDOMAIN.test(secret.name)) fail("postgresUrlSecret.name", secret.name, "a Secret name");
    if (secret.key !== undefined && !SECRET_KEY.test(secret.key)) fail("postgresUrlSecret.key", secret.key, "a Secret key");
  }
  if (ctx.natsUrl !== undefined) checkNatsUrl(ctx.natsUrl);
}

/** The URL is never echoed: a wrong one may hold a credential. */
function checkNatsUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid natsUrl: expected a URL such as nats://nats.nats:4222");
  }
  if (url.username || url.password) {
    throw new Error("invalid natsUrl: it carries credentials; they belong in a Secret, not in the rendered objects");
  }
  if (url.protocol !== "nats:" && url.protocol !== "tls:") throw new Error("invalid natsUrl: expected a nats:// or tls:// URL");
  if (!url.hostname) throw new Error("invalid natsUrl: expected a URL with a host");
}

function fail(field: string, value: unknown, expected: string): never {
  throw new Error(`invalid ${field} ${JSON.stringify(value)}: expected ${expected}`);
}
