import { renderCaddyfile, STATIC_ROOT } from "./caddyfile.ts";
import { POSTGRES_AT, POSTGRES_CA_ENV, POSTGRES_CA_MOUNT, POSTGRES_DUMP, POSTGRES_IMAGE, POSTGRES_VOLUMES, postgresFiles, postgresServices } from "./compose-postgres.ts";
import { DEFAULT_STATIC_DIR, DEFAULT_STATIC_SPA } from "./parse.ts";
import { DEFAULT_APP_PORT } from "./standalone.ts";
import type { StandaloneBundle } from "./standalone-bundle.ts";
import type { AppManifestV1, StandaloneWarning } from "./types.ts";
import { toYaml } from "./yaml.ts";

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

const NATS_IMAGE = "nats:2-alpine";
const CADDY_IMAGE = "caddy:2-alpine";
/** The user and group the app runs as, as `standalone` gives it. */
const USER_ID = 1000;
/** Where the key that proves the app at the OIDC issuer is mounted. */
const OIDC_DIR = "/run/app-oidc";

export interface ComposeContext {
  /** DNS label for the app and default database/inbox names. */
  appName: string;
  /** Container image (recommended: `<image>@sha256:<digest>`). Required for services unless `component` is true. */
  image?: string;
  /** Container HTTP port (default 8080). */
  port?: number;
  /** Additional non-secret environment variables. */
  env?: Record<string, string>;
  /** Wire standard OIDC environment variables even without `[login]` in `app.toml`. */
  oidc?: boolean;
  /** True when the app is a WebAssembly component rather than a container image. */
  component?: boolean;
}

/**
 * Renders `app.toml` into a minimal Docker Compose + Caddy stack so a customer
 * can run their exported app on any single VPS (`docker compose up -d`) with
 * zero platform lock-in. Only services actually requested in `app.toml` are
 * included (Postgres only when `postgres = true`, NATS only when `keyvalue`,
 * `messaging` or `[[call]]` is declared).
 */
export function renderComposeBundle(manifest: AppManifestV1, ctx: ComposeContext): StandaloneBundle {
  validateComposeContext(manifest, ctx);
  if (manifest.kind === "static") return staticComposeBundle(manifest, ctx);

  const port = ctx.port ?? DEFAULT_APP_PORT;
  const hosts = manifest.network?.public ?? [];
  const needsPostgres = manifest.capabilities?.postgres === true;
  const needsNats = hasNats(manifest);
  const needsBlobstore = manifest.capabilities?.blobstore === true;
  const hasLogin = manifest.login !== undefined;
  const needsOidc = hasLogin || ctx.oidc === true;
  const secretNames = Object.keys(manifest.secrets ?? {}).toSorted();
  const warnings = composeWarnings(manifest, ctx);
  const dbName = ctx.appName.replaceAll("-", "_");

  // The name as on the platform: under it the app finds which migrations ran.
  const appEnv: Record<string, string> = { PORT: String(port), LF_APP: ctx.appName };
  const envExample: string[] = [
    `# Environment variables for ${ctx.appName} (copy to .env and fill in real values)`,
  ];

  if (needsPostgres) {
    appEnv.DATABASE_URL = "postgres://${POSTGRES_USER:-app}:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}@" + POSTGRES_AT + "/${POSTGRES_DB:-" + dbName + "}?sslmode=verify-full";
    Object.assign(appEnv, POSTGRES_CA_ENV);
    envExample.push(
      "",
      "# Postgres (local container in compose.yaml)",
      `POSTGRES_DB=${dbName}`,
      "POSTGRES_USER=app",
      "# Letters and digits only, for it stands in a URL: openssl rand -hex 32",
      "POSTGRES_PASSWORD=",
    );
  }
  if (needsNats) {
    appEnv.NATS_URL = "nats://nats:4222";
    appEnv.NATS_INBOX_PREFIX = `_INBOX_${ctx.appName}`;
  }
  if (needsBlobstore) {
    appEnv.FILES_S3_REGION = "${FILES_S3_REGION:?set FILES_S3_REGION in .env}";
    appEnv.FILES_S3_BUCKET = "${FILES_S3_BUCKET:?set FILES_S3_BUCKET in .env}";
    appEnv.FILES_S3_ACCESS_KEY_ID = "${FILES_S3_ACCESS_KEY_ID:?set FILES_S3_ACCESS_KEY_ID in .env}";
    appEnv.FILES_S3_SECRET_ACCESS_KEY = "${FILES_S3_SECRET_ACCESS_KEY:?set FILES_S3_SECRET_ACCESS_KEY in .env}";
    appEnv.FILES_S3_ENDPOINT = "${FILES_S3_ENDPOINT:-}";
    appEnv.FILES_TENANT_QUOTA_BYTES = "${FILES_TENANT_QUOTA_BYTES:-10737418240}";
    envExample.push(
      "",
      "# Object storage (any S3-compatible provider: Hetzner S3, Scaleway, MinIO, AWS)",
      "FILES_S3_REGION=eu-central",
      `FILES_S3_BUCKET=${ctx.appName}-files`,
      "FILES_S3_ACCESS_KEY_ID=",
      "FILES_S3_SECRET_ACCESS_KEY=",
      "FILES_S3_ENDPOINT=https://fsn1.your-objectstorage.com",
      "FILES_TENANT_QUOTA_BYTES=10737418240",
    );
  }
  if (needsOidc) {
    appEnv.OIDC_ISSUER = "${OIDC_ISSUER:?set OIDC_ISSUER in .env}";
    appEnv.OIDC_CLIENT_ID = "${OIDC_CLIENT_ID:?set OIDC_CLIENT_ID in .env}";
    envExample.push("", "# Sign-in at your OIDC issuer, exactly as its tokens name it in `iss`", "OIDC_ISSUER=", "OIDC_CLIENT_ID=");
    if (hasLogin) {
      appEnv.OIDC_CLIENT_KEY_FILE = `${OIDC_DIR}/client-key`;
      // Empty when unset: then the app does not start, instead of letting everybody in.
      for (const name of ["OIDC_PROJECT", "OIDC_ORGANISATION", "OIDC_ANY_USER"]) appEnv[name] = `\${${name}:-}`;
      if (hosts.length > 0) appEnv.AUTH_HOSTS = hosts.join(",");
      envExample.push(
        "# Whose users come in, for Zitadel: the ids of the organisation and of the app's project",
        "OIDC_PROJECT=",
        "OIDC_ORGANISATION=",
        "# Instead of the two: true lets in every user of the issuer. With a public one, such as Google, that is anybody.",
        "OIDC_ANY_USER=",
      );
    } else {
      appEnv.OIDC_CLIENT_SECRET = "${OIDC_CLIENT_SECRET:-}";
      envExample.push("# Empty for a public client", "OIDC_CLIENT_SECRET=");
    }
  }
  if (secretNames.length > 0) {
    appEnv.APP_SECRETS_DIR = "/run/app-secrets";
  }
  for (const [name, value] of Object.entries(ctx.env ?? {})) {
    if (name in appEnv) throw new Error(`invalid env ${name}: the renderer sets it already`);
    // Compose would put a variable in for a single `$`.
    appEnv[name] = value.replaceAll("$", "$$$$");
  }
  const appVolumes = [...(secretNames.length > 0 ? ["./secrets:/run/app-secrets:ro"] : []), ...(hasLogin ? [`./oidc:${OIDC_DIR}:ro`] : []), ...(needsPostgres ? [POSTGRES_CA_MOUNT] : [])];

  const dependsOn: Record<string, { condition: string }> = {};
  if (needsPostgres) dependsOn.postgres = { condition: "service_healthy" };
  if (needsNats) dependsOn.nats = { condition: "service_started" };

  const services: Record<string, unknown> = {};
  if (!ctx.component && ctx.image !== undefined) {
    services.app = {
      image: ctx.image,
      restart: "unless-stopped",
      init: true,
      user: `${USER_ID}:${USER_ID}`,
      read_only: true,
      tmpfs: ["/tmp"],
      cap_drop: ["ALL"],
      security_opt: ["no-new-privileges:true"],
      environment: appEnv,
      ...(appVolumes.length > 0 ? { volumes: appVolumes } : {}),
      ...(Object.keys(dependsOn).length > 0 ? { depends_on: dependsOn } : {}),
      networks: ["internal"],
    };
  }

  services.caddy = {
    image: CADDY_IMAGE,
    restart: "unless-stopped",
    ports: ["80:80", "443:443", "443:443/udp"],
    volumes: [
      "./Caddyfile:/etc/caddy/Caddyfile:ro",
      "caddy_data:/data",
      "caddy_config:/config",
    ],
    ...(services.app !== undefined ? { depends_on: ["app"] } : {}),
    networks: ["internal"],
  };

  if (needsPostgres) Object.assign(services, postgresServices(dbName));

  if (needsNats) {
    services.nats = {
      image: NATS_IMAGE,
      command: ["-js", "-sd", "/data"],
      restart: "unless-stopped",
      volumes: ["nats_data:/data"],
      networks: ["internal"],
    };
  }

  const volumes: Record<string, Record<string, never>> = {
    caddy_data: {},
    caddy_config: {},
    ...(needsPostgres ? POSTGRES_VOLUMES : {}),
    ...(needsNats ? { nats_data: {} } : {}),
  };

  const composeDoc = {
    services,
    volumes,
    networks: {
      internal: {},
    },
  };

  const caddyfile = renderProxyCaddyfile(hosts, port);
  const notes = composeNotes({
    appName: ctx.appName,
    hosts,
    needsPostgres,
    needsNats,
    needsBlobstore,
    needsOidc,
    secretNames,
    manifest,
    warnings,
  });

  return {
    files: {
      "compose.yaml": toYaml(composeDoc),
      Caddyfile: caddyfile,
      ".env.example": `${envExample.join("\n")}\n`,
      ...(needsPostgres ? postgresFiles(ctx.appName) : {}),
      "NOTES.md": notes,
    },
    secrets: [],
    warnings,
  };
}

function staticComposeBundle(manifest: AppManifestV1, ctx: ComposeContext): StandaloneBundle {
  const dir = manifest.static?.dir ?? DEFAULT_STATIC_DIR;
  const spa = manifest.static?.spa ?? DEFAULT_STATIC_SPA;
  const hosts = [...(manifest.network?.public ?? [])];
  const caddyfile = renderCaddyfile({ dir, spa, hosts });
  const composeDoc = {
    services: {
      caddy: {
        image: CADDY_IMAGE,
        restart: "unless-stopped",
        ports: ["80:80", "443:443", "443:443/udp"],
        volumes: [
          "./Caddyfile:/etc/caddy/Caddyfile:ro",
          `./${dir}:${STATIC_ROOT}:ro`,
          "caddy_data:/data",
          "caddy_config:/config",
        ],
      },
    },
    volumes: {
      caddy_data: {},
      caddy_config: {},
    },
  };
  const notes = [
    `# Running ${ctx.appName} with Docker Compose`,
    "",
    `Static site serving \`${dir}/\` (SPA fallback: ${spa ? "on" : "off"}).`,
    "",
    "```sh",
    "docker compose up -d",
    "```",
    "",
    hosts.length > 0
      ? `Point DNS for ${hosts.map((h) => `\`${h}\``).join(", ")} to this server; Caddy fetches TLS certificates automatically.`
      : "No public domain declared in `app.toml`; Caddy listens on `:80`.",
    "",
  ].join("\n");
  return {
    files: {
      "compose.yaml": toYaml(composeDoc),
      Caddyfile: caddyfile,
      "NOTES.md": notes,
    },
    secrets: [],
    warnings: [],
  };
}

function renderProxyCaddyfile(hosts: readonly string[], port: number): string {
  const siteAddress = hosts.length > 0 ? hosts.join(", ") : ":80";
  return `${siteAddress} {
	header {
		X-Content-Type-Options nosniff
		Referrer-Policy strict-origin-when-cross-origin
		X-Frame-Options DENY
	}
	reverse_proxy app:${port}
}
`;
}

function composeNotes(info: {
  appName: string;
  hosts: readonly string[];
  needsPostgres: boolean;
  needsNats: boolean;
  needsBlobstore: boolean;
  needsOidc: boolean;
  secretNames: readonly string[];
  manifest: AppManifestV1;
  warnings: readonly StandaloneWarning[];
}): string {
  const lines: string[] = [
    `# Running ${info.appName} with Docker Compose`,
    "",
    "This bundle is made to run your app on a single Linux server.",
    "",
    "**Nobody has started such a bundle with Docker yet.** Its parts are tested one by one. Try it on a spare server before you rely on it.",
    "",
    "## Quick start",
    "",
    "1. Copy `.env.example` to `.env` and fill in your passwords / credentials:",
    "   ```sh",
    "   cp .env.example .env",
    "   chmod 600 .env",
    "   ```",
  ];
  let step = 2;
  if (info.needsPostgres) {
    lines.push(
      `${step++}. To take your data along, put the dump of your platform database (\`pg_dump --format=custom\`) at \`${POSTGRES_DUMP}\` before the first start; later ones do not look at it. Postgres runs as user 999 and must read it: \`chown 999\` and \`chmod 600\` the file. The app's name must be the one on the platform, \`${info.appName}\` here.`,
    );
  }
  if (info.secretNames.length > 0) {
    lines.push(
      `${step++}. Create \`./secrets/\` with one file per app secret declared in \`app.toml\`:`,
      ...info.secretNames.map((name) => `   - \`secrets/${name}\`: ${info.manifest.secrets?.[name] ?? ""}`),
    );
  }
  if (info.manifest.login !== undefined) {
    lines.push(`${step++}. Put the key that proves the app at your OIDC issuer (private_key_jwt) into \`oidc/client-key\`: \`{"keyId": "...", "key": "<RSA private key, PEM>"}\`.`);
  }
  if (info.secretNames.length > 0 || info.manifest.login !== undefined) {
    lines.push(`${step++}. The app runs as user ${USER_ID}. Let it, and nobody else, read these files: \`chown -R ${USER_ID}:${USER_ID}\` and \`chmod -R go=\` on their folders.`);
  }
  if (info.hosts.length > 0) {
    lines.push(
      `${step++}. Point DNS A/AAAA records for ${info.hosts.map((h) => `\`${h}\``).join(", ")} to this server so Caddy can issue Let's Encrypt TLS certificates automatically.`,
    );
  }
  lines.push(
    `${step++}. Start the stack:`,
    "   ```sh",
    "   docker compose up -d",
    "   docker compose ps -a",
    "   ```",
    info.needsPostgres
      ? "   `postgres-tls` must have ended with 0, `postgres` be healthy and `app` run. If not, look at the first of the three that failed: `docker compose logs <name>`."
      : "   `app` must run. If not: `docker compose logs app`.",
    ...(info.needsPostgres
      ? [
          "",
          "   **If the restore failed,** `up -d` waits up to half an hour for `postgres`, and the app does not start. So with a dump look into `docker compose logs postgres` from a second terminal. Starting again does not repeat the restore. Remove the cause, then begin anew. This deletes all volumes, so only do it while nothing but the failed restore is in them:",
          "   ```sh",
          "   docker compose down --volumes",
          "   docker compose up -d",
          "   ```",
        ]
      : []),
    "",
    "## Included services",
    "",
    "- **app** (not root, read-only root filesystem, all Linux capabilities dropped, no port of its own on the server). It may reach every address: Compose does not enforce `outbound` of `app.toml`.",
    "- **caddy** (automatic HTTPS reverse proxy on ports 80/443)",
  );
  if (info.needsPostgres) {
    lines.push(
      `- **postgres** (\`${POSTGRES_IMAGE}\`, persistent volume \`postgres_data\`, internal network only). End-user accounts stored with \`createOwnAuth\` of \`@loopfactory/auth\` are in your \`pg_dump\`.`,
      "- **postgres-tls** makes the key and certificate of Postgres at the first start, then ends. The app checks the certificate (`sslmode=verify-full`). It lasts ten years. For a new one: `docker compose down`, remove the volume whose name ends in `postgres_tls` (never `postgres_data`), `docker compose up -d`.",
    );
  }
  if (info.needsNats) {
    lines.push("- **nats** (`nats:2-alpine -js`, persistent JetStream volume `nats_data`, internal network only).");
  }
  if (info.needsBlobstore) {
    lines.push(
      "",
      "## Object storage (S3)",
      "",
      "Sync your exported files to any S3-compatible bucket (Hetzner Object Storage, Scaleway, MinIO, AWS S3) and set `FILES_S3_*` in `.env`.",
    );
  }
  if (info.needsOidc) {
    lines.push(
      "",
      "## Team / admin login (OIDC)",
      "",
      `Point the \`OIDC_*\` variables in \`.env\` at your OpenID Connect issuer.${info.manifest.login === undefined ? "" : " It must take a client that proves itself with a key (private_key_jwt). Say in `.env` whose users come in; until then the app does not start."} Register these callback URLs:`,
      ...(info.hosts.length > 0
        ? info.hosts.map((h) => `- \`https://${h}/auth/callback\``)
        : ["- `http://localhost/auth/callback`"]),
    );
  }
  if (info.warnings.length > 0) {
    lines.push(
      "",
      "## Notes",
      "",
      ...info.warnings.map((w) => `- \`${w.path}\`: ${w.message}`),
    );
  }
  lines.push("");
  return lines.join("\n");
}

function hasNats(manifest: AppManifestV1): boolean {
  return Boolean(
    manifest.capabilities?.keyvalue ||
      manifest.capabilities?.messaging ||
      manifest.call?.length,
  );
}

function composeWarnings(manifest: AppManifestV1, ctx: ComposeContext): StandaloneWarning[] {
  const warnings: StandaloneWarning[] = [];
  (manifest.capabilities?.platform ?? []).forEach((capability, i) => {
    warnings.push({
      code: "platform-capability-not-available",
      path: `capabilities.platform[${i}]`,
      message: `the platform capability ${capability} exists only on the platform and is not rendered in Docker Compose`,
    });
  });
  (manifest.service ?? []).forEach((service, i) => {
    warnings.push({
      code: "service-not-rendered",
      path: `service[${i}]`,
      message: `service ${service.name} is not rendered; run standalone --compose once per service`,
    });
  });
  const { keyvalue, messaging } = manifest.capabilities ?? {};
  for (const [capability, wanted, what] of [["keyvalue", keyvalue, "key-value buckets"], ["messaging", messaging, "JetStream streams and their consumers"]] as const) {
    if (!wanted) continue;
    warnings.push({ code: "nats-resources-not-created", path: `capabilities.${capability}`, message: `create the app's ${what} on the NATS server before the app's first start` });
  }
  if (ctx.component) {
    warnings.push({
      code: "component-not-rendered",
      path: "component",
      message: "WebAssembly components need a container build before running in Docker Compose",
    });
  } else if (ctx.image !== undefined && !ctx.image.includes("@sha256:")) {
    warnings.push({
      code: "image-not-pinned",
      path: "image",
      message: `${ctx.image} names no digest; pin as <image>@sha256:<digest> for reproducible deployments`,
    });
  }
  return warnings;
}

function validateComposeContext(manifest: AppManifestV1, ctx: ComposeContext): void {
  if (!DNS_LABEL.test(ctx.appName)) {
    throw new Error(`invalid appName ${JSON.stringify(ctx.appName)}: expected a lowercase DNS label`);
  }
  if (manifest.kind !== "static" && !ctx.component && (ctx.image === undefined || ctx.image.trim() === "")) {
    throw new Error("invalid image: required for a service app");
  }
  if (ctx.port !== undefined && (!Number.isInteger(ctx.port) || ctx.port < 1 || ctx.port > 65535)) {
    throw new Error(`invalid port ${JSON.stringify(ctx.port)}: expected a port from 1 to 65535`);
  }
  for (const key of Object.keys(ctx.env ?? {})) {
    if (!ENV_NAME.test(key)) {
      throw new Error(`invalid env ${JSON.stringify(key)}: expected an uppercase environment variable name`);
    }
  }
}
