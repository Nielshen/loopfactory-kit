import { parse as parseToml, TomlError } from "smol-toml";
import type {
  AppKindV1,
  AppManifestV1,
  CallV1,
  CapabilitiesV1,
  LoginUsersV1,
  LoginV1,
  ManifestError,
  ManifestErrorCode,
  ManifestWarning,
  NetworkV1,
  OutboundHost,
  ParseResult,
  PasswordFileFormV1,
  PlatformCapabilityV1,
  PostgresV1,
  ScalingV1,
  ServiceRuntimeV1,
  ServiceV1,
  StaticV1,
} from "./types.ts";

/** An `app.toml` is small; a larger file is refused before parsing. */
export const MAX_MANIFEST_BYTES = 64 * 1024;

export const APP_KINDS: readonly AppKindV1[] = ["service", "static"];
export const DEFAULT_APP_KIND: AppKindV1 = "service";
export const DEFAULT_STATIC_DIR = "dist";
export const DEFAULT_STATIC_SPA = false;
export const MIN_IDLE_SECONDS = 60;
export const MAX_IDLE_SECONDS = 3600;
export const MIN_REPLICAS = 0;
export const MIN_MAX_REPLICAS = 1;
export const MAX_REPLICAS = 10;

/** The fields each table allows; anything else is refused. */
export const KNOWN_FIELDS = {
  root: ["schema", "network", "capabilities", "call", "service", "kind", "static", "scaling", "login", "secrets", "postgres"],
  network: ["outbound", "public"],
  capabilities: ["postgres", "blobstore", "keyvalue", "messaging", "platform"],
  keyvalue: ["buckets", "no_backup"],
  messaging: ["streams", "no_backup"],
  call: ["app", "subject"],
  service: ["name", "runtime"],
  static: ["dir", "spa"],
  scaling: ["scale_to_zero", "idle_seconds", "min_replicas", "max_replicas"],
  login: ["users", "native"],
  postgres: ["password_file"],
} as const;

export const SERVICE_RUNTIMES: readonly ServiceRuntimeV1[] = ["wasm", "native", "bun"];

/** The platform's own services an app may ask for; a closed list. */
export const PLATFORM_CAPABILITIES: readonly PlatformCapabilityV1[] = ["identity", "delivery", "insight", "secrets"];

/** Whose users sign in; a closed list. */
export const LOGIN_USERS: readonly LoginUsersV1[] = ["team"];

/** The forms of the database's password file an app can read; a closed list. */
export const PASSWORD_FILE_FORMS: readonly PasswordFileFormV1[] = [2];

export const MAX_SECRETS = 20;
export const MAX_SECRET_REASON = 200;

/** App, service, bucket, stream and secret names: a short DNS label. */
const NAME = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const PORT = /^[1-9][0-9]{0,4}$/;
const SUBJECT_TOKEN = /^[A-Za-z0-9_-]+$/;
const MAX_HOST = 253;
const MAX_SUBJECT = 255;
const MAX_STATIC_DIR = 255;
/** A scheme that is a reversed domain name, one slash, a path (RFC 8252, 7.1). */
const APP_SCHEME = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+:\/(?!\/)/;
const ADDRESS_PATH = /^(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+\/?$/;
const MAX_ADDRESS = 512;
const STATIC_DIR_SEGMENT = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*|\.[A-Za-z0-9_-][A-Za-z0-9._-]*)$/;

/** The names of an app's stores, and what else their table says. */
type StoreNames = { names: string[]; rest: { no_backup?: string[] } };

type Problem = { code: ManifestErrorCode; message: string };

/**
 * Parses and validates the text of an `app.toml`. Returns the manifest
 * with warnings, or every error found; never throws on bad input.
 */
export function parseAppManifest(text: string): ParseResult {
  if (new TextEncoder().encode(text).length > MAX_MANIFEST_BYTES) {
    return {
      errors: [
        { code: "too-large", path: "", message: `app.toml is larger than ${MAX_MANIFEST_BYTES} bytes` },
      ],
    };
  }
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(text, { integersAsBigInt: true, unsafeKeyBehaviour: "throw", maxDepth: 8 });
  } catch (error) {
    if (error instanceof TomlError) {
      const message = error.message.split("\n")[0]?.replace(/^Invalid TOML document: /, "") ?? "invalid TOML";
      return { errors: [{ code: "toml", path: "", message, line: error.line, column: error.column }] };
    }
    return { errors: [{ code: "toml", path: "", message: String(error) }] };
  }
  return new Validator().run(doc);
}

/**
 * Splits a valid `outbound` entry into host and port (443 by default).
 * Throws on an entry `parseAppManifest` would refuse.
 */
export function outboundHost(entry: string): OutboundHost {
  const result = checkOutbound(entry);
  if ("code" in result) throw new Error(`invalid outbound entry ${JSON.stringify(entry)}: ${result.message}`);
  return result;
}

class Validator {
  private readonly errors: ManifestError[] = [];
  private readonly warnings: ManifestWarning[] = [];

  run(doc: Record<string, unknown>): ParseResult {
    const schema = doc["schema"];
    if (schema === undefined) {
      this.error("required", "schema", "missing; the first line of app.toml is `schema = 1`");
    } else if (typeof schema !== "bigint") {
      this.error("type", "schema", `expected the integer 1, found ${describe(schema)}`);
    } else if (schema !== 1n) {
      return {
        errors: [
          { code: "schema-version", path: "schema", message: `version ${schema} is not supported; this check reads version 1` },
        ],
      };
    }
    this.unknownFields(doc, KNOWN_FIELDS.root, "");

    const manifest: AppManifestV1 = { schema: 1 };
    const kind = this.kind(doc["kind"]);
    if (kind !== undefined) manifest.kind = kind;
    const effectiveKind: AppKindV1 = kind ?? DEFAULT_APP_KIND;
    const network = this.network(doc["network"]);
    if (network) manifest.network = network;
    const capabilities = this.capabilities(doc["capabilities"]);
    if (capabilities) manifest.capabilities = capabilities;
    const calls = this.calls(doc["call"]);
    if (calls) manifest.call = calls;
    const services = this.services(doc["service"]);
    if (services) manifest.service = services;
    const staticConfig = this.staticConfig(doc["static"], effectiveKind, doc["kind"] === undefined || kind !== undefined);
    if (staticConfig) manifest.static = staticConfig;
    const scaling = this.scaling(doc["scaling"], effectiveKind);
    if (scaling) manifest.scaling = scaling;
    const login = this.login(doc["login"], effectiveKind, manifest);
    if (login) manifest.login = login;
    const secrets = this.secrets(doc["secrets"], effectiveKind);
    if (secrets) manifest.secrets = secrets;
    const postgres = this.postgres(doc["postgres"], effectiveKind, manifest);
    if (postgres) manifest.postgres = postgres;

    if (effectiveKind === "static") {
      this.checkStaticCompatibility(manifest);
    }

    if (this.errors.length > 0) return { errors: this.errors };
    return { manifest, warnings: this.warnings };
  }

  private kind(value: unknown): AppKindV1 | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string") {
      this.error("type", "kind", `expected a string (${APP_KINDS.join(" or ")}), found ${describe(value)}`);
      return undefined;
    }
    const known = APP_KINDS.find((k) => k === value);
    if (!known) {
      this.error("kind", "kind", `unknown kind ${JSON.stringify(value)}; expected one of ${APP_KINDS.join(", ")}`);
      return undefined;
    }
    return known;
  }

  private staticConfig(value: unknown, effectiveKind: AppKindV1, kindValid: boolean): StaticV1 | undefined {
    if (value === undefined) {
      return effectiveKind === "static" ? { dir: DEFAULT_STATIC_DIR, spa: DEFAULT_STATIC_SPA } : undefined;
    }
    if (!this.table(value, "static")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.static, "static");
    if (kindValid && effectiveKind !== "static") {
      this.error("incompatible", "static", '[static] is only allowed when kind = "static"');
    }
    let dir = DEFAULT_STATIC_DIR;
    const rawDir = value["dir"];
    if (rawDir !== undefined) {
      if (typeof rawDir !== "string") {
        this.error("type", "static.dir", `expected a string, found ${describe(rawDir)}`);
      } else {
        const problem = checkStaticDir(rawDir);
        if (problem) this.error(problem.code, "static.dir", problem.message);
        else dir = rawDir;
      }
    }
    let spa = DEFAULT_STATIC_SPA;
    const rawSpa = value["spa"];
    if (rawSpa !== undefined) {
      if (typeof rawSpa !== "boolean") {
        this.error("type", "static.spa", `expected true or false, found ${describe(rawSpa)}`);
      } else {
        spa = rawSpa;
      }
    }
    return { dir, spa };
  }

  private scaling(value: unknown, effectiveKind: AppKindV1): ScalingV1 | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "scaling")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.scaling, "scaling");
    if (effectiveKind === "static") {
      this.error(
        "incompatible",
        "scaling",
        '[scaling] (including scale_to_zero) is not available for kind = "static" apps; a static site has no pods to scale',
      );
      return undefined;
    }

    const scaling: ScalingV1 = {};
    const rawS2z = value["scale_to_zero"];
    if (rawS2z !== undefined) {
      if (typeof rawS2z === "boolean") scaling.scale_to_zero = rawS2z;
      else this.error("type", "scaling.scale_to_zero", `expected true or false, found ${describe(rawS2z)}`);
    }

    const idle = this.boundedInt(value["idle_seconds"], "scaling.idle_seconds", MIN_IDLE_SECONDS, MAX_IDLE_SECONDS);
    if (idle !== undefined) scaling.idle_seconds = idle;

    const min = this.boundedInt(value["min_replicas"], "scaling.min_replicas", MIN_REPLICAS, MAX_REPLICAS);
    if (min !== undefined) scaling.min_replicas = min;

    const max = this.boundedInt(value["max_replicas"], "scaling.max_replicas", MIN_MAX_REPLICAS, MAX_REPLICAS);
    if (max !== undefined) scaling.max_replicas = max;

    if (scaling.scale_to_zero === true) {
      if (scaling.min_replicas !== undefined && scaling.min_replicas > 0) {
        this.error("incompatible", "scaling.min_replicas", "min_replicas must be 0 when scale_to_zero is true");
      } else if (scaling.min_replicas === undefined) {
        scaling.min_replicas = 0;
      }
    } else {
      if (scaling.idle_seconds !== undefined) {
        this.error("incompatible", "scaling.idle_seconds", "idle_seconds requires scale_to_zero = true");
      }
      if (scaling.min_replicas === 0) {
        this.error("incompatible", "scaling.min_replicas", "min_replicas = 0 requires scale_to_zero = true");
      }
    }

    if (scaling.min_replicas !== undefined && scaling.max_replicas !== undefined && scaling.min_replicas > scaling.max_replicas) {
      this.error(
        "range",
        "scaling.min_replicas",
        `min_replicas (${scaling.min_replicas}) must not exceed max_replicas (${scaling.max_replicas})`,
      );
    }

    return scaling;
  }

  /** After `network` and `capabilities`, which it needs. */
  private login(value: unknown, effectiveKind: AppKindV1, manifest: AppManifestV1): LoginV1 | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "login")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.login, "login");
    if (effectiveKind === "static") {
      this.error("incompatible", "login", '[login] is not available for kind = "static" apps; without a server the tokens would lie in the browser\'s script');
      return undefined;
    }
    if (manifest.capabilities?.postgres !== true) {
      this.error("incompatible", "login", "[login] needs postgres = true in [capabilities]; the sessions live in the app's database");
    }
    const users = this.loginUsers(value);
    const native = this.strings(value["native"], "login.native", (entry, path) => {
      const problem = checkNativeAddress(entry, manifest.network?.public ?? []);
      if (problem) this.error(problem.code, path, problem.message);
    });
    return users && { users, ...(native === undefined ? {} : { native }) };
  }

  private loginUsers(login: Record<string, unknown>): LoginUsersV1 | undefined {
    const users = this.requiredString(login, "users", "login");
    if (users === undefined) return undefined;
    const known = LOGIN_USERS.find((name) => name === users);
    if (known === undefined) {
      const why = users === "own" ? "users of the app's own are not supported yet" : `unknown users ${JSON.stringify(users)}`;
      this.error("login-users", "login.users", `${why}; expected ${LOGIN_USERS.join(" or ")}`);
    }
    return known;
  }

  /**
   * No message repeats a name or a reason, only the place in the table: somebody
   * may have put the value there.
   */
  private secrets(value: unknown, effectiveKind: AppKindV1): Record<string, string> | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "secrets")) return undefined;
    if (effectiveKind === "static") {
      this.error("incompatible", "secrets", '[secrets] is not available for kind = "static" apps; everything a static site has, its visitors can read');
      return undefined;
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_SECRETS) this.error("range", "secrets", `${entries.length} secrets; at most ${MAX_SECRETS} are allowed`);
    // An object has these first, whatever the file's order, so no place is right.
    if (entries.some(([name]) => /^[0-9]+$/.test(name))) {
      this.error("name", "secrets", `an entry whose name has digits alone: ${SECRET_NAME}`);
      return undefined;
    }
    const secrets: Record<string, string> = {};
    for (const [at, [name, reason]] of entries.entries()) {
      const entry = `entry ${at + 1} of the table`;
      if (!NAME.test(name)) this.error("name", "secrets", `${entry}: ${SECRET_NAME}`);
      else if (typeof reason !== "string") this.error("type", "secrets", `${entry}: expected a string that says what the secret is for, found ${describe(reason)}`);
      else if (!isReason(reason)) this.error("secret-reason", "secrets", `${entry}: ${SECRET_REASON}`);
      else secrets[name] = reason;
    }
    return secrets;
  }

  /** After `capabilities`, which it needs. */
  private postgres(value: unknown, effectiveKind: AppKindV1, manifest: AppManifestV1): PostgresV1 | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "postgres")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.postgres, "postgres");
    if (effectiveKind === "static") {
      this.error("incompatible", "postgres", '[postgres] is not available for kind = "static" apps; a static site has no database');
      return undefined;
    }
    if (manifest.capabilities?.postgres !== true) {
      this.error("incompatible", "postgres", "[postgres] needs postgres = true in [capabilities]; an app without a database leaves it out");
    }
    const form = value["password_file"];
    if (form === undefined) return {};
    if (typeof form !== "bigint") {
      this.error("type", "postgres.password_file", `expected the integer ${PASSWORD_FILE_FORMS.join(" or ")}, found ${describe(form)}`);
      return undefined;
    }
    const known = PASSWORD_FILE_FORMS.find((one) => BigInt(one) === form);
    if (known === undefined) {
      this.error("password-file", "postgres.password_file", `form ${form} is not known; expected ${PASSWORD_FILE_FORMS.join(" or ")}, and only with code that reads it: the password now in line 1, the next one in line 2`);
      return undefined;
    }
    return { password_file: known };
  }

  private checkStaticCompatibility(manifest: AppManifestV1): void {
    const caps = manifest.capabilities;
    if (caps?.postgres === true) {
      this.error("incompatible", "capabilities.postgres", 'postgres is not available for kind = "static" apps; static sites have no backend workload');
    }
    if (caps?.blobstore === true) {
      this.error("incompatible", "capabilities.blobstore", 'blobstore is not available for kind = "static" apps; static sites have no backend workload');
    }
    if (caps?.keyvalue !== undefined && caps.keyvalue !== false) {
      this.error("incompatible", "capabilities.keyvalue", 'NATS keyvalue is not available for kind = "static" apps; static sites have no backend workload');
    }
    if (caps?.messaging !== undefined && caps.messaging !== false) {
      this.error("incompatible", "capabilities.messaging", 'NATS messaging is not available for kind = "static" apps; static sites have no backend workload');
    }
    if (caps?.platform !== undefined && caps.platform.length > 0) {
      this.error("incompatible", "capabilities.platform", 'platform capabilities are not available for kind = "static" apps; static sites have no backend workload');
    }
    if (manifest.call !== undefined && manifest.call.length > 0) {
      this.error("incompatible", "call", 'NATS calls ([[call]]) are not available for kind = "static" apps; static sites have no backend workload');
    }
    if (manifest.service !== undefined && manifest.service.length > 0) {
      this.error("incompatible", "service", '[[service]] is not available for kind = "static" apps; use kind = "service" for backend workloads');
    }
    if (manifest.network?.outbound !== undefined && manifest.network.outbound.length > 0) {
      this.error("incompatible", "network.outbound", 'network.outbound is not available for kind = "static" apps; static sites make no server-side outbound requests');
    }
  }

  private boundedInt(value: unknown, path: string, min: number, max: number): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "bigint") {
      this.error("type", path, `expected an integer between ${min} and ${max}, found ${describe(value)}`);
      return undefined;
    }
    if (value < BigInt(min) || value > BigInt(max)) {
      this.error("range", path, `expected an integer between ${min} and ${max}, found ${value}`);
      return undefined;
    }
    return Number(value);
  }

  private network(value: unknown): NetworkV1 | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "network")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.network, "network");
    const network: NetworkV1 = {};
    const outbound = this.strings(value["outbound"], "network.outbound", (entry, path) => {
      const result = checkOutbound(entry);
      if ("code" in result) this.error(result.code, path, result.message);
    });
    if (outbound) network.outbound = outbound;
    const domains = this.strings(value["public"], "network.public", (entry, path) => {
      const problem = checkPublic(entry);
      if (problem) this.error(problem.code, path, problem.message);
    });
    if (domains) network.public = domains;
    return network;
  }

  private capabilities(value: unknown): CapabilitiesV1 | undefined {
    if (value === undefined) return undefined;
    if (!this.table(value, "capabilities")) return undefined;
    this.unknownFields(value, KNOWN_FIELDS.capabilities, "capabilities");
    const capabilities: CapabilitiesV1 = {};
    for (const key of ["postgres", "blobstore"] as const) {
      const flag = value[key];
      if (flag === undefined) continue;
      if (typeof flag === "boolean") capabilities[key] = flag;
      else this.error("type", `capabilities.${key}`, `expected true or false, found ${describe(flag)}`);
    }
    const keyvalue = this.option(value["keyvalue"], "capabilities.keyvalue", "buckets");
    if (keyvalue !== undefined) capabilities.keyvalue = typeof keyvalue === "boolean" ? keyvalue : { buckets: keyvalue.names, ...keyvalue.rest };
    const messaging = this.option(value["messaging"], "capabilities.messaging", "streams");
    if (messaging !== undefined) capabilities.messaging = typeof messaging === "boolean" ? messaging : { streams: messaging.names, ...messaging.rest };
    const platform = this.platform(value["platform"]);
    if (platform) capabilities.platform = platform;
    return capabilities;
  }

  /** Names from the closed list `PLATFORM_CAPABILITIES`, each at most once. */
  private platform(value: unknown): PlatformCapabilityV1[] | undefined {
    const known: PlatformCapabilityV1[] = [];
    const names = this.strings(value, "capabilities.platform", (name, path) => {
      const capability = PLATFORM_CAPABILITIES.find((c) => c === name);
      if (capability) known.push(capability);
      else {
        this.error(
          "platform-capability",
          path,
          `unknown platform capability ${JSON.stringify(name)}; expected one of ${PLATFORM_CAPABILITIES.join(", ")}`,
        );
      }
    });
    return names && known;
  }

  /**
   * A capability given as `true`/`false` or as a table with a list of names,
   * and optionally those of them the backup leaves out.
   */
  private option(value: unknown, path: string, field: "buckets" | "streams"): boolean | StoreNames | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "boolean") return value;
    if (!isTable(value)) {
      this.error("type", path, `expected true, false or a table with ${field}, found ${describe(value)}`);
      return undefined;
    }
    this.unknownFields(value, [field, "no_backup"], path);
    if (value[field] === undefined) {
      this.error("required", `${path}.${field}`, "missing; use `true` for no fixed list");
      return undefined;
    }
    const names = this.strings(value[field], `${path}.${field}`, (name, p) => this.name(name, p));
    if (names && names.length === 0) this.error("required", `${path}.${field}`, "is empty; use `true` for no fixed list");
    const left = this.strings(value["no_backup"], `${path}.no_backup`, (name, p) => {
      if (names && !names.includes(name)) {
        this.error("incompatible", p, `${JSON.stringify(name)} is not one of ${field}`);
      }
    });
    return names && { names, rest: left === undefined ? {} : { no_backup: left } };
  }

  private calls(value: unknown): CallV1[] | undefined {
    const entries = this.tables(value, "call");
    if (!entries) return undefined;
    const seen = new Set<string>();
    const calls: CallV1[] = [];
    entries.forEach((entry, i) => {
      const path = `call[${i}]`;
      this.unknownFields(entry, KNOWN_FIELDS.call, path);
      const app = this.requiredString(entry, "app", path);
      if (app !== undefined) this.name(app, `${path}.app`);
      const subject = this.requiredString(entry, "subject", path);
      if (subject !== undefined) {
        const problem = checkSubject(subject);
        if (problem) this.error(problem.code, `${path}.subject`, problem.message);
      }
      if (app === undefined || subject === undefined) return;
      const key = `${app} ${subject}`;
      if (seen.has(key)) this.error("duplicate", path, `the call to ${app} on ${subject} is listed twice`);
      seen.add(key);
      calls.push({ app, subject });
    });
    return calls;
  }

  private services(value: unknown): ServiceV1[] | undefined {
    const entries = this.tables(value, "service");
    if (!entries) return undefined;
    const seen = new Set<string>();
    const services: ServiceV1[] = [];
    entries.forEach((entry, i) => {
      const path = `service[${i}]`;
      this.unknownFields(entry, KNOWN_FIELDS.service, path);
      const name = this.requiredString(entry, "name", path);
      if (name !== undefined) {
        this.name(name, `${path}.name`);
        if (seen.has(name)) this.error("duplicate", `${path}.name`, `service ${name} is listed twice`);
        seen.add(name);
      }
      const runtime = this.requiredString(entry, "runtime", path);
      let known: ServiceRuntimeV1 | undefined;
      if (runtime !== undefined) {
        known = SERVICE_RUNTIMES.find((r) => r === runtime);
        if (!known) {
          this.error("runtime", `${path}.runtime`, `unknown runtime ${JSON.stringify(runtime)}; expected one of ${SERVICE_RUNTIMES.join(", ")}`);
        } else if (known === "bun") {
          this.warnings.push({
            code: "bun-exception",
            path: `${path}.runtime`,
            message: 'runtime "bun" is an exception the platform owner registers; without one, the platform does not build this service',
          });
        }
      }
      if (name !== undefined && known) services.push({ name, runtime: known });
    });
    return services;
  }

  private table(value: unknown, path: string): value is Record<string, unknown> {
    if (isTable(value)) return true;
    this.error("type", path, `expected a table ([${path}]), found ${describe(value)}`);
    return false;
  }

  private tables(value: unknown, path: string): Record<string, unknown>[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
      this.error("type", path, `expected an array of tables ([[${path}]]), found ${describe(value)}`);
      return undefined;
    }
    const tables: Record<string, unknown>[] = [];
    value.forEach((entry: unknown, i) => {
      if (isTable(entry)) tables.push(entry);
      else this.error("type", `${path}[${i}]`, `expected a table, found ${describe(entry)}`);
    });
    return tables.length === value.length ? tables : undefined;
  }

  /** A list of distinct strings, each checked by `each`. */
  private strings(value: unknown, path: string, each: (entry: string, path: string) => void): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
      this.error("type", path, `expected a list of strings, found ${describe(value)}`);
      return undefined;
    }
    const seen = new Set<string>();
    const out: string[] = [];
    value.forEach((entry: unknown, i) => {
      const p = `${path}[${i}]`;
      if (typeof entry !== "string") {
        this.error("type", p, `expected a string, found ${describe(entry)}`);
        return;
      }
      if (seen.has(entry)) this.error("duplicate", p, `${JSON.stringify(entry)} is listed twice`);
      seen.add(entry);
      each(entry, p);
      out.push(entry);
    });
    return out;
  }

  private requiredString(table: Record<string, unknown>, field: string, path: string): string | undefined {
    const value = table[field];
    if (value === undefined) {
      this.error("required", `${path}.${field}`, "missing");
      return undefined;
    }
    if (typeof value !== "string") {
      this.error("type", `${path}.${field}`, `expected a string, found ${describe(value)}`);
      return undefined;
    }
    return value;
  }

  private name(value: string, path: string): void {
    if (!NAME.test(value)) {
      this.error("name", path, `${JSON.stringify(value)} is not a name: ${NAME_RULE}`);
    }
  }

  private unknownFields(table: Record<string, unknown>, known: readonly string[], path: string): void {
    for (const key of Object.keys(table)) {
      if (known.includes(key)) continue;
      const near = known.find((k) => distance(k, key) <= 2);
      const hint = near ? `; did you mean ${near}?` : `; allowed: ${known.join(", ")}`;
      this.error("unknown-field", path ? `${path}.${key}` : key, `unknown field${hint}`);
    }
  }

  private error(code: ManifestErrorCode, path: string, message: string): void {
    this.errors.push({ code, path, message });
  }
}

function checkOutbound(entry: string): OutboundHost | Problem {
  if (entry === "*" || entry.startsWith("*:")) {
    return { code: "wildcard", message: "a bare * would allow every host; name the hosts" };
  }
  const parts = entry.split(":");
  if (parts.length > 2) return { code: "host", message: "expected host or host:port; IP addresses are not allowed" };
  const [host = "", portText] = parts;
  let port = 443;
  if (portText !== undefined) {
    port = Number(portText);
    if (!PORT.test(portText) || port > 65535) {
      return { code: "port", message: `${JSON.stringify(portText)} is not a port: a number from 1 to 65535` };
    }
  }
  if (!host.includes("*")) {
    const problem = checkHostName(host);
    return problem ?? { host, port, wildcard: false };
  }
  const rest = host.slice(2);
  if (!host.startsWith("*.") || rest.includes("*")) {
    return { code: "wildcard", message: "a wildcard matches one level only and stands alone at the start: *.example.com" };
  }
  if (!rest.includes(".")) {
    return { code: "wildcard", message: "a wildcard needs a domain of two labels or more below it: *.example.com, not *.com" };
  }
  const problem = checkHostName(rest);
  return problem ?? { host, port, wildcard: true };
}

function checkPublic(entry: string): Problem | undefined {
  if (entry.includes(":")) return { code: "domain", message: "a public domain takes no port; the platform serves it on 443" };
  if (entry.includes("*")) return { code: "domain", message: "a public domain is an exact name; wildcards are not allowed" };
  const problem = checkHostName(entry);
  return problem && { code: "domain", message: problem.message };
}

/**
 * The issuer compares a return address letter by letter and sends the user's
 * code there, so it is written in one form only: no query, no port, no `..`.
 */
function checkNativeAddress(entry: string, domains: readonly string[]): Problem | undefined {
  const problem = (message: string): Problem => ({ code: "login-address", message });
  if (entry.length > MAX_ADDRESS) return problem(`the address is longer than ${MAX_ADDRESS} characters`);
  if (/^http:/i.test(entry)) return problem("http is refused: whoever is on the way could read the user's code; use https");
  if (entry.startsWith("https://")) {
    const [host = "", ...path] = entry.slice("https://".length).split("/");
    if (!domains.includes(host)) return problem(`${JSON.stringify(host)} is not one of the domains in network.public`);
    if (path[0] === "auth") return problem("the paths below /auth/ are for the sign-in on the web");
    if (!ADDRESS_PATH.test(entry.slice("https://".length + host.length))) return problem(`${JSON.stringify(entry)} must end in a plain path such as /app/callback, without a query`);
    return undefined;
  }
  const scheme = APP_SCHEME.exec(entry)?.[0];
  if (scheme === undefined || !ADDRESS_PATH.test(entry.slice(scheme.length - 1))) {
    return problem(`${JSON.stringify(entry)} is neither an https address on a domain in network.public nor a scheme of the app's own such as com.example.shop:/callback`);
  }
  return undefined;
}

function checkHostName(host: string): Problem | undefined {
  if (host.length === 0) return { code: "host", message: "the host name is empty" };
  if (host.length > MAX_HOST) return { code: "host", message: `the host name is longer than ${MAX_HOST} characters` };
  if (host !== host.toLowerCase()) return { code: "host", message: "write host names in lower case" };
  const labels = host.split(".");
  if (labels.length < 2) return { code: "host", message: `${JSON.stringify(host)} is not a full host name such as api.example.com` };
  if (labels.every((l) => /^[0-9]+$/.test(l))) {
    return { code: "host", message: "IP addresses are not allowed; name the host" };
  }
  for (const label of labels) {
    if (!LABEL.test(label)) return { code: "host", message: `${JSON.stringify(label)} is not a valid label of a host name` };
  }
  if (!TOP_LEVEL.test(labels[labels.length - 1] ?? "")) {
    return { code: "host", message: "the top-level domain must start with a letter" };
  }
  return undefined;
}

const NAME_RULE = "lower-case letters, digits and -, starting with a letter, at most 32 characters";
const SECRET_NAME = `a secret's name has ${NAME_RULE}; the secret's value never stands in this file`;
const SECRET_REASON = `say in two words or more, on one line of at most ${MAX_SECRET_REASON} characters, what the secret is for; never its value, which does not belong into this file`;

/** Two words at least, which a key or a password seldom has. */
function isReason(reason: string): boolean {
  // Characters, as JSON Schema counts them, and not UTF-16 units.
  return [...reason].length <= MAX_SECRET_REASON && /^[^\s\p{Cc}]+(?: +[^\s\p{Cc}]+)+$/u.test(reason);
}

function checkSubject(subject: string): Problem | undefined {
  if (subject.includes("*") || subject.includes(">")) {
    return { code: "subject", message: "a call names one subject; the wildcards * and > are not allowed" };
  }
  if (subject.length === 0 || subject.length > MAX_SUBJECT) {
    return { code: "subject", message: `a subject has 1 to ${MAX_SUBJECT} characters` };
  }
  if (!subject.split(".").every((t) => SUBJECT_TOKEN.test(t))) {
    return { code: "subject", message: "a subject is dot-separated tokens of letters, digits, _ and -" };
  }
  return undefined;
}

function checkStaticDir(dir: string): Problem | undefined {
  if (dir.length === 0) return { code: "path", message: "static.dir must not be empty" };
  if (dir.length > MAX_STATIC_DIR) return { code: "path", message: `static.dir is longer than ${MAX_STATIC_DIR} characters` };
  if (dir.includes("\0")) return { code: "path", message: "static.dir must not contain null bytes" };
  for (let i = 0; i < dir.length; i++) {
    const code = dir.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return { code: "path", message: "static.dir must not contain control characters" };
    }
  }
  if (dir.startsWith("/")) return { code: "path", message: "static.dir must be a relative path (no leading /)" };
  if (dir.includes("\\")) return { code: "path", message: "static.dir must use forward slashes (/), not backslashes" };
  const segments = dir.split("/");
  for (const segment of segments) {
    if (segment === "..") return { code: "path", message: 'static.dir must not traverse parent directories ("..")' };
    if (segment === ".") return { code: "path", message: 'static.dir must name a subdirectory, not "."' };
    if (segment.length === 0 || segment.trim().length === 0) {
      return { code: "path", message: "static.dir must not contain empty or whitespace-only path segments" };
    }
    if (segment.startsWith("-")) {
      return { code: "path", message: 'static.dir path segments must not start with "-"' };
    }
    if (!STATIC_DIR_SEGMENT.test(segment)) {
      return {
        code: "path",
        message: 'static.dir path segments may only contain ASCII letters, digits, ".", "_" and "-" (no leading "-", whitespace or shell characters)',
      };
    }
  }
  return undefined;
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function describe(value: unknown): string {
  if (typeof value === "string") return "a string";
  if (typeof value === "bigint") return "an integer";
  if (typeof value === "number") return "a number";
  if (typeof value === "boolean") return "a boolean";
  if (Array.isArray(value)) return "a list";
  if (value instanceof Date) return "a date";
  return "a table";
}

/** Levenshtein distance, for "did you mean" hints on short field names. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}
