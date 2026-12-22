import { DEFAULT_STATIC_DIR, DEFAULT_STATIC_SPA } from "./parse.ts";
import { checkContext } from "./standalone-context.ts";
import { wire } from "./standalone-wiring.ts";
import type { Wiring } from "./standalone-wiring.ts";
import type { AppManifestV1, GatewayRef, KubeObject, StandaloneContext, StandaloneResult, StandaloneWarning } from "./types.ts";

/** The container port when the context names none. */
export const DEFAULT_APP_PORT = 8080;
/** The user and group the app runs as. */
const USER_ID = 1000;
/** The Gateway API's limit of `hostnames` in one HTTPRoute. */
const MAX_ROUTE_HOSTS = 16;

/**
 * Renders a manifest into plain Kubernetes objects, for running the app on
 * a cluster outside the platform. Nothing here needs a platform component:
 * a `NetworkPolicy`, with `image` a `Deployment`, and for `public` domains
 * a `Service` and an `HTTPRoute` (with `gateway`) or an `Ingress`.
 *
 * The policy denies the app's pods everything it does not name. Egress is
 * closed except DNS, plus Postgres and NATS inside the cluster when the
 * manifest asks for them and the context wires them. A plain
 * `NetworkPolicy` cannot name hosts, so each `outbound` entry becomes a
 * warning: it stays closed, or with `openOutbound` its port is open to
 * every public address. Connection strings come from referenced Secrets,
 * never as literal values.
 *
 * Throws on a context that is not valid; the manifest is taken as
 * `parseAppManifest` returned it.
 */
export function renderStandalone(manifest: AppManifestV1, ctx: StandaloneContext): StandaloneResult {
  checkContext(ctx);
  if (manifest.kind === "static") return staticResult(manifest);

  const podLabels = { "app.kubernetes.io/name": ctx.appName };
  const wiring = wire(manifest, ctx);
  const warnings = [...wiring.warnings, ...notRendered(manifest, ctx)];
  const hosts = manifest.network?.public ?? [];
  const objects = [networkPolicy(ctx, wiring, hosts.length > 0)];
  if (hosts.length) objects.push(service(ctx));
  if (ctx.image !== undefined && !ctx.component) objects.push(deployment(ctx, ctx.image, wiring, alwaysOn(manifest)));
  if (hosts.length) objects.push(...(ctx.gateway ? httpRoutes(ctx, ctx.gateway, hosts) : [ingress(ctx, hosts)]));
  const { env, volumes, volumeMounts } = wiring;
  return { podLabels, env, ...(volumes.length ? { volumes, volumeMounts } : {}), objects, warnings };
}

function staticResult(manifest: AppManifestV1): StandaloneResult {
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

/** What `app.toml` asks for and no object here gives. */
function notRendered(manifest: AppManifestV1, ctx: StandaloneContext): StandaloneWarning[] {
  const warnings: StandaloneWarning[] = [];
  (manifest.capabilities?.platform ?? []).forEach((capability, i) => {
    const instead = capability === "identity" ? "; sign-in needs a client of your own OIDC issuer in the app's code" : "";
    warnings.push({
      code: "platform-capability-not-available",
      path: `capabilities.platform[${i}]`,
      message: `the platform capability ${capability} exists only on the platform; the standalone target renders nothing for it and the app gets no responder${instead}`,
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
    const replicas = alwaysOn(manifest);
    warnings.push({
      code: "scaling-not-rendered",
      path: "scaling",
      message:
        ctx.image === undefined || ctx.component
          ? "the standalone target renders no Deployment here and no HTTP scale-to-zero (for example the KEDA HTTP add-on); configure replicas and autoscaling on your cluster"
          : `the Deployment always runs ${replicas} replica${replicas === 1 ? "" : "s"}: plain Kubernetes has no HTTP scale-to-zero (the KEDA HTTP add-on brings it), and no autoscaler is rendered`,
    });
  }
  if (ctx.component) {
    warnings.push({
      code: "component-not-rendered",
      path: "component",
      message:
        "the app is a WebAssembly component, not a container image, so no Deployment is rendered: run it on a host for components, or build the app as a container; the policy and the Service find its pods by the label app.kubernetes.io/name",
    });
  } else if (ctx.image !== undefined && !ctx.image.includes("@sha256:")) {
    warnings.push({
      code: "image-not-pinned",
      path: "image",
      message: `${ctx.image} names no digest: what runs can change without a change here; name it as <image>@sha256:<digest>`,
    });
  }
  return warnings;
}

/** The replicas of an app that never sleeps. */
function alwaysOn(manifest: AppManifestV1): number {
  return Math.max(1, manifest.scaling?.min_replicas ?? 1);
}

function metadata(ctx: StandaloneContext, name = ctx.appName): KubeObject["metadata"] {
  return {
    name,
    namespace: ctx.namespace,
    labels: { "app.kubernetes.io/name": ctx.appName, "app.kubernetes.io/managed-by": "lf-manifest" },
  };
}

function selector(ctx: StandaloneContext): Record<string, string> {
  return { "app.kubernetes.io/name": ctx.appName };
}

function networkPolicy(ctx: StandaloneContext, wiring: Wiring, isPublic: boolean): KubeObject {
  const from = ctx.ingressNamespace === undefined ? {} : { matchLabels: { "kubernetes.io/metadata.name": ctx.ingressNamespace } };
  const port = ctx.port ?? DEFAULT_APP_PORT;
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: metadata(ctx),
    spec: {
      podSelector: { matchLabels: selector(ctx) },
      policyTypes: ["Ingress", "Egress"],
      ingress: isPublic ? [{ from: [{ namespaceSelector: from }], ports: [{ protocol: "TCP", port }] }] : [],
      egress: wiring.egress,
    },
  };
}

function service(ctx: StandaloneContext): KubeObject {
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: metadata(ctx),
    spec: {
      selector: selector(ctx),
      ports: [{ name: "http", protocol: "TCP", port: 80, targetPort: ctx.port ?? DEFAULT_APP_PORT }],
    },
  };
}

/**
 * The pod meets the Pod Security Standard `restricted`. The numbers are the
 * platform's own for an app; the operator tunes them.
 */
function deployment(ctx: StandaloneContext, image: string, wiring: Wiring, replicas: number): KubeObject {
  const port = ctx.port ?? DEFAULT_APP_PORT;
  const ownHealthPort = ctx.healthPort !== undefined && ctx.healthPort !== port ? ctx.healthPort : undefined;
  const httpGet = { path: "/healthz", port: ownHealthPort === undefined ? "http" : "health" };
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: metadata(ctx),
    spec: {
      replicas,
      selector: { matchLabels: selector(ctx) },
      template: {
        metadata: { labels: selector(ctx) },
        spec: {
          automountServiceAccountToken: false,
          ...(ctx.imagePullSecret === undefined ? {} : { imagePullSecrets: [{ name: ctx.imagePullSecret }] }),
          securityContext: {
            runAsNonRoot: true,
            runAsUser: USER_ID,
            runAsGroup: USER_ID,
            fsGroup: USER_ID,
            seccompProfile: { type: "RuntimeDefault" },
          },
          containers: [
            {
              name: ctx.appName,
              image,
              ports: [
                { name: "http", containerPort: port },
                ...(ownHealthPort === undefined ? [] : [{ name: "health", containerPort: ownHealthPort }]),
              ],
              ...(wiring.env.length ? { env: wiring.env } : {}),
              readinessProbe: { httpGet: { ...httpGet }, periodSeconds: 10 },
              livenessProbe: { httpGet: { ...httpGet }, periodSeconds: 20 },
              // The proxy may still send requests while the pod ends; the
              // kubelet sleeps, so the image needs no shell.
              lifecycle: { preStop: { sleep: { seconds: 5 } } },
              resources: {
                requests: { cpu: "50m", memory: "64Mi" },
                limits: { cpu: "500m", memory: "256Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ["ALL"] },
              },
              // The root is read-only; most runtimes need /tmp.
              volumeMounts: [{ name: "tmp", mountPath: "/tmp" }, ...wiring.volumeMounts],
            },
          ],
          volumes: [{ name: "tmp", emptyDir: { sizeLimit: "64Mi" } }, ...wiring.volumes],
        },
      },
    },
  };
}

/** One route, or more where the hosts exceed what a route may hold. Core fields only, for any implementation. */
function httpRoutes(ctx: StandaloneContext, gateway: GatewayRef, hosts: readonly string[]): KubeObject[] {
  const { name, namespace, sectionName } = gateway;
  return Array.from({ length: Math.ceil(hosts.length / MAX_ROUTE_HOSTS) }, (_, i) => ({
    apiVersion: "gateway.networking.k8s.io/v1",
    kind: "HTTPRoute",
    metadata: metadata(ctx, i === 0 ? ctx.appName : `${ctx.appName}-${i + 1}`),
    spec: {
      parentRefs: [{ name, ...(namespace === undefined ? {} : { namespace }), ...(sectionName === undefined ? {} : { sectionName }) }],
      hostnames: hosts.slice(i * MAX_ROUTE_HOSTS, (i + 1) * MAX_ROUTE_HOSTS),
      rules: [{ backendRefs: [{ name: ctx.appName, port: 80 }] }],
    },
  }));
}

function ingress(ctx: StandaloneContext, hosts: readonly string[]): KubeObject {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "Ingress",
    metadata: metadata(ctx),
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
  };
}
