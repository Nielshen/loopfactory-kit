/**
 * What the page "Secrets" knows without the server: which names, values
 * and versions the platform takes, and what an answer to `secrets.set`
 * says about the value that was sent. The rules are the protocol's;
 * `secrets.test.ts` holds them to its guard.
 */
import type { Result } from '@/api/client';
import type { ApiError } from '@/api/errors';
import type { SecretEntry, SecretSet } from '@/api/gen';
import type { SecretRecord } from './secret-log';

/** The place of one value: an app, one of its environments, a secret's name. */
export interface SecretPlace {
  readonly project: string;
  readonly env: string;
  readonly name: string;
}

/** One key per place; no part holds a space. */
export function placeKey(place: SecretPlace): string {
  return `${place.project} ${place.env} ${place.name}`;
}

const NAME = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;
/** More than any key or key file, in UTF-8. */
const MAX_VALUE_BYTES = 32 * 1024;
/** The server reads a version as `u32`. */
const MAX_VERSION = 0xffff_ffff;

export function nameProblem(name: string): 'missing' | 'wrong' | null {
  if (name === '') return 'missing';
  return NAME.test(name) ? null : 'wrong';
}

/** Why the platform would not take `value`; the reason names the rule and never the value. */
export function valueProblem(value: string): 'missing' | 'long' | 'signs' | null {
  if (value.length > MAX_VALUE_BYTES || new TextEncoder().encode(value).length > MAX_VALUE_BYTES) return 'long';
  if (value.trim() === '') return 'missing';
  return /\p{Cs}|[^\P{Cc}\t\r\n]/u.test(value) ? 'signs' : null;
}

/** The version somebody typed as the one to replace, or `null`. */
export function versionOf(typed: string): number | null {
  const text = typed.trim();
  if (!/^[1-9]\d*$/.test(text)) return null;
  const version = Number(text);
  return version <= MAX_VERSION ? version : null;
}

/** What is kept of an error: not its message, nor its fields, which are texts of the server. */
export type SecretError = Pick<ApiError, 'code' | 'requestId' | 'retryAfterMs'>;

/**
 * Why a value was not set, where the error's code would mislead:
 * - `unchecked`: the session could not be checked, so the value never left
 *   the portal's server.
 * - `closed`: no secrets are taken for this environment.
 */
export type SecretRefusal = 'unchecked' | 'closed';

/**
 * What an answer says about the value:
 * - `set`: it is set, as this version.
 * - `taken`: not set, another version than the named one is there.
 * - `absent`: not set, the platform takes no secrets from this portal.
 * - `refused`: not set, for the reason in `why`, else the one in `error`.
 * - `unknown`: it may be set or not.
 */
export type SecretAnswer =
  | { readonly kind: 'set'; readonly version: number }
  | { readonly kind: 'taken' }
  | { readonly kind: 'absent' }
  | { readonly kind: 'refused'; readonly error: SecretError; readonly why: SecretRefusal | null }
  | { readonly kind: 'unknown'; readonly error: SecretError };

/** The statuses that say the value was not set. */
const REFUSED = new Set([400, 401, 403, 404, 413, 424, 429]);
const WHY = new Map<number, SecretRefusal>([
  [404, 'closed'],
  [424, 'unchecked'],
]);

/** Reads an answer; everything that does not say "not set" is `unknown`: no answer, a time-out, a 5xx, an unreadable 200. */
export function readAnswer(result: Result<SecretSet>): SecretAnswer {
  if (result.ok) return { kind: 'set', version: result.value.version };
  const { status } = result;
  if (status === 409) return { kind: 'taken' };
  if (status === 501) return { kind: 'absent' };
  const { code, requestId, retryAfterMs } = result.error;
  const error: SecretError = { code, requestId, retryAfterMs };
  return REFUSED.has(status) ? { kind: 'refused', error, why: WHY.get(status) ?? null } : { kind: 'unknown', error };
}

/**
 * The version a request for the place `key` names: the one an attempt with
 * an open outcome named, so that at most one of the two sets the value;
 * else the one this tab was told or `seen`, the one the page showed, whichever
 * is newer: the list may be older than the last answer.
 */
export function nextVersion(record: SecretRecord, key: string, seen = 0): number {
  return record.unclear.get(key)?.version ?? Math.max(record.versions.get(key)?.version ?? 0, seen);
}

/** The entries as the page shows them: the ones without a value first, else in the server's order. */
export function unsetFirst(items: readonly SecretEntry[]): SecretEntry[] {
  const set = (entry: SecretEntry): number => (entry.setAt === undefined ? 0 : 1);
  return items.toSorted((a, b) => set(a) - set(b));
}

/** The record once a value for `place` is on its way, in place of version `named`. */
export function started(record: SecretRecord, place: SecretPlace, named: number): SecretRecord {
  const key = placeKey(place);
  const typed = named !== 0 && record.versions.get(key)?.version !== named;
  return { ...record, outcome: null, sending: { place, named, typed, unclear: record.unclear.has(key) } };
}

/** The record once the send on its way has its answer. */
export function answered(record: SecretRecord, answer: SecretAnswer): SecretRecord {
  const { sending } = record;
  if (sending === null) return record;
  const { place, named } = sending;
  const key = placeKey(place);
  const versions = new Map(record.versions);
  const unclear = new Map(record.unclear);
  if (answer.kind === 'set') versions.set(key, { place, version: answer.version });
  if (answer.kind === 'taken') versions.delete(key);
  if (answer.kind === 'set' || answer.kind === 'taken') unclear.delete(key);
  if (answer.kind === 'unknown') unclear.set(key, { place, version: named });
  return { sending: null, outcome: { ...sending, answer }, versions, unclear };
}
