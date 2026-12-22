import { DEFAULT_STATIC_DIR, DEFAULT_STATIC_SPA } from "./parse.ts";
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

/** RFC 1123 label: namespaces and the parts of a Secret name. */
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** RFC 1035 label: a Service name must start with a letter. */
const DNS_1035_LABEL = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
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
  if (manifest.kind === "static") {
    const dir = manifest.static?.dir ?? DEFAULT_STATIC_DIR;
    const spa = manifest.static?.spa ?? DEFAULT_STATIC_SPA;
    const hosts = [...(manifest.network?.public ?? [])];
    const hostNote = hosts.length ? ` for ${hosts.join(", ")}` : "";
    return {
      podLabels: {},
      env: [],
      objects: [],
      staticSite: { dir, spa, hosts },
      warnings: [
        {
          code: "static-not-in-cluster",
          path: "kind",
          message: `static app serves built files from ${dir}/ (SPA fallback: ${spa ? "on" : "off"})${hostNote} without pods or a dynamic backend image; serve ${dir}/ with a static file server`,
        },
      ],
    };
  }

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
      egress.push(inCluster(ctx.natsPort ?? natsUrlPort(ctx.natsUrl)));
    } else {
      warnings.push({
        code: "nats-unwired",
        path: natsPath,
        message: "no natsUrl given: NATS_URL is not set and NATS stays closed",
      });
    }
  }

  (caps.platform ?? []).forEach((capability, i) => {
    warnings.push({
      code: "platform-capability-not-available",
      path: `capabilities.platform[${i}]`,
      message: `the platform capability ${capability} exists only on the platform; the standalone target renders nothing for it and the app gets no responder`,
    });
  });

  (manifest.service ?? []).forEach((service, i) => {
    warnings.push({
      code: "service-not-rendered",
      path: `service[${i}]`,
      message: `service ${service.name} is not rendered; the standalone target renders the app alone`,
    });
  });

  if (manifest.scaling) {
    warnings.push({
      code: "scaling-not-rendered",
      path: "scaling",
      message: "the standalone target renders no Deployment and no HTTP scale-to-zero (for example the KEDA HTTP add-on); configure replicas and autoscaling on your cluster",
    });
  }

  const hosts = manifest.network?.public ?? [];
  const objects: KubeObject[] = [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: metadata(ctx.appName),
      spec: {
        podSelector: { matchLabels: { ...podLabels } },
        policyTypes: ["Ingress", "Egress"],
        ingress: hosts.length ? [{ from: [{ namespaceSelector: ingressFrom(ctx) }], ports: [{ protocol: "TCP", port }] }] : [],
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
          ...(ctx.ingressClassName === undefined ? {} : { ingressClassName: ctx.ingressClassName }),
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

/** Every namespace, or only the ingress controller's when the context names it. */
function ingressFrom(ctx: StandaloneContext): Record<string, unknown> {
  return ctx.ingressNamespace === undefined ? {} : { matchLabels: { "kubernetes.io/metadata.name": ctx.ingressNamespace } };
}

function natsUrlPort(url: string): number {
  return Number(new URL(url).port || NATS_PORT);
}

function checkContext(ctx: StandaloneContext): void {
  if (typeof ctx !== "object" || ctx === null) throw new Error("invalid context: expected an object");
  label("namespace", ctx.namespace, DNS_LABEL, "an RFC 1123 label");
  label("appName", ctx.appName, DNS_1035_LABEL, "an RFC 1035 label: lower case, starting with a letter");
  if (ctx.port !== undefined) checkPort("port", ctx.port);
  if (ctx.natsPort !== undefined) checkPort("natsPort", ctx.natsPort);
  if (ctx.ingressNamespace !== undefined) label("ingressNamespace", ctx.ingressNamespace, DNS_LABEL, "an RFC 1123 label");
  if (ctx.ingressClassName !== undefined && !isSubdomain(ctx.ingressClassName)) {
    fail("ingressClassName", ctx.ingressClassName, "an IngressClass name");
  }
  const secret = ctx.postgresUrlSecret;
  if (secret !== undefined) {
    if (typeof secret !== "object" || secret === null) fail("postgresUrlSecret", secret, "{ name, key? }");
    if (!isSubdomain(secret.name)) fail("postgresUrlSecret.name", secret.name, "a Secret name");
    if (secret.key !== undefined && !(typeof secret.key === "string" && SECRET_KEY.test(secret.key))) {
      fail("postgresUrlSecret.key", secret.key, "a Secret key");
    }
  }
  if (ctx.natsUrl !== undefined) checkNatsUrl(ctx.natsUrl);
}

function label(field: string, value: unknown, pattern: RegExp, expected: string): void {
  if (typeof value !== "string" || !pattern.test(value)) fail(field, value, expected);
}

function checkPort(field: string, value: unknown): void {
  if (!(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535)) {
    fail(field, value, "a port from 1 to 65535");
  }
}

/** RFC 1123 subdomain: dot-separated labels, at most 253 characters. */
function isSubdomain(value: unknown): boolean {
  return typeof value === "string" && value.length <= 253 && value.split(".").every((part) => DNS_LABEL.test(part));
}

/** The URL is never echoed: a wrong one may hold a credential. */
function checkNatsUrl(value: unknown): void {
  if (typeof value !== "string") throw new Error("invalid natsUrl: expected a string");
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
  if (url.port === "0") throw new Error("invalid natsUrl: port 0");
}

function fail(field: string, value: unknown, expected: string): never {
  throw new Error(`invalid ${field} ${JSON.stringify(value)}: expected ${expected}`);
}
