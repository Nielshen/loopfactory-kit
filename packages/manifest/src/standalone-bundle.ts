import { STATIC_ROOT, renderCaddyfile } from "./caddyfile.ts";
import { DEFAULT_APP_PORT, renderStandalone } from "./standalone.ts";
import { NATS_DIR, STANDALONE_SECRET_KEYS, natsPort } from "./standalone-wiring.ts";
import type { AppManifestV1, StandaloneContext, StandaloneResult, StandaloneStaticSite, StandaloneWarning } from "./types.ts";
import { toYaml } from "./yaml.ts";

export interface StandaloneBundle {
  /** File name to content: `app.yaml`, or `Caddyfile` for a static site, and `NOTES.md`. */
  files: Record<string, string>;
  /** The Secrets the objects name, which the operator makes. */
  secrets: NeededSecret[];
  warnings: StandaloneWarning[];
}

export interface NeededSecret {
  name: string;
  keys: {
    key: string;
    optional: boolean;
    /** The variable it becomes, or the path of its file in the container. */
    use: string;
  }[];
}

/** What a person needs to run the app without the platform, as files. Throws as `renderStandalone` does. */
export function standaloneBundle(manifest: AppManifestV1, ctx: StandaloneContext): StandaloneBundle {
  const result = renderStandalone(manifest, ctx);
  const { objects, staticSite, warnings } = result;
  if (staticSite) {
    return {
      files: { Caddyfile: renderCaddyfile(staticSite), "NOTES.md": staticNotes(ctx.appName, staticSite) },
      secrets: [],
      warnings,
    };
  }
  const secrets = neededSecrets(result);
  return {
    files: { "app.yaml": objects.map(toYaml).join("---\n"), "NOTES.md": notes(manifest, ctx, secrets, warnings) },
    secrets,
    warnings,
  };
}

function neededSecrets({ env, volumes = [], volumeMounts = [] }: StandaloneResult): NeededSecret[] {
  const secrets = new Map<string, NeededSecret>();
  const need = (name: string, key: string, use: string, optional = false) => {
    const secret = secrets.get(name) ?? { name, keys: [] };
    if (!secret.keys.some((k) => k.key === key)) secret.keys.push({ key, optional, use });
    secrets.set(name, secret);
  };
  for (const entry of env) {
    if (!("valueFrom" in entry)) continue;
    const { name, key, optional = false } = entry.valueFrom.secretKeyRef;
    need(name, key, entry.name, optional);
  }
  for (const { name, secret } of volumes) {
    const dir = volumeMounts.find((mount) => mount.name === name)?.mountPath ?? "";
    for (const { key, path } of secret.items) need(secret.secretName, key, `${dir}/${path}`);
  }
  return [...secrets.values()];
}

function notes(manifest: AppManifestV1, ctx: StandaloneContext, secrets: NeededSecret[], warnings: StandaloneWarning[]): string {
  const port = ctx.port ?? DEFAULT_APP_PORT;
  const hosts = manifest.network?.public ?? [];
  return `${[
    `# ${ctx.appName} on your own cluster`,
    "`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). Do these steps first, then apply it.",
    `## 1. Namespace

\`\`\`sh
kubectl create namespace ${ctx.namespace}
\`\`\``,
    `## 2. Image

${ctx.image === undefined ? "No image was given, so `app.yaml` holds no Deployment." : `\`${ctx.image}\` must be a container image in a registry your cluster reaches${ctx.imagePullSecret === undefined ? "" : `, with the pull Secret \`${ctx.imagePullSecret}\``}.`}
The app listens on port ${port}, answers \`/healthz\` on port ${ctx.healthPort ?? port}, runs as user 1000, and
writes only to \`/tmp\`.`,
    `## 3. Secrets

${secrets.length ? `Fill in the values, keep the file out of git, and apply it.\n\n\`\`\`yaml\n${secrets.map((secret) => secretTemplate(secret, ctx.namespace)).join("---\n")}\`\`\`` : "The app needs none."}`,
    ...(hosts.length ? [`## 4. Names and certificates\n\n${routeNote(ctx, hosts)}`] : []),
    `## What needs your attention

${warnings.length ? warnings.map((w) => `- \`${w.path}\`: ${w.message}.`).join("\n") : "Nothing in `app.toml` was left out."}

The NetworkPolicy denies the app everything it does not name, and needs a
network plugin that enforces policies. It opens Postgres and NATS only
inside the cluster, on the pods' ports 5432 and ${natsPort(ctx)}; an outside address needs \`--allow-egress\`.`,
    `## Apply

\`\`\`sh
kubectl apply -f app.yaml${ctx.image === undefined ? "" : `\nkubectl rollout status deployment/${ctx.appName} --namespace ${ctx.namespace}`}
\`\`\``,
  ].join("\n\n")}\n`;
}

/** Built by hand, not with toYaml: the comments matter to the reader. */
function secretTemplate({ name, keys }: NeededSecret, namespace: string): string {
  const entries = keys.map(({ key, optional, use }) => {
    const hint = HINTS[use] ?? (use.endsWith("/ca.crt") ? "PEM, the CA that signed the server's certificate" : use);
    return `  ${key}: "" # ${hint}${optional ? "; leave the line out if there is none" : ""}\n`;
  });
  return `apiVersion: v1\nkind: Secret\nmetadata:\n  name: ${name}\n  namespace: ${namespace}\nstringData:\n${entries.join("")}`;
}

const HINTS: Readonly<Record<string, string>> = {
  DATABASE_URL: "postgres://user:password@host:5432/database?sslmode=verify-full",
  NATS_URL: "tls://host:4222",
  [`${NATS_DIR}/${STANDALONE_SECRET_KEYS.nats.creds}`]: "the creds file of a NATS user that may subscribe to $NATS_INBOX_PREFIX.>",
  FILES_S3_ENDPOINT: "https://s3.example.com, for any store but AWS",
  FILES_S3_REGION: "the bucket's region",
  FILES_S3_BUCKET: "the bucket's name",
  FILES_S3_ACCESS_KEY_ID: "of a key for this bucket alone",
  FILES_S3_SECRET_ACCESS_KEY: "of the same key",
  OIDC_ISSUER: "https://login.example.com",
  OIDC_CLIENT_ID: "the app's client at the issuer",
  OIDC_CLIENT_SECRET: "of a confidential client",
};

function routeNote(ctx: StandaloneContext, hosts: readonly string[]): string {
  const names = hosts.map((host) => `\`${host}\``).join(", ");
  if (ctx.gateway) {
    const { name, namespace = ctx.namespace } = ctx.gateway;
    return `Point ${names} at the Gateway \`${name}\` in \`${namespace}\`. Its listener
holds the certificates and must admit routes from the namespace \`${ctx.namespace}\`.`;
  }
  return `Point ${names} at your ingress controller, and put the certificate
into the TLS Secret \`${ctx.appName}-tls\` in \`${ctx.namespace}\`.`;
}

function staticNotes(name: string, { dir, spa, hosts }: StandaloneStaticSite): string {
  return `# ${name} on a web server of your own

A static site needs no cluster: build it and serve \`${dir}/\` with any web
server or static host. The \`Caddyfile\` beside this file does it with
[Caddy](https://caddyserver.com).

1. Build the site and copy the content of \`${dir}/\` to \`${STATIC_ROOT}/\` on the server.
2. ${hosts.length ? `Point ${hosts.map((host) => `\`${host}\``).join(", ")} at the server. Caddy gets the certificates itself and needs ports 80 and 443.` : "`app.toml` names no domain: the Caddyfile serves plain HTTP on port 80. Put your domain in its place."}
3. Run \`caddy run --config Caddyfile\`.

On another host, keep these rules: ${spa ? "an unknown path answers 200 with `index.html`" : "an unknown path is a 404"}, a
missing file below \`/assets/\` is a 404, and only \`/assets/\` may be cached for long.
`;
}
