/**
 * Faults the fake capabilities inject per session: `?fault=<target>:<kind>`
 * on the fake login page, where `<target>` is a capability (`insight`) or
 * one op (`insight.monitoring`), and `<kind>` one of:
 *
 * | Kind | The call |
 * |---|---|
 * | `timeout` | gets no reply: the caller's deadline passes |
 * | `none` | gets the server's "no responders" status, as when no capability runs |
 * | `malformed` | gets the `malformed` scenario's first broken reply for the op |
 * | `slow` | is answered as usual, after 2 s |
 *
 * Several faults are separated by commas, or the parameter is repeated;
 * an op's own fault wins over its capability's. They apply to the calls of
 * the session signed in with them; `identity` means `session.get` and
 * `logout`, and the sign-in ops themselves take none. They exist only in the
 * fake: nothing in the component or the web reads `fault`.
 */
import { CAPABILITIES } from '../subjects.ts';
import { isOpId } from '../ops.ts';
import type { CapabilityName, OpId } from '../types.ts';

export const FAULT_KINDS = ['timeout', 'none', 'malformed', 'slow'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

/** How long `slow` waits: the `slow` scenario's delay. */
export const SLOW_MS = 2000;

/** The faults of one session, by capability or op id. */
export type Faults = ReadonlyMap<CapabilityName | OpId, FaultKind>;

export const NO_FAULTS: Faults = new Map();

/** Called before there is a session: a scenario's own fault applies to them, an injected one cannot. */
const SIGN_IN_OPS: ReadonlySet<string> = new Set(['identity.login.begin', 'identity.login.complete']);

const isKind = (value: string): value is FaultKind => (FAULT_KINDS as readonly string[]).includes(value);
const isCapability = (value: string): value is CapabilityName => (CAPABILITIES as readonly string[]).includes(value);

/**
 * Parses the values of `fault` parameters. Throws on anything it does not
 * know, so a typo is an error on the login page, not a silent no-op.
 */
export function parseFaults(values: readonly string[]): Faults {
  const faults = new Map<CapabilityName | OpId, FaultKind>();
  for (const value of values) {
    for (const item of value.split(',')) {
      const entry = item.trim();
      if (entry === '') continue;
      const colon = entry.lastIndexOf(':');
      const target = entry.slice(0, colon);
      const kind = entry.slice(colon + 1);
      if (colon <= 0 || !isKind(kind)) throw new Error(`fault ${JSON.stringify(entry)}: expected <capability or op>:<${FAULT_KINDS.join('|')}>`);
      if (!isCapability(target) && !isOpId(target)) throw new Error(`fault ${JSON.stringify(entry)}: unknown capability or op ${JSON.stringify(target)}`);
      // A fault belongs to a session, which a sign-in does not have yet.
      if (SIGN_IN_OPS.has(target)) throw new Error(`fault ${JSON.stringify(entry)}: the sign-in takes no fault; pick a scenario such as identity-down`);
      faults.set(target, kind);
    }
  }
  return faults;
}

/** The fault for a call of `id`: its op's own, else its capability's. */
export function faultFor(faults: Faults, id: OpId): FaultKind | undefined {
  return faults.get(id) ?? faults.get(id.slice(0, id.indexOf('.')) as CapabilityName);
}

/** The faults as the login page writes them back: `insight:timeout,delivery.projects:none`. */
export function formatFaults(faults: Faults): string {
  return [...faults].map(([target, kind]) => `${target}:${kind}`).join(',');
}
