import { STATIC_ROOT } from "./caddyfile.ts";
import { DEFAULT_APP_PORT } from "./standalone.ts";
import type { NeededSecret } from "./standalone-bundle.ts";
import { NATS_DIR, OIDC_DIR, SECRETS_DIR, STANDALONE_SECRET_KEYS, natsPort, postgresPort } from "./standalone-wiring.ts";
import type { AppManifestV1, StandaloneContext, StandaloneStaticSite, StandaloneWarning } from "./types.ts";
import { scalar } from "./yaml.ts";

/** NOTES.md of an app: what to do before `kubectl apply`, and what fails first. */
export function appNotes(manifest: AppManifestV1, ctx: StandaloneContext, secrets: NeededSecret[], warnings: StandaloneWarning[]): string {
  const hosts = manifest.network?.public ?? [];
  const grants = ctx.natsSecret && secrets.some(({ name }) => name === ctx.natsSecret?.name) ? natsGrants(manifest, ctx.appName) : undefined;
  const rendered = ctx.image !== undefined && !ctx.component;
  const hints = { ...HINTS, ...Object.fromEntries(Object.entries(manifest.secrets ?? {}).map(([name, reason]) => [`${SECRETS_DIR}/${name}`, reason])) };
  const steps = [
    `Namespace

\`\`\`sh
kubectl create namespace ${ctx.namespace}
\`\`\``,
    imageStep(ctx),
    `Secrets

${secrets.length ? `Fill in the values, keep the file out of git, and apply it.\n\n\`\`\`yaml\n${secrets.map((secret) => secretTemplate(secret, ctx.namespace, hints)).join("---\n")}\`\`\`` : "The app needs none."}`,
    ...(grants ? [grantsStep(grants)] : []),
    ...(hosts.length ? [`Names and certificates\n\n${routeStep(ctx, hosts)}`] : []),
    `Apply

\`\`\`sh
kubectl apply -f app.yaml${rendered ? `\nkubectl rollout status deployment/${ctx.appName} --namespace ${ctx.namespace}` : ""}
\`\`\``,
  ];
  return `${[
    `# ${ctx.appName} on your own cluster`,
    "`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the\nNetworkPolicy fits your cluster, then take the steps.",
    policySection(ctx, hosts.length > 0),
    `## What needs your attention

${warnings.length ? warnings.map((w) => `- \`${w.path}\`: ${w.message}.`).join("\n") : "Nothing in `app.toml` was left out."}`,
    ...steps.map((step, i) => `## ${i + 1}. ${step}`),
  ].join("\n\n")}\n`;
}

/** The likeliest first failure: a cluster whose proxy or DNS the policy does not see. */
function policySection(ctx: StandaloneContext, isPublic: boolean): string {
  const port = ctx.port ?? DEFAULT_APP_PORT;
  const requests = `
- **Requests must come from a pod.** They do not with Cilium's own Gateway or
  Ingress, a proxy on the host network, or a cloud load balancer that sends
  straight to pod addresses.
  You see: the pod is \`Ready\`, but the domain answers 502, 503 or 504, or
  times out.
  Change: with Cilium, add a \`CiliumNetworkPolicy\` for the app's pods with
  \`fromEntities: [ingress]\` (\`[host, remote-node]\` for a proxy on the host
  network) to port ${port}. Elsewhere add \`- ipBlock: { cidr: <its subnet> }\`
  to \`ingress[0].from\` in \`app.yaml\`: the nodes' or the load balancer's.`;
  return `## If the app is not reached, or reaches nothing

The NetworkPolicy \`${ctx.appName}\` denies the app everything it does not name.
It fits a common cluster; look here first when yours differs.
${isPublic ? requests : ""}
- **DNS must be the pods \`k8s-app: kube-dns\` in \`kube-system\`.** NodeLocal
  DNSCache and some distributions differ.
  You see: the app's log says that names do not resolve, or time out.
  \`kubectl get pods --namespace kube-system --selector k8s-app=kube-dns\`
  must list pods.
  Change: the labels in \`egress[0].to\` in \`app.yaml\`. For NodeLocal
  DNSCache add \`- ipBlock: { cidr: 169.254.20.10/32 }\` there, or the address
  your cluster gives it.
- **Postgres and NATS must be pods**, on the ports ${postgresPort(ctx)} and ${natsPort(ctx)} of the
  pods, not of a Service (\`--postgres-port\`, \`--nats-port\`). A server outside
  the cluster needs \`--allow-egress <cidr>:<port>\`.

To see whether it is the policy, take it away for a moment, try again, and
put it back:

\`\`\`sh
kubectl delete networkpolicy ${ctx.appName} --namespace ${ctx.namespace}
kubectl apply -f app.yaml
\`\`\`

The other way round, a network plugin that does not enforce policies
protects nothing.`;
}

function imageStep(ctx: StandaloneContext): string {
  const port = ctx.port ?? DEFAULT_APP_PORT;
  if (ctx.component) {
    return `The component

The app is a WebAssembly component. \`app.yaml\` holds **no Deployment**: a
cluster runs container images, and a component is none. Run it on a host for
components, or build the app as a container image and render again.`;
  }
  if (ctx.image === undefined) {
    return `Image

No image was given, so \`app.yaml\` holds no Deployment. Your own carries the
\`podLabels\`, \`env\`, \`volumes\` and \`volumeMounts\` of \`renderStandalone\`.`;
  }
  return `Image

\`${ctx.image}\`
must be a container image in a registry your cluster reaches${ctx.imagePullSecret === undefined ? "" : `, with the pull Secret \`${ctx.imagePullSecret}\``}.
It listens on port ${port}, answers \`/healthz\` on port ${ctx.healthPort ?? port}, runs as user 1000, and
writes only to \`/tmp\`.`;
}

/** Built by hand, not with toYaml: the comments matter to the reader. */
function secretTemplate({ name, keys }: NeededSecret, namespace: string, hints: Readonly<Record<string, string>>): string {
  const entries = keys.map(({ key, optional, use }) => {
    const hint = hints[use] ?? (use.endsWith("/ca.crt") ? "PEM, the CA that signed the server's certificate" : use);
    return `  ${scalar(key)}: "" # ${hint}${optional ? "; leave the line out if there is none" : ""}\n`;
  });
  return `apiVersion: v1\nkind: Secret\nmetadata:\n  name: ${scalar(name)}\n  namespace: ${scalar(namespace)}\nstringData:\n${entries.join("")}`;
}

const HINTS: Readonly<Record<string, string>> = {
  DATABASE_URL: "postgres://user:password@host:5432/database?sslmode=verify-full",
  NATS_URL: "tls://host:4222",
  [`${NATS_DIR}/${STANDALONE_SECRET_KEYS.nats.creds}`]: "the creds file of the NATS user below",
  FILES_S3_ENDPOINT: "https://s3.example.com, for any store but AWS",
  FILES_S3_REGION: "the bucket's region",
  FILES_S3_BUCKET: "the bucket's name",
  FILES_S3_ACCESS_KEY_ID: "of a key for this bucket alone",
  FILES_S3_SECRET_ACCESS_KEY: "of the same key",
  OIDC_ISSUER: "https://login.example.com",
  OIDC_CLIENT_ID: "the app's client at the issuer",
  OIDC_CLIENT_SECRET: "of a confidential client",
  [`${OIDC_DIR}/${STANDALONE_SECRET_KEYS.oidc.clientKey}`]: 'the client\'s key: {"keyId": "...", "key": "<RSA private key, PEM>"}, the file Zitadel hands out',
  OIDC_PROJECT: "Zitadel's id of the app's project",
  OIDC_ORGANISATION: "Zitadel's id of the organisation whose users come in",
};

interface NatsGrants {
  publish: string[];
  subscribe: string[];
}

/** The rights the app's NATS user has on the platform; `<bucket>` and `<stream>` where `app.toml` names none. */
function natsGrants(manifest: AppManifestV1, appName: string): NatsGrants {
  const { keyvalue, messaging } = manifest.capabilities ?? {};
  const buckets = keyvalue === true ? ["<bucket>"] : keyvalue ? keyvalue.buckets : [];
  const streams = messaging === true ? ["<stream>"] : messaging ? messaging.streams : [];
  const publish = new Set((manifest.call ?? []).map(({ subject }) => subject));
  if (buckets.length || streams.length) publish.add("$JS.API.INFO");
  for (const bucket of buckets) {
    publish.add(`$JS.API.STREAM.INFO.KV_${bucket}`);
    publish.add(`$JS.API.STREAM.MSG.GET.KV_${bucket}`);
    publish.add(`$JS.API.DIRECT.GET.KV_${bucket}.>`);
    publish.add(`$KV.${bucket}.>`);
  }
  for (const stream of streams) {
    publish.add(`$JS.API.STREAM.INFO.${stream}`);
    publish.add(`$JS.API.DIRECT.GET.${stream}`);
    publish.add(`$JS.API.CONSUMER.INFO.${stream}.*`);
    publish.add(`$JS.API.CONSUMER.MSG.NEXT.${stream}.*`);
    publish.add(`$JS.ACK.${stream}.>`);
    publish.add(`${stream}.>`);
  }
  return { publish: [...publish], subscribe: [`_INBOX_${appName}.>`] };
}

function grantsStep({ publish, subscribe }: NatsGrants): string {
  return `The NATS user

These are the rights the platform grants the app's user, and they are
enough. Without the inbox every request times out.

\`\`\`text
publish:
${publish.map((subject) => `  ${subject}`).join("\n")}
subscribe:
${subscribe.map((subject) => `  ${subject}`).join("\n")}
\`\`\`

The app's code must take the inbox from \`NATS_INBOX_PREFIX\`. If other apps
call this one, it also subscribes to those subjects and may answer them
(\`allow_responses\`).`;
}

function routeStep(ctx: StandaloneContext, hosts: readonly string[]): string {
  const names = hosts.map((host) => `\`${host}\``).join(", ");
  if (ctx.gateway) {
    const { name, namespace = ctx.namespace } = ctx.gateway;
    return `Point ${names} at the Gateway \`${name}\` in \`${namespace}\`. Its listener
holds the certificates and must admit routes from the namespace \`${ctx.namespace}\`.`;
  }
  return `Point ${names} at your ingress controller, and put the certificate
into the TLS Secret \`${ctx.appName}-tls\` in \`${ctx.namespace}\`.`;
}

/** NOTES.md of a static site. */
export function staticNotes(name: string, { dir, spa, hosts }: StandaloneStaticSite): string {
  return `# ${name} on a web server of your own

A static site needs no cluster: build it and serve \`${dir}/\` with any web
server or static host. The \`Caddyfile\` beside this file does it with
[Caddy](https://caddyserver.com).

1. Build the site and copy the content of \`${dir}/\` to \`${STATIC_ROOT}/\` on the server.
2. ${hosts.length ? `Point ${hosts.map((host) => `\`${host}\``).join(", ")} at the server. Caddy gets the certificates itself and needs ports 80 and 443.` : "`app.toml` names no domain: the Caddyfile serves plain HTTP on port 80. Put your domain in its place."}
3. Run \`caddy run --config Caddyfile\`.

On another host, keep these rules: ${spa ? "an unknown path answers 200 with `index.html`" : "an unknown path is a 404"}, a
missing file below \`/assets/\` is a 404, and only files there with a content
hash in their name (\`main-96ry3rq5.js\`) may be cached for long.
`;
}
