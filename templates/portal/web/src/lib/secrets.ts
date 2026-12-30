/**
 * What the page "Secrets" knows without the server: which names, values
 * and versions the platform takes, and what an answer to `secrets.set`
 * says about the value that was sent. The rules are the protocol's;
 * `secrets.test.ts` holds them to its guard.
 */
import type { Result } from '@/api/client';
import type { ApiError } from '@/api/errors';
import type { SecretSet } from '@/api/gen';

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

/**
 * What an answer says about the value:
 * - `set`: it is set, as this version.
 * - `taken`: not set, another version than the named one is there.
 * - `absent`: not set, the platform takes no secrets from this portal.
 * - `refused`: not set, for the reason in `error`.
 * - `unknown`: it may be set or not.
 */
export type SecretAnswer =
  | { readonly kind: 'set'; readonly version: number }
  | { readonly kind: 'taken' }
  | { readonly kind: 'absent' }
  | { readonly kind: 'refused'; readonly error: ApiError }
  | { readonly kind: 'unknown'; readonly error: ApiError };

/** The statuses that say the value was not set. */
const REFUSED = new Set([400, 401, 403, 404, 413, 429]);

/** Reads an answer; everything that does not say "not set" is `unknown`: no answer, a time-out, a 5xx, an unreadable 200. */
export function readAnswer(result: Result<SecretSet>): SecretAnswer {
  if (result.ok) return { kind: 'set', version: result.value.version };
  const { status, error } = result;
  if (status === 409) return { kind: 'taken' };
  if (status === 501) return { kind: 'absent' };
  return { kind: REFUSED.has(status) ? 'refused' : 'unknown', error };
}
