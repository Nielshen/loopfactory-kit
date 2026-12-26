/**
 * EU-native transactional email adapter for Scaleway Transactional Email (TEM,
 * Paris `fr-par`, GDPR / zero US sub-processors).
 *
 * Reads the Scaleway API secret key from a mounted file on every send (or
 * explicit reader) so rotated keys take effect without restarting the app and
 * no secret ever lives in clear environment variables on the platform.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type MailAddress, type Mailer, normalizeAddress, validateMessage } from "./mail.ts";

/** Scaleway EU regions supporting Transactional Email. */
export const SCALEWAY_EU_REGIONS = ["fr-par"] as const;
export type ScalewayEuRegion = (typeof SCALEWAY_EU_REGIONS)[number];

const DEFAULT_BASE_URL = "https://api.scaleway.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MailFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ScalewayTemConfig {
  /** Scaleway project UUID that owns the verified sending domain. */
  readonly projectId: string;
  /** Default sender address (must belong to a verified Scaleway TEM domain). */
  readonly from: string | MailAddress;
  /** Path to the mounted file holding the Scaleway `X-Auth-Token` secret key. */
  readonly secretFile?: string;
  /** Direct token reader (for tests or custom secret loaders; takes precedence over `secretFile`). */
  readonly readToken?: () => string;
  /** EU region (defaults to `"fr-par"`). */
  readonly region?: ScalewayEuRegion;
  /** API origin override (must be HTTPS; defaults to `https://api.scaleway.com`). */
  readonly baseUrl?: string;
  /** Request timeout in ms (defaults to 10 000). */
  readonly timeoutMs?: number;
  /** Injectable `fetch` implementation for tests. */
  readonly fetch?: MailFetch;
}

/** Creates an EU-native Scaleway TEM mailer. */
export function createScalewayTemMailer(config: ScalewayTemConfig): Mailer {
  if (!PROJECT_ID.test(config.projectId)) {
    throw new Error("Scaleway TEM projectId must be a valid UUID");
  }
  const region: ScalewayEuRegion = config.region ?? "fr-par";
  if (!SCALEWAY_EU_REGIONS.includes(region)) {
    throw new Error(`unsupported Scaleway EU region: ${String(region)}`);
  }
  const from = normalizeAddress(config.from);
  const baseUrl = normalizeBaseUrl(config.baseUrl ?? DEFAULT_BASE_URL);
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
    throw new Error("timeoutMs must be between 1 and 60000");
  }
  const tokenReader = config.readToken ?? fileTokenReader(config.secretFile);
  const sendFetch: MailFetch = config.fetch ?? ((input, init) => fetch(input, init));
  const endpoint = `${baseUrl}/transactional-email/v1alpha1/regions/${region}/emails`;

  return {
    async send(message, signal) {
      const normalized = validateMessage(message);
      const token = tokenReader().trim();
      if (token === "" || /[\r\n]/.test(token)) {
        throw new Error("Scaleway TEM secret token is empty or malformed");
      }
      const payload: Record<string, unknown> = {
        from,
        to: normalized.to,
        subject: normalized.subject,
        text: normalized.text,
        project_id: config.projectId,
        ...(normalized.html === undefined ? {} : { html: normalized.html }),
        ...(normalized.replyTo === undefined
          ? {}
          : {
              additional_headers: [
                {
                  key: "Reply-To",
                  value: normalized.replyTo.name
                    ? `${normalized.replyTo.name} <${normalized.replyTo.email}>`
                    : normalized.replyTo.email,
                },
              ],
            }),
      };

      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);
      const response = await sendFetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-auth-token": token,
        },
        body: JSON.stringify(payload),
        redirect: "error",
        signal: combinedSignal,
      });
      if (!response.ok) {
        // Never echo token or raw provider payload that might carry credentials.
        throw new Error(`Scaleway TEM rejected request with HTTP ${response.status}`);
      }
      const body = (await response.json()) as { emails?: readonly { id?: unknown }[] };
      const id = typeof body.emails?.[0]?.id === "string" ? body.emails[0].id : "";
      if (id === "") {
        throw new Error("Scaleway TEM returned a response without an email id");
      }
      return { id, provider: `scaleway-tem:${region}` };
    },
  };
}

/**
 * Builds an EU-native mailer from process environment variables:
 * - `MAIL_PROVIDER`: `"scaleway-tem"` (default)
 * - `MAIL_FROM`: sender address (required)
 * - `MAIL_PROJECT_ID`: Scaleway project UUID (required)
 * - `MAIL_REGION`: `"fr-par"` (default)
 * - `MAIL_SECRET_FILE`: path to API key file (defaults to `$APP_SECRETS_DIR/mail-api-key`)
 */
export function mailerFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly fetch?: MailFetch } = {},
): Mailer {
  const provider = (env.MAIL_PROVIDER ?? "scaleway-tem").trim();
  if (provider !== "scaleway-tem") {
    throw new Error(`unsupported MAIL_PROVIDER ${JSON.stringify(provider)}: expected "scaleway-tem"`);
  }
  const from = requiredEnv(env, "MAIL_FROM");
  const projectId = requiredEnv(env, "MAIL_PROJECT_ID");
  const region = (env.MAIL_REGION ?? "fr-par").trim() as ScalewayEuRegion;
  const secretFile =
    env.MAIL_SECRET_FILE?.trim() ||
    (env.APP_SECRETS_DIR ? join(env.APP_SECRETS_DIR, "mail-api-key") : undefined);
  if (secretFile === undefined || secretFile === "") {
    throw new Error("MAIL_SECRET_FILE or APP_SECRETS_DIR must be set");
  }
  return createScalewayTemMailer({
    projectId,
    from,
    region,
    secretFile,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

function fileTokenReader(secretFile: string | undefined): () => string {
  if (secretFile === undefined || secretFile.trim() === "") {
    throw new Error("Scaleway TEM requires either secretFile or readToken");
  }
  const path = secretFile.trim();
  return () => readFileSync(path, "utf8");
}

function normalizeBaseUrl(raw: string): string {
  const parsed = URL.parse(raw);
  if (parsed === null || parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    throw new Error(`invalid Scaleway TEM baseUrl ${JSON.stringify(raw)}: must be an https:// origin without credentials`);
  }
  return parsed.origin;
}

function requiredEnv(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}
