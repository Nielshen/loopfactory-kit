/**
 * NATS subjects and headers of the console's capability protocol, v1.
 *
 * An app publishes to its local subject `lf.cap.<cap>.v1.<op>`. Its
 * account imports the capability under that local name, pinned to the app,
 * so the server rewrites the subject to the exporter's
 * `lf.cap.<cap>.v1.<ns>.<app>.<op>` before a capability sees it. The app
 * cannot drop or replace `<ns>.<app>`; whatever it appends lands after
 * the pin, wildcards included, as literal tokens. So a capability parses
 * the subject strictly and accepts only a known op.
 */
import type { CapabilityName, OpId } from "./types.ts";
import { OP_IDS } from "./ops.ts";

export const SUBJECT_PREFIX = "lf.cap";
export const PROTOCOL_MAJOR = "v1";
export const CAPABILITIES: readonly CapabilityName[] = ["identity", "delivery", "insight", "secrets"];

/** NATS headers the component sets on every call. */
export const HEADERS = {
  /** The opaque session handle from the cookie; never in a subject or a log. */
  session: "Lf-Session",
  /** The request's id, for logs, traces and the error envelope. */
  requestId: "Lf-Request-Id",
  /** `1` when a person caused the call; only such calls extend the idle time. */
  userInitiated: "Lf-User-Initiated",
} as const;

/** A namespace: an RFC 1123 label, such as `acme-dev`. */
const NAMESPACE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** An app name, as `app.toml` allows it. */
const APP = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;

const OPS_BY_CAP = new Map<CapabilityName, Set<string>>(
  CAPABILITIES.map((cap) => [cap, new Set(OP_IDS.filter((id) => id.startsWith(`${cap}.`)).map((id) => id.slice(cap.length + 1)))]),
);

function isCapability(token: string): token is CapabilityName {
  return (CAPABILITIES as readonly string[]).includes(token);
}

function split(id: OpId): { cap: CapabilityName; op: string } {
  const dot = id.indexOf(".");
  return { cap: id.slice(0, dot) as CapabilityName, op: id.slice(dot + 1) };
}

/** The subject an app publishes to: `lf.cap.<cap>.v1.<op>`. */
export function localSubject(id: OpId): string {
  const { cap, op } = split(id);
  return `${SUBJECT_PREFIX}.${cap}.${PROTOCOL_MAJOR}.${op}`;
}

/** The subject a capability sees for an app: `lf.cap.<cap>.v1.<ns>.<app>.<op>`. */
export function exportSubject(id: OpId, ns: string, app: string): string {
  if (!NAMESPACE.test(ns)) throw new Error(`invalid namespace ${JSON.stringify(ns)}`);
  if (!APP.test(app)) throw new Error(`invalid app name ${JSON.stringify(app)}`);
  const { cap, op } = split(id);
  return `${SUBJECT_PREFIX}.${cap}.${PROTOCOL_MAJOR}.${ns}.${app}.${op}`;
}

/** What one app imports of a capability: `lf.cap.<cap>.v1.<ns>.<app>.>`. */
export function importSubject(cap: CapabilityName, ns: string, app: string): string {
  if (!NAMESPACE.test(ns)) throw new Error(`invalid namespace ${JSON.stringify(ns)}`);
  if (!APP.test(app)) throw new Error(`invalid app name ${JSON.stringify(app)}`);
  return `${SUBJECT_PREFIX}.${cap}.${PROTOCOL_MAJOR}.${ns}.${app}.>`;
}

/**
 * What a capability exports for every app, and what its responders
 * subscribe to in one queue group: `lf.cap.<cap>.v1.*.*.>`.
 */
export function exportWildcard(cap: CapabilityName): string {
  return `${SUBJECT_PREFIX}.${cap}.${PROTOCOL_MAJOR}.*.*.>`;
}

export interface ExportCall {
  id: OpId;
  cap: CapabilityName;
  ns: string;
  app: string;
  op: string;
}

/**
 * Parses the subject a capability received. Returns `undefined` for
 * anything that is not exactly `lf.cap.<cap>.v1.<ns>.<app>.<op>` with a
 * known op of that capability: no extra or empty token, no `*` or `>`
 * token, no other major. Reserved ops parse; refusing them is the
 * permission table's job.
 */
export function parseExportSubject(subject: string): ExportCall | undefined {
  const tokens = subject.split(".");
  if (tokens.length < 7) return undefined;
  const [lf, capWord, cap, major, ns, app, ...rest] = tokens;
  if (lf !== "lf" || capWord !== "cap" || major !== PROTOCOL_MAJOR) return undefined;
  if (cap === undefined || !isCapability(cap)) return undefined;
  if (ns === undefined || !NAMESPACE.test(ns) || app === undefined || !APP.test(app)) return undefined;
  const op = rest.join(".");
  if (!OPS_BY_CAP.get(cap)?.has(op)) return undefined;
  return { id: `${cap}.${op}` as OpId, cap, ns, app, op };
}

/**
 * Parses a local subject `lf.cap.<cap>.v1.<op>`, as a responder sees it
 * without the import's rewrite (local development). Same strictness.
 */
export function parseLocalSubject(subject: string): { id: OpId; cap: CapabilityName; op: string } | undefined {
  const tokens = subject.split(".");
  if (tokens.length < 5) return undefined;
  const [lf, capWord, cap, major, ...rest] = tokens;
  if (lf !== "lf" || capWord !== "cap" || major !== PROTOCOL_MAJOR) return undefined;
  if (cap === undefined || !isCapability(cap)) return undefined;
  const op = rest.join(".");
  if (!OPS_BY_CAP.get(cap)?.has(op)) return undefined;
  return { id: `${cap}.${op}` as OpId, cap, op };
}
