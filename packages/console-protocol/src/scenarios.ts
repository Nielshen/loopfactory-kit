/**
 * The scenario catalogue: named, consistent worlds as golden JSON in
 * `v1/scenarios/<name>/`. Each scenario holds, per op, the exchanges a
 * capability answers with (`<cap>/<op>.json`). Rust, the web and the
 * platform's capability servers all read the same files.
 *
 * This module reads the files from disk (Bun or Node), resolves a
 * scenario's `base`, and answers a call the way a fake capability does.
 * It is not part of the browser entry point.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { STABLE_OPS } from "./ops.ts";
import type { OpId } from "./types.ts";

/** Every fixture time is relative to this instant; tests fix their clock to it. */
export const FIXTURE_NOW = "2026-03-02T09:00:00Z";

/** The catalogue, in the order of the plan. */
export const SCENARIOS = [
  "default",
  "demo",
  "empty",
  "busy",
  "lesen",
  "degraded-insight",
  "degraded-delivery",
  "identity-down",
  "slow",
  "malformed",
  "expired",
  "asleep",
] as const;

export type ScenarioName = (typeof SCENARIOS)[number];

/** `timeout`: no reply within the deadline. `no-responders`: nobody serves the subject. */
export type Fault = "timeout" | "no-responders";

export interface Exchange {
  /** Only for calls with this `Lf-Session`; any session without it. */
  session?: string;
  /**
   * Only for calls whose body has every field named here with an equal
   * value (`ifRev` is ignored, extra fields are allowed); any call
   * without it. When present, it is a complete, valid request.
   */
  request?: Record<string, unknown>;
  /** The reply body. */
  reply?: unknown;
  /** Bytes sent as they are, instead of `reply`: a reply that is not JSON. */
  raw?: string;
  /** The reply breaks the protocol on purpose; only in `malformed`. */
  malformed?: boolean;
  /**
   * For a malformed `reply`: the paths the guards must name, exactly,
   * such as `value.items[0].health`; `""` for the whole body.
   */
  expectProblems?: string[];
  /** Why the exchange exists, for people. */
  note?: string;
}

export interface OpFixture {
  /** Every call of the op fails this way; then `exchanges` is empty. */
  fault?: Fault;
  /** Wait before answering. */
  delayMs?: number;
  /** Tried in order; the first that matches answers. */
  exchanges: Exchange[];
}

export interface ScenarioMeta {
  description: string;
  /** Ops without a file here come from this scenario. */
  base?: ScenarioName;
  /** Wait this long before every answer. */
  delayMs?: number;
}

export interface ResolvedOp {
  fixture: OpFixture;
  /** The scenario whose file it is. */
  from: ScenarioName;
  /** The relative path of that file, such as `default/insight/alerts.json`. */
  file: string;
}

export interface Scenario {
  name: ScenarioName;
  meta: ScenarioMeta;
  /** Every stable op, resolved through `base`. */
  ops: Map<OpId, ResolvedOp>;
  /** The delay of the scenario itself, before any op's own. */
  delayMs: number;
}

const ROOT = fileURLToPath(new URL("../v1/scenarios/", import.meta.url));

/** The directory of the catalogue on disk. */
export function scenariosDir(): string {
  return ROOT;
}

/** The file of an op within a scenario: `<cap>/<op>.json`. */
export function opFile(id: OpId): string {
  const dot = id.indexOf(".");
  return `${id.slice(0, dot)}/${id.slice(dot + 1)}.json`;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

const META_KEYS = new Set(["description", "base", "delayMs"]);
const FIXTURE_KEYS = new Set(["fault", "delayMs", "exchanges"]);
const EXCHANGE_KEYS = new Set(["session", "request", "reply", "raw", "malformed", "expectProblems", "note"]);

function fail(file: string, message: string): never {
  throw new Error(`${file}: ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDelay(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 60_000;
}

/** Reads `scenario.json`; throws on a shape it does not know. */
export function readMeta(name: ScenarioName): ScenarioMeta {
  const file = `${name}/scenario.json`;
  const meta = readJson(`${ROOT}${file}`);
  if (!isObject(meta)) fail(file, "expected an object");
  for (const key of Object.keys(meta)) if (!META_KEYS.has(key)) fail(file, `unknown field ${key}`);
  if (typeof meta.description !== "string" || meta.description === "") fail(file, "description is required");
  if (meta.base !== undefined && !(SCENARIOS as readonly unknown[]).includes(meta.base)) fail(file, "unknown base");
  if (meta.delayMs !== undefined && !isDelay(meta.delayMs)) fail(file, "delayMs out of range");
  return meta as unknown as ScenarioMeta;
}

/** Checks the shape of an op file; throws with the file's name on a mistake. */
export function parseOpFixture(value: unknown, file: string): OpFixture {
  if (!isObject(value)) fail(file, "expected an object");
  for (const key of Object.keys(value)) if (!FIXTURE_KEYS.has(key)) fail(file, `unknown field ${key}`);
  if (value.fault !== undefined && value.fault !== "timeout" && value.fault !== "no-responders") fail(file, "unknown fault");
  if (value.delayMs !== undefined && !isDelay(value.delayMs)) fail(file, "delayMs out of range");
  if (!Array.isArray(value.exchanges)) fail(file, "exchanges is required");
  if (value.fault !== undefined && value.exchanges.length > 0) fail(file, "a fault has no exchanges");
  if (value.fault === undefined && value.exchanges.length === 0) fail(file, "no exchanges and no fault");
  value.exchanges.forEach((exchange: unknown, i: number) => {
    const where = `${file} exchanges[${i}]`;
    if (!isObject(exchange)) fail(where, "expected an object");
    for (const key of Object.keys(exchange)) if (!EXCHANGE_KEYS.has(key)) fail(where, `unknown field ${key}`);
    const hasReply = Object.hasOwn(exchange, "reply");
    const hasRaw = Object.hasOwn(exchange, "raw");
    if (hasReply === hasRaw) fail(where, "expected exactly one of reply or raw");
    if (hasRaw && (typeof exchange.raw !== "string" || exchange.malformed !== true)) fail(where, "raw is a string, and only in a malformed exchange");
    const expect = exchange.expectProblems;
    if (exchange.malformed === true && hasReply) {
      if (!Array.isArray(expect) || expect.length === 0 || !expect.every((p) => typeof p === "string")) fail(where, "a malformed reply names its expectProblems");
    } else if (expect !== undefined) {
      fail(where, "expectProblems is only for a malformed reply");
    }
    if (exchange.malformed !== undefined && exchange.malformed !== true) fail(where, "malformed is true or absent");
    if (exchange.session !== undefined && typeof exchange.session !== "string") fail(where, "session is a string");
    if (exchange.note !== undefined && typeof exchange.note !== "string") fail(where, "note is a string");
    if (exchange.request !== undefined) {
      if (!isObject(exchange.request)) fail(where, "request is an object");
      if (Object.hasOwn(exchange.request, "ifRev")) fail(where, "a fixture request carries no ifRev");
    }
  });
  return value as unknown as OpFixture;
}

/** Reads one op file of one scenario, if the scenario has it. */
export function readOpFixture(name: ScenarioName, id: OpId): OpFixture | undefined {
  const file = `${name}/${opFile(id)}`;
  if (!existsSync(`${ROOT}${file}`)) return undefined;
  return parseOpFixture(readJson(`${ROOT}${file}`), file);
}

/** Loads a scenario with every stable op resolved through `base`. */
export function loadScenario(name: ScenarioName): Scenario {
  const meta = readMeta(name);
  const ops = new Map<OpId, ResolvedOp>();
  for (const spec of STABLE_OPS) {
    const seen = new Set<ScenarioName>();
    let from: ScenarioName | undefined = name;
    while (from !== undefined) {
      if (seen.has(from)) throw new Error(`${name}: base cycle through ${from}`);
      seen.add(from);
      const fixture = readOpFixture(from, spec.id);
      if (fixture !== undefined) {
        ops.set(spec.id, { fixture, from, file: `${from}/${opFile(spec.id)}` });
        break;
      }
      from = readMeta(from).base;
    }
  }
  return { name, meta, ops, delayMs: meta.delayMs ?? 0 };
}

/** The files a scenario directory holds, relative to the catalogue. */
export function listFiles(name: ScenarioName): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(`${ROOT}${dir}`, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else out.push(path);
    }
  };
  walk(name);
  return out.sort();
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

export interface Call {
  /** The call's `Lf-Session`, if any. */
  session?: string;
  /** The call's body. */
  request: unknown;
}

/** The exchange that answers a call: the first whose session and request match. */
export function matchExchange(fixture: OpFixture, call: Call): Exchange | undefined {
  const body = isObject(call.request) ? call.request : {};
  return fixture.exchanges.find((exchange) => {
    if (exchange.session !== undefined && exchange.session !== call.session) return false;
    if (exchange.request === undefined) return true;
    return Object.entries(exchange.request).every(([key, value]) => key !== "ifRev" && Object.hasOwn(body, key) && deepEqual(value, body[key]));
  });
}

export type Answer =
  | { kind: "fault"; fault: Fault; delayMs: number }
  | { kind: "reply"; body: string; delayMs: number }
  | { kind: "none"; delayMs: number };

/**
 * What a fake capability sends for a call: a fault, the reply's bytes, or
 * nothing when no exchange matches (a fake answers `not-found` then).
 * When the call's `ifRev` equals the reply's `rev`, the reply becomes
 * `{rev, notModified: true}`, as a real capability's would.
 */
export function answer(scenario: Scenario, id: OpId, call: Call): Answer {
  const resolved = scenario.ops.get(id);
  if (resolved === undefined) return { kind: "none", delayMs: scenario.delayMs };
  const delayMs = scenario.delayMs + (resolved.fixture.delayMs ?? 0);
  if (resolved.fixture.fault !== undefined) return { kind: "fault", fault: resolved.fixture.fault, delayMs };
  const exchange = matchExchange(resolved.fixture, call);
  if (exchange === undefined) return { kind: "none", delayMs };
  if (exchange.raw !== undefined) return { kind: "reply", body: exchange.raw, delayMs };
  const reply = exchange.reply;
  const ifRev = isObject(call.request) ? call.request.ifRev : undefined;
  if (typeof ifRev === "string" && isObject(reply) && Object.hasOwn(reply, "value") && reply.rev === ifRev) {
    return { kind: "reply", body: JSON.stringify({ rev: ifRev, notModified: true }), delayMs };
  }
  return { kind: "reply", body: JSON.stringify(reply), delayMs };
}
