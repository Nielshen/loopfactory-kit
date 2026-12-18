import { parse as parseToml, TomlError } from "smol-toml";
import type {
  AppManifestV1,
  CallV1,
  CapabilitiesV1,
  ManifestError,
  ManifestErrorCode,
  ManifestWarning,
  NetworkV1,
  OutboundHost,
  ParseResult,
  PlatformCapabilityV1,
  ServiceRuntimeV1,
  ServiceV1,
} from "./types.ts";

/** An `app.toml` is small; a larger file is refused before parsing. */
export const MAX_MANIFEST_BYTES = 64 * 1024;

/** The fields each table allows; anything else is refused. */
export const KNOWN_FIELDS = {
  root: ["schema", "network", "capabilities", "call", "service"],
  network: ["outbound", "public"],
  capabilities: ["postgres", "blobstore", "keyvalue", "messaging", "platform"],
  keyvalue: ["buckets"],
  messaging: ["streams"],
  call: ["app", "subject"],
  service: ["name", "runtime"],
} as const;

export const SERVICE_RUNTIMES: readonly ServiceRuntimeV1[] = ["wasm", "native", "bun"];

/** The platform's own services an app may ask for; a closed list. */
export const PLATFORM_CAPABILITIES: readonly PlatformCapabilityV1[] = ["identity", "delivery", "insight"];

/** App, service, bucket and stream names: a short DNS label. */
const NAME = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const PORT = /^[1-9][0-9]{0,4}$/;
const SUBJECT_TOKEN = /^[A-Za-z0-9_-]+$/;
const MAX_HOST = 253;
const MAX_SUBJECT = 255;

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
    const network = this.network(doc["network"]);
    if (network) manifest.network = network;
    const capabilities = this.capabilities(doc["capabilities"]);
    if (capabilities) manifest.capabilities = capabilities;
    const calls = this.calls(doc["call"]);
    if (calls) manifest.call = calls;
    const services = this.services(doc["service"]);
    if (services) manifest.service = services;

    if (this.errors.length > 0) return { errors: this.errors };
    return { manifest, warnings: this.warnings };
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
    if (keyvalue !== undefined) capabilities.keyvalue = typeof keyvalue === "boolean" ? keyvalue : { buckets: keyvalue };
    const messaging = this.option(value["messaging"], "capabilities.messaging", "streams");
    if (messaging !== undefined) capabilities.messaging = typeof messaging === "boolean" ? messaging : { streams: messaging };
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

  /** A capability given as `true`/`false` or as a table with one list of names. */
  private option(value: unknown, path: string, field: "buckets" | "streams"): boolean | string[] | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "boolean") return value;
    if (!isTable(value)) {
      this.error("type", path, `expected true, false or a table with ${field}, found ${describe(value)}`);
      return undefined;
    }
    this.unknownFields(value, [field], path);
    if (value[field] === undefined) {
      this.error("required", `${path}.${field}`, "missing; use `true` for no fixed list");
      return undefined;
    }
    const names = this.strings(value[field], `${path}.${field}`, (name, p) => this.name(name, p));
    if (names && names.length === 0) this.error("required", `${path}.${field}`, "is empty; use `true` for no fixed list");
    return names;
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
      this.error("name", path, `${JSON.stringify(value)} is not a name: lower-case letters, digits and -, starting with a letter, at most 32 characters`);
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
