/**
 * Hand-written guards for every request and reply of the protocol. No
 * schema library: the kit's curated list has none, and the rules are
 * small. A guard never throws; it returns the value or every problem
 * found, each with a path such as `value.items[3].status.ready`.
 *
 * Requests are checked strictly: an unknown field is refused, so a typo
 * never passes silently. Replies are checked tolerantly: an unknown field
 * passes, so the platform can add a field within v1 without breaking an
 * older reader.
 */
import { ERROR_CODES, ROLES, isOpId, opSpec } from "./ops.ts";
import type { ErrorReply, OpId, ReplyOf, RequestOf } from "./types.ts";

export interface GuardProblem {
  /** Where, such as `value.items[0].health`; empty for the whole body. */
  path: string;
  message: string;
}

export type GuardResult<T> = { ok: true; value: T } | { ok: false; problems: GuardProblem[] };

type Check = (value: unknown, path: string, out: GuardProblem[]) => void;

// ---------------------------------------------------------------------------
// Building blocks

const at = (path: string, key: string) => (path === "" ? key : `${path}.${key}`);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const has = (value: Record<string, unknown>, key: string) => Object.hasOwn(value, key);

/**
 * Keys that change an object's prototype or shadow its machinery when a
 * consumer merges a body into another object. Refused everywhere, in
 * requests and replies alike.
 */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function forbiddenKeys(value: Record<string, unknown>, path: string, out: GuardProblem[]): void {
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) out.push({ path: at(path, key), message: "a key that is never allowed" });
  }
}

function pattern(re: RegExp, what: string, max = 4096): Check {
  return (value, path, out) => {
    if (typeof value !== "string") out.push({ path, message: `expected ${what}, got ${kind(value)}` });
    else if (value.length > max || !re.test(value)) out.push({ path, message: `expected ${what}` });
  };
}

function kind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** A string of at most `max` characters with at least one that is not white space. */
const text = (max = 4096): Check => pattern(/\S/, "a string that is not blank", max);

/** Printable ASCII without spaces: ids, revisions, cursors, tokens. */
const token = (max = 512): Check => pattern(/^[\x21-\x7e]+$/, "a token of printable ASCII", max);

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/;

/** An RFC 3339 time in UTC that names a real instant: no 30 February, no 24:00. */
const timestamp: Check = (value, path, out) => {
  const m = typeof value === "string" ? TIMESTAMP.exec(value) : null;
  const [year, month, day, hour, minute, second] = (m?.slice(1, 7) ?? []).map(Number);
  const real =
    m !== null &&
    month !== undefined &&
    day !== undefined &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= new Date(Date.UTC(year!, month, 0)).getUTCDate() &&
    hour! <= 23 &&
    minute! <= 59 &&
    second! <= 59;
  if (!real) out.push({ path, message: "expected an RFC 3339 time in UTC" });
};

const https: Check = (value, path, out) => {
  if (typeof value !== "string" || value.length > 4096) {
    out.push({ path, message: "expected an https URL" });
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    out.push({ path, message: "expected an https URL" });
    return;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    out.push({ path, message: "expected an https URL without credentials" });
  }
};

/** An integer from `min` to 2^32 - 1: no 64-bit integer on the wire. */
const uint = (min = 0, max = 0xffff_ffff): Check => (value, path, out) => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    out.push({ path, message: `expected an integer from ${min} to ${max}` });
  }
};

const finite: Check = (value, path, out) => {
  if (typeof value !== "number" || !Number.isFinite(value)) out.push({ path, message: "expected a finite number" });
};

const bool: Check = (value, path, out) => {
  if (typeof value !== "boolean") out.push({ path, message: `expected a boolean, got ${kind(value)}` });
};

function oneOf(values: readonly string[]): Check {
  return (value, path, out) => {
    if (typeof value !== "string" || !values.includes(value)) {
      out.push({ path, message: `expected one of ${values.join(", ")}` });
    }
  };
}

function literal(expected: unknown): Check {
  return (value, path, out) => {
    if (value !== expected) out.push({ path, message: `expected ${JSON.stringify(expected)}` });
  };
}

function array(item: Check, max = 10_000): Check {
  return (value, path, out) => {
    if (!Array.isArray(value)) {
      out.push({ path, message: `expected an array, got ${kind(value)}` });
      return;
    }
    if (value.length > max) out.push({ path, message: `expected at most ${max} entries` });
    value.forEach((entry, i) => item(entry, `${path}[${i}]`, out));
  };
}

function unique(item: Check, max?: number): Check {
  const each = array(item, max);
  return (value, path, out) => {
    each(value, path, out);
    if (Array.isArray(value) && new Set(value).size !== value.length) out.push({ path, message: "expected no duplicates" });
  };
}

function record(item: Check, key?: { pattern: RegExp; what: string; max: number }): Check {
  return (value, path, out) => {
    if (!isObject(value)) {
      out.push({ path, message: `expected an object, got ${kind(value)}` });
      return;
    }
    forbiddenKeys(value, path, out);
    const entries = Object.entries(value);
    if (key !== undefined && entries.length > key.max) out.push({ path, message: `expected at most ${key.max} keys` });
    for (const [name, entry] of entries) {
      if (FORBIDDEN_KEYS.has(name)) continue;
      if (key !== undefined && !key.pattern.test(name)) out.push({ path: at(path, name), message: `expected ${key.what} as the key` });
      item(entry, at(path, name), out);
    }
  };
}

function either(...checks: Check[]): Check {
  return (value, path, out) => {
    for (const check of checks) {
      const inner: GuardProblem[] = [];
      check(value, path, inner);
      if (inner.length === 0) return;
    }
    out.push({ path, message: `unexpected ${kind(value)}` });
  };
}

interface Shape {
  required?: Record<string, Check>;
  optional?: Record<string, Check>;
}

/** `strict`: unknown fields are refused (requests). Otherwise ignored (replies). */
function object(shape: Shape, strict: boolean): Check {
  const required = shape.required ?? {};
  const optional = shape.optional ?? {};
  return (value, path, out) => {
    if (!isObject(value)) {
      out.push({ path, message: `expected an object, got ${kind(value)}` });
      return;
    }
    forbiddenKeys(value, path, out);
    for (const [key, check] of Object.entries(required)) {
      if (!has(value, key)) out.push({ path: at(path, key), message: "required" });
      else check(value[key], at(path, key), out);
    }
    for (const [key, check] of Object.entries(optional)) {
      if (has(value, key)) check(value[key], at(path, key), out);
    }
    if (strict) {
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        if (!has(required, key) && !has(optional, key)) out.push({ path: at(path, key), message: "unknown field" });
      }
    }
  };
}

/**
 * A request that holds a secret: strict, but an unknown field is refused
 * without its name, which may be the value in the wrong place.
 */
function sealed(required: Record<string, Check>): Check {
  const known = object({ required }, false);
  return (value, path, out) => {
    known(value, path, out);
    if (isObject(value) && Object.keys(value).some((key) => !has(required, key) && !FORBIDDEN_KEYS.has(key))) out.push({ path, message: "unknown field" });
  };
}

const reply = (shape: Shape) => object(shape, false);
const request = (shape: Shape) => object(shape, true);

// ---------------------------------------------------------------------------
// Field kinds

const id = token(128);
const rev = token(128);
const cursor = token(512);
const kebab = pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, "a kebab-case code", 64);
/** A project id or an app name: a short DNS label. */
const projectId = pattern(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, "a project id", 63);
/** An environment name, unique within its project. */
const envName = pattern(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, "an environment name", 63);
const handle = pattern(/^[A-Za-z0-9_-]{16,128}$/, "a session handle of 16 to 128 base64url characters", 128);
/** A path in the console: one leading `/`, never `//` or a backslash. */
const returnTo = pattern(/^\/(?![/\\])[\x21-\x7e]*$/, "a relative path starting with one /", 2048);
const digest = pattern(/^sha256:[0-9a-f]{64}$/, "a sha256 digest", 71);
const commit = pattern(/^[0-9a-f]{7,64}$/, "a commit sha", 64);
const permissionId = pattern(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/, "an op or action id", 128);

/** An app or a secret, as `app.toml` allows their names. */
const appName = pattern(/^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/, "a name as in app.toml", 32);

/** More than any key or key file. */
const MAX_SECRET_BYTES = 32 * 1024;

/** A secret's value. A problem names the rule and never what was sent. */
const secretValue: Check = (value, path, out) => {
  const refuse = (message: string) => void out.push({ path, message });
  if (typeof value !== "string") return refuse(`expected a string, got ${kind(value)}`);
  // No UTF-8 is shorter than its UTF-16 units, so a huge text is not encoded.
  if (value.length > MAX_SECRET_BYTES || new TextEncoder().encode(value).length > MAX_SECRET_BYTES) return refuse("expected at most 32 KiB");
  if (value.trim() === "") return refuse("expected a string that is not blank");
  if (/\p{Cs}/u.test(value)) return refuse("expected well-formed text");
  if (/[^\P{Cc}\t\r\n]/u.test(value)) return refuse("expected no control character but tabs and line ends");
};

const health = oneOf(["ok", "warn", "bad", "off", "unknown"]);
const role = oneOf(ROLES);
const panelName = oneOf(["http_rate", "http_5xx_rate", "http_p95", "host_memory"]);

const link = reply({ required: { label: text(200), url: https } });
const actor = reply({ required: { id, name: text(200) } });

const version = reply({
  required: { digest },
  optional: { commit, title: text(500), ref: text(255) },
});

const site = reply({ required: { commit }, optional: { title: text(500), ref: text(255) } });

const environment = reply({
  required: {
    name: envName,
    kind: oneOf(["sandbox", "dev", "prod"]),
    health,
    status: reply({ required: { ready: bool }, optional: { reason: kebab } }),
  },
  optional: { version, site, deployedAt: timestamp, behindDev: uint(), url: https, expiresAt: timestamp },
});

const project = reply({
  required: {
    id: projectId,
    kind: oneOf(["app", "platform"]),
    name: text(200),
    health,
    environments: array(environment, 1000),
  },
  optional: { links: array(link, 50) },
});

const deployment = reply({
  required: {
    id,
    project: projectId,
    env: envName,
    at: timestamp,
    outcome: oneOf(["succeeded", "failed", "progressing", "rolled-back"]),
    version,
  },
  optional: { by: actor },
});

const notice = reply({
  required: { id, tone: oneOf(["info", "warn", "bad"]), title: text(200), startsAt: timestamp },
  optional: { detail: text(), endsAt: timestamp, link },
});

const panel = reply({
  required: {
    name: panelName,
    unit: oneOf(["per-second", "ratio", "seconds", "bytes"]),
    start: timestamp,
    stepSeconds: uint(1),
    values: array(either(finite, literal(null)), 20_000),
  },
});

const alert = reply({
  required: {
    id,
    rule: text(200),
    severity: oneOf(["info", "warn", "bad"]),
    state: oneOf(["pending", "firing", "resolved"]),
    title: text(200),
    since: timestamp,
    silenced: bool,
  },
  optional: { summary: text(), project: projectId, env: envName, resolvedAt: timestamp, panel: panelName },
});

const task = reply({
  required: {
    id,
    kind: oneOf(["secret-rotation-due", "secret-rotation-overdue", "secret-exception-recheck"]),
    title: text(200),
    steps: array(text(), 50),
    due: timestamp,
  },
  optional: { project: projectId, link },
});

const readRequest = { ifRev: rev };
const empty = request({});

// ---------------------------------------------------------------------------
// Per op

const REQUESTS: Record<OpId, Check> = {
  "identity.login.begin": request({ required: { returnTo } }),
  "identity.login.complete": request({ required: { loginId: token(), code: token(2048), state: token() } }),
  "identity.session.get": empty,
  "identity.logout": empty,
  "delivery.projects": request({ optional: readRequest }),
  "delivery.project": request({ required: { project: projectId }, optional: readRequest }),
  "delivery.deployments": request({
    optional: { ...readRequest, project: projectId, env: envName, since: timestamp, after: cursor, limit: uint(1, 100) },
  }),
  "delivery.notices": request({ optional: readRequest }),
  "insight.monitoring": request({
    required: { project: projectId, env: envName, range: oneOf(["1h", "24h", "7d"]) },
    optional: readRequest,
  }),
  "insight.alerts": request({ optional: { ...readRequest, project: projectId } }),
  "insight.tasks": request({ optional: readRequest }),
  "insight.health": request({ optional: { ...readRequest, projects: unique(projectId, 1000) } }),
  "secrets.set": sealed({ project: appName, env: envName, name: appName, version: uint(), value: secretValue }),
  "secrets.list": request({ required: { project: appName, env: envName }, optional: readRequest }),
  "identity.intent.create": intentCreate(),
  "identity.intent.status": request({ required: { id } }),
  "delivery.intent.create": intentCreate(),
  "delivery.intent.status": request({ required: { id } }),
  "insight.intent.create": intentCreate(),
  "insight.intent.status": request({ required: { id } }),
  "secrets.intent.create": intentCreate(),
  "secrets.intent.status": request({ required: { id } }),
};

function intentCreate(): Check {
  const params = record(either(text(), finite, bool), { pattern: /^[a-z][a-zA-Z0-9]{0,63}$/, what: "a camelCase name", max: 50 });
  return request({ required: { action: kebab, params } });
}

const intentCreated = reply({ required: { id, confirmUrl: https, expiresAt: timestamp } });
const intentStatus = reply({ required: { id, state: oneOf(["pending", "confirmed", "expired", "failed"]) } });

const VALUES: Record<OpId, Check> = {
  "identity.login.begin": reply({ required: { loginId: token(), authorizeUrl: https, expiresAt: timestamp } }),
  "identity.login.complete": reply({
    required: { handle, returnTo, expiresAt: timestamp, idleExpiresAt: timestamp },
  }),
  "identity.session.get": reply({
    required: {
      user: reply({ required: { id, name: text(200), loginName: text(320) } }),
      organisation: reply({ required: { id, name: text(200) } }),
      roles: unique(role),
      features: unique(kebab, 100),
      permissions: unique(permissionId, 500),
      authenticatedAt: timestamp,
      expiresAt: timestamp,
      idleExpiresAt: timestamp,
      pollMs: uint(1000, 3_600_000),
    },
  }),
  "identity.logout": reply({ optional: { endSessionUrl: https } }),
  "delivery.projects": reply({ required: { items: array(project) } }),
  "delivery.project": project,
  "delivery.deployments": reply({ required: { items: array(deployment, 100) }, optional: { nextCursor: cursor } }),
  "delivery.notices": reply({ required: { items: array(notice, 100) } }),
  "insight.monitoring": reply({ required: { panels: array(panel, 20), alerts: array(alert, 1000) } }),
  "insight.alerts": reply({ required: { items: array(alert) } }),
  "insight.tasks": reply({ required: { items: array(task, 1000) } }),
  "insight.health": reply({
    required: {
      items: array(reply({ required: { project: projectId, env: envName, health }, optional: { since: timestamp } })),
    },
  }),
  "secrets.set": reply({ required: { version: uint(1) } }),
  // The manifest allows 200 characters, and one can be two units of a string.
  "secrets.list": reply({
    required: {
      items: array(reply({ required: { name: appName, reason: text(400), version: uint() }, optional: { setAt: timestamp } }), 100),
    },
  }),
  "identity.intent.create": intentCreated,
  "identity.intent.status": intentStatus,
  "delivery.intent.create": intentCreated,
  "delivery.intent.status": intentStatus,
  "insight.intent.create": intentCreated,
  "insight.intent.status": intentStatus,
  "secrets.intent.create": intentCreated,
  "secrets.intent.status": intentStatus,
};

const errorBody = reply({
  required: { code: oneOf(ERROR_CODES), message: text() },
  optional: { fields: record(text()), requestId: token(128), retryAfterMs: uint() },
});

// ---------------------------------------------------------------------------
// Entry points

function run<T>(check: Check, value: unknown): GuardResult<T> {
  const problems: GuardProblem[] = [];
  check(value, "", problems);
  return problems.length === 0 ? { ok: true, value: value as T } : { ok: false, problems };
}

/** Checks a request body for an op, strictly. */
export function guardRequest<Id extends OpId>(id: Id, body: unknown): GuardResult<RequestOf<Id>> {
  if (!isOpId(id)) return { ok: false, problems: [{ path: "", message: `unknown op ${String(id)}` }] };
  return run(REQUESTS[id], body);
}

/**
 * Checks a reply for an op: exactly one of an error, `notModified` (read
 * ops only) or a value, with `rev` exactly on read ops.
 */
export function guardReply<Id extends OpId>(id: Id, body: unknown): GuardResult<ReplyOf<Id>> {
  if (!isOpId(id)) return { ok: false, problems: [{ path: "", message: `unknown op ${String(id)}` }] };
  const spec = opSpec(id);
  const check: Check = (value, path, out) => {
    if (!isObject(value)) {
      out.push({ path, message: `expected an object, got ${kind(value)}` });
      return;
    }
    forbiddenKeys(value, path, out);
    const shapes = ["error", "notModified", "value"].filter((key) => has(value, key));
    if (shapes.length !== 1) {
      out.push({ path, message: "expected exactly one of error, notModified or value" });
      return;
    }
    if (has(value, "error")) {
      if (has(value, "rev")) out.push({ path: "rev", message: "an error carries no rev" });
      errorBody(value.error, "error", out);
      return;
    }
    if (spec.ifRev) {
      if (!has(value, "rev")) out.push({ path: "rev", message: "required on a read op" });
      else rev(value.rev, "rev", out);
    } else if (has(value, "rev")) {
      out.push({ path: "rev", message: "only read ops carry a rev" });
    }
    if (has(value, "notModified")) {
      if (!spec.ifRev) out.push({ path: "notModified", message: "only read ops answer notModified" });
      literal(true)(value.notModified, "notModified", out);
      return;
    }
    VALUES[id](value.value, "value", out);
  };
  return run(check, body);
}

/** Checks the error envelope on its own, such as a capability's refusal. */
export function guardError(body: unknown): GuardResult<ErrorReply> {
  return run(reply({ required: { error: errorBody } }), body);
}

/** True when a reply is the error envelope; narrows the type. */
export function isErrorReply(body: unknown): body is ErrorReply {
  return isObject(body) && Object.hasOwn(body, "error");
}
