import { outboundHost } from "./parse.ts";
import type {
  AppManifestV1,
  EgressRule,
  LoginV1,
  SecretRef,
  StandaloneContext,
  StandaloneEnvVar,
  StandaloneVolume,
  StandaloneVolumeMount,
  StandaloneWarning,
} from "./types.ts";

const POSTGRES_PORT = 5432;
const NATS_PORT = 4222;
const HTTPS_PORT = 443;
/** Where the Secrets' files are mounted: whole directories, so a renewed Secret reaches the file. */
const POSTGRES_CA_DIR = "/etc/app/postgres";
export const NATS_DIR = "/etc/app/nats";
export const OIDC_DIR = "/etc/app/oidc";
export const SECRETS_DIR = "/etc/app/secrets";
/** Readable by the pod's group (`fsGroup`) alone. */
const SECRET_MODE = 0o440;

/** The keys the Secrets hold. `postgresUrlSecret` may name others. */
export const STANDALONE_SECRET_KEYS = {
  postgres: { url: "url", ca: "ca.crt" },
  nats: { url: "url", ca: "ca.crt", creds: "creds" },
  s3: { endpoint: "endpoint", region: "region", bucket: "bucket", accessKeyId: "access-key-id", secretAccessKey: "secret-access-key" },
  oidc: { issuer: "issuer", clientId: "client-id", clientSecret: "client-secret", clientKey: "client-key", project: "project", organisation: "organisation" },
} as const;

/** Required by the kit's files package beside the store's address and key. */
const QUOTA = "FILES_TENANT_QUOTA_BYTES";

/** What the app's container gets, what its pod may reach, and what stays open. */
export interface Wiring {
  env: StandaloneEnvVar[];
  volumes: StandaloneVolume[];
  volumeMounts: StandaloneVolumeMount[];
  egress: Record<string, unknown>[];
  warnings: StandaloneWarning[];
}

/** The app's outside: `outbound`, Postgres, S3, OIDC, NATS and the context's own additions. */
export function wire(manifest: AppManifestV1, ctx: StandaloneContext): Wiring {
  const wiring: Wiring = { env: [], volumes: [], volumeMounts: [], egress: [clusterDns()], warnings: [] };
  const publicPorts = new Set<number>();
  if (ctx.port !== undefined) wiring.env.push({ name: "PORT", value: String(ctx.port) });
  if (ctx.healthPort !== undefined) wiring.env.push({ name: "HEALTH_PORT", value: String(ctx.healthPort) });
  wireOutbound(manifest, ctx, wiring, publicPorts);
  if (manifest.capabilities?.postgres) wirePostgres(ctx, wiring);
  const wiresS3 = manifest.capabilities?.blobstore === true && ctx.s3Secret !== undefined;
  if (manifest.capabilities?.blobstore) wireS3(ctx, wiring, publicPorts);
  if (ctx.oidcSecret) wireOidc(manifest, ctx, ctx.oidcSecret, wiring, publicPorts, wiresS3);
  if (manifest.login) noteLogin(manifest, manifest.login, ctx, wiring);
  if (manifest.secrets) wireSecrets(Object.keys(manifest.secrets), ctx, wiring);
  wireNats(manifest, ctx, wiring);
  if (ctx.openOutbound && publicPorts.size > 0) wiring.egress.push(toPublic([...publicPorts].sort((a, b) => a - b)));
  for (const rule of ctx.allowEgress ?? []) wiring.egress.push(toAddress(rule));
  for (const [name, value] of Object.entries(ctx.env ?? {})) {
    if (wiring.env.some((entry) => entry.name === name)) throw new Error(`invalid env ${name}: the renderer sets it already`);
    wiring.env.push({ name, value });
  }
  return wiring;
}

function wireOutbound(manifest: AppManifestV1, ctx: StandaloneContext, wiring: Wiring, publicPorts: Set<number>): void {
  (manifest.network?.outbound ?? []).forEach((entry, i) => {
    const { port } = outboundHost(entry);
    publicPorts.add(port);
    wiring.warnings.push({
      code: "outbound-not-enforced",
      path: `network.outbound[${i}]`,
      message: ctx.openOutbound
        ? `a plain NetworkPolicy cannot name hosts: for ${entry}, port ${port} is open to every public address; a CNI that filters by name can narrow it`
        : `${entry} stays closed: a plain NetworkPolicy cannot name hosts; open it with a policy of your own, a CNI that filters by name, or openOutbound (--open-outbound), which opens port ${port} to every public address`,
    });
  });
}

function wirePostgres(ctx: StandaloneContext, wiring: Wiring): void {
  const secret = ctx.postgresUrlSecret;
  if (!secret) {
    wiring.warnings.push({
      code: "postgres-unwired",
      path: "capabilities.postgres",
      message: "no postgresUrlSecret given: DATABASE_URL is not set and Postgres stays closed",
    });
    return;
  }
  wiring.env.push(fromSecret("DATABASE_URL", secret, secret.key ?? STANDALONE_SECRET_KEYS.postgres.url));
  if (secret.caKey !== undefined) {
    const file = `${POSTGRES_CA_DIR}/ca.crt`;
    // libpq and its kin read the first; Bun and Node trust the second beside the public CAs.
    wiring.env.push({ name: "PGSSLROOTCERT", value: file }, { name: "NODE_EXTRA_CA_CERTS", value: file });
    mount(wiring, "postgres-ca", POSTGRES_CA_DIR, secret, [{ key: secret.caKey, path: "ca.crt" }]);
  }
  wiring.egress.push(inCluster(postgresPort(ctx)));
}

function wireS3(ctx: StandaloneContext, wiring: Wiring, publicPorts: Set<number>): void {
  const secret = ctx.s3Secret;
  if (!secret) {
    wiring.warnings.push({
      code: "blobstore-unsupported",
      path: "capabilities.blobstore",
      message: "no s3Secret given: the standalone target makes no blob store, and the FILES_S3_* variables are not set",
    });
    return;
  }
  const keys = STANDALONE_SECRET_KEYS.s3;
  wiring.env.push(
    // Absent for AWS.
    fromSecret("FILES_S3_ENDPOINT", secret, keys.endpoint, true),
    fromSecret("FILES_S3_REGION", secret, keys.region),
    fromSecret("FILES_S3_BUCKET", secret, keys.bucket),
    fromSecret("FILES_S3_ACCESS_KEY_ID", secret, keys.accessKeyId),
    fromSecret("FILES_S3_SECRET_ACCESS_KEY", secret, keys.secretAccessKey),
  );
  openHttps(ctx, wiring, publicPorts, "capabilities.blobstore", "the S3 store", ctx.oidcSecret !== undefined);
  if (ctx.env?.[QUOTA] === undefined) {
    wiring.warnings.push({
      code: "variable-missing",
      path: "capabilities.blobstore",
      message: `an app that uses the kit's files package does not start without ${QUOTA}, the bytes each of its customers may store: give it with env (--env ${QUOTA}=10737418240)`,
    });
  }
}

function wireOidc(manifest: AppManifestV1, ctx: StandaloneContext, secret: SecretRef, wiring: Wiring, publicPorts: Set<number>, wiresS3: boolean): void {
  const keys = STANDALONE_SECRET_KEYS.oidc;
  wiring.env.push(fromSecret("OIDC_ISSUER", secret, keys.issuer), fromSecret("OIDC_CLIENT_ID", secret, keys.clientId));
  if (manifest.login) {
    wiring.env.push(
      { name: "OIDC_CLIENT_KEY_FILE", value: `${OIDC_DIR}/${keys.clientKey}` },
      // For Zitadel, both or neither.
      fromSecret("OIDC_PROJECT", secret, keys.project, true),
      fromSecret("OIDC_ORGANISATION", secret, keys.organisation, true),
    );
    const domains = manifest.network?.public ?? [];
    if (domains.length > 0) wiring.env.push({ name: "AUTH_HOSTS", value: domains.join(",") });
    mount(wiring, "oidc", OIDC_DIR, secret, [{ key: keys.clientKey, path: keys.clientKey }]);
  } else {
    // Absent for a public client.
    wiring.env.push(fromSecret("OIDC_CLIENT_SECRET", secret, keys.clientSecret, true));
  }
  openHttps(ctx, wiring, publicPorts, "oidcSecret", "the OIDC issuer", wiresS3);
}

function wireSecrets(names: readonly string[], ctx: StandaloneContext, wiring: Wiring): void {
  if (names.length === 0) return;
  if (!ctx.appSecret) {
    wiring.warnings.push({ code: "secrets-unwired", path: "secrets", message: `no appSecret given: APP_SECRETS_DIR is not set, and the app has no file for ${names.join(", ")}` });
    return;
  }
  wiring.env.push({ name: "APP_SECRETS_DIR", value: SECRETS_DIR });
  mount(wiring, "secrets", SECRETS_DIR, ctx.appSecret, names.map((name) => ({ key: name, path: name })));
}

/** What the platform does for `[login]` and a person does here. */
function noteLogin(manifest: AppManifestV1, login: LoginV1, ctx: StandaloneContext, wiring: Wiring): void {
  if (!ctx.oidcSecret) {
    wiring.warnings.push({ code: "login-unwired", path: "login", message: "no oidcSecret given: the OIDC_* variables are not set, and nobody can sign in" });
    return;
  }
  const domains = manifest.network?.public ?? [];
  const each = (path: string) => domains.map((domain) => `https://${domain}${path}`).join(", ") || `https://<your domain>${path}`;
  const phone = login.native?.length ? ` For the phone, register a public client with the return addresses ${login.native.join(", ")}.` : "";
  wiring.warnings.push({
    code: "login-client",
    path: "login",
    message: `register a client at your OIDC issuer that proves itself with a key (private_key_jwt): return address ${each("/auth/callback")}; address after signing out ${each("/")}.${phone} With Zitadel as the issuer, give the Secret project and organisation; with any other, OIDC_ANY_USER=true (--env) lets in every user it has`,
  });
  if (domains.length === 0 && ctx.env?.["AUTH_HOSTS"] === undefined) {
    wiring.warnings.push({ code: "variable-missing", path: "login", message: "app.toml names no public domain: give the hosts the app answers on with env (--env AUTH_HOSTS=shop.example.com)" });
  }
}

/**
 * Its address stands in a Secret, so the policy cannot open it by itself.
 * Only a rule for 443 can be meant for it, and with `both`, S3 and OIDC,
 * one rule may be meant for the other. An address elsewhere is named even
 * with `openOutbound`, which leaves it closed.
 */
function openHttps(ctx: StandaloneContext, wiring: Wiring, publicPorts: Set<number>, path: string, what: string, both: boolean): void {
  publicPorts.add(HTTPS_PORT);
  const rules = (ctx.allowEgress ?? []).filter((rule) => rule.port === HTTPS_PORT).length;
  if (rules >= (both ? 2 : 1)) return;
  let message = `the NetworkPolicy opens no port 443 for ${what}: unless one of your allowEgress rules (--allow-egress) is for it, it stays closed; add one, or open port 443 to every public address with openOutbound (--open-outbound)`;
  if (ctx.openOutbound) {
    message = `${what} is reached on port 443 of a public address; on another port, or at a private address, it stays closed without an allowEgress rule (--allow-egress) of its own`;
  } else if (rules > 0) {
    message = `one allowEgress rule (--allow-egress) opens port 443, but the app uses both an S3 store and an OIDC issuer: one address may not cover both, and ${what} stays closed if that rule is not for it too`;
  }
  wiring.warnings.push({ code: "egress-closed", path, message });
}

function wireNats(manifest: AppManifestV1, ctx: StandaloneContext, wiring: Wiring): void {
  const { keyvalue, messaging } = manifest.capabilities ?? {};
  const calls = manifest.call ?? [];
  const path = keyvalue ? "capabilities.keyvalue" : messaging ? "capabilities.messaging" : calls.length ? "call" : undefined;
  if (path === undefined) return;
  if (ctx.natsSecret) {
    const keys = STANDALONE_SECRET_KEYS.nats;
    wiring.env.push(
      fromSecret("NATS_URL", ctx.natsSecret, keys.url),
      { name: "NATS_CA", value: `${NATS_DIR}/${keys.ca}` },
      { name: "NATS_CREDS", value: `${NATS_DIR}/${keys.creds}` },
      { name: "NATS_INBOX_PREFIX", value: `_INBOX_${ctx.appName}` },
    );
    mount(wiring, "nats", NATS_DIR, ctx.natsSecret, [keys.ca, keys.creds].map((key) => ({ key, path: key })));
    wiring.egress.push(inCluster(natsPort(ctx)));
  } else if (ctx.natsUrl) {
    wiring.env.push({ name: "NATS_URL", value: ctx.natsUrl });
    wiring.egress.push(inCluster(natsPort(ctx)));
  } else {
    wiring.warnings.push({
      code: "nats-unwired",
      path,
      message: "no natsUrl or natsSecret given: NATS_URL is not set and NATS stays closed",
    });
    return;
  }
  if (keyvalue) notCreated(wiring, "keyvalue", "key-value buckets", keyvalue === true ? [] : keyvalue.buckets);
  if (messaging) notCreated(wiring, "messaging", "JetStream streams, each <stream> on the subjects <stream>.> with direct gets allowed (allow_direct), and their consumers", messaging === true ? [] : messaging.streams);
  calls.forEach(({ app, subject }, i) => {
    wiring.warnings.push({
      code: "call-needs-app",
      path: `call[${i}]`,
      message: `calls get an answer only if ${app} runs too and answers ${subject} in the same NATS account`,
    });
  });
}

/** The Postgres pods' port, which the policy opens. */
export function postgresPort(ctx: StandaloneContext): number {
  return ctx.postgresPort ?? POSTGRES_PORT;
}

/** The NATS pods' port, which the policy opens. */
export function natsPort(ctx: StandaloneContext): number {
  return ctx.natsPort ?? Number((ctx.natsUrl && new URL(ctx.natsUrl).port) || NATS_PORT);
}

function notCreated(wiring: Wiring, capability: string, what: string, names: readonly string[]): void {
  wiring.warnings.push({
    code: "nats-resources-not-created",
    path: `capabilities.${capability}`,
    message: `create the app's ${what} on your NATS server before the first start${names.length ? `: ${names.join(", ")}` : ""}`,
  });
}

function fromSecret(name: string, secret: SecretRef, key: string, optional = false): StandaloneEnvVar {
  return { name, valueFrom: { secretKeyRef: { name: secret.name, key, ...(optional ? { optional: true as const } : {}) } } };
}

function mount(wiring: Wiring, name: string, mountPath: string, secret: SecretRef, items: { key: string; path: string }[]): void {
  wiring.volumes.push({ name, secret: { secretName: secret.name, defaultMode: SECRET_MODE, items } });
  wiring.volumeMounts.push({ name, mountPath, readOnly: true });
}

function clusterDns(): Record<string, unknown> {
  return {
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
}

/** Pods in any namespace of the cluster on one TCP port; no outside address. */
function inCluster(port: number): Record<string, unknown> {
  return { to: [{ namespaceSelector: {} }], ports: [{ protocol: "TCP", port }] };
}

function toAddress({ cidr, port }: EgressRule): Record<string, unknown> {
  return { to: [{ ipBlock: { cidr } }], ports: [{ protocol: "TCP", port }] };
}

/** Every address but the private, shared, loopback and link-local ones. */
function toPublic(ports: readonly number[]): Record<string, unknown> {
  return {
    to: [
      {
        ipBlock: {
          cidr: "0.0.0.0/0",
          except: ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"],
        },
      },
      { ipBlock: { cidr: "::/0", except: ["::1/128", "fc00::/7", "fe80::/10"] } },
    ],
    ports: ports.map((port) => ({ protocol: "TCP", port })),
  };
}
