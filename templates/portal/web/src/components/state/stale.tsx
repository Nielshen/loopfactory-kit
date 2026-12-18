/**
 * Stale (plan 3.2): a small "Stand 14:02" once data is older than twice
 * its poll interval; no banner for one missed poll.
 *
 * How old the data is: a value the cache holds as `ready` is as current
 * as the last pulse that succeeded, since the pulse moves its `rev` when
 * it changes; one held as `stale` (its reload failed, or nothing reloads
 * it) is as old as its last answer. A pulse whose `sections` says the
 * data's source is not `ok` does not vouch for it either.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Snapshot } from '@/api/cache';
import type { Sections } from '@/api/gen';
import { usePulse } from '@/api/use-resource';
import { cn } from '@/lib/utils';
import { useRuntime } from '@/runtime';
import { de } from '@/text/de';

export type Section = keyof Sections;

/** "14:02": the time of day data is from. */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/** Codes that say a source is down, not that the request was wrong. */
const DOWN = new Set(['unavailable', 'timeout']);

/** Whether `snapshot`'s last reload failed because its source is down, while it keeps data. */
export function failedDown(snapshot: Snapshot<unknown>): boolean {
  return snapshot.data !== undefined && snapshot.state === 'stale' && snapshot.error !== null && DOWN.has(snapshot.error.code);
}

/** Whether the data's source is down: its reload failed so, or the pulse says so. `Degraded` shows it. */
export function useDown(snapshot: Snapshot<unknown>, section?: Section): boolean {
  const { poller } = useRuntime();
  const pulse = usePulse(poller);
  if (snapshot.data === undefined) return false;
  return failedDown(snapshot) || (section !== undefined && pulse?.sections[section] === 'unavailable');
}

/** When the data was last known current; `null` without data. */
export function useAsOf(snapshot: Snapshot<unknown>, section?: Section): number | null {
  const { poller } = useRuntime();
  const health = useSyncExternalStore(poller.watchHealth, poller.health);
  const pulse = usePulse(poller);
  if (snapshot.data === undefined || snapshot.at === null) return null;
  const vouched = snapshot.state === 'ready' && (section === undefined || pulse?.sections[section] === 'ok');
  return vouched && health.okAt !== null ? Math.max(snapshot.at, health.okAt) : snapshot.at;
}

/** When the data is from, once it is older than twice the poll interval; else `null`. */
export function useStaleSince(snapshot: Snapshot<unknown>, section?: Section): number | null {
  const { poller, clock } = useRuntime();
  const { intervalMs } = useSyncExternalStore(poller.watchHealth, poller.health);
  const asOf = useAsOf(snapshot, section);
  const limit = 2 * intervalMs;
  const old = asOf !== null && clock.now() - asOf > limit;
  // A render when the data turns old, if nothing else renders before.
  const [, tick] = useState(0);
  useEffect(() => {
    if (asOf === null || old) return undefined;
    return clock.after(asOf + limit - clock.now() + 1, () => tick((n) => n + 1));
  }, [asOf, old, limit, clock]);
  return old ? asOf : null;
}

/** "Stand 14:02" once the data is stale; nothing while it is current, or while `Degraded` says it. */
export function Stale({ snapshot, section, className }: { snapshot: Snapshot<unknown>; section?: Section; className?: string }) {
  const since = useStaleSince(snapshot, section);
  const down = useDown(snapshot, section);
  if (since === null || down) return null;
  return (
    <span data-state="stale" className={cn('text-xs text-muted-foreground', className)}>
      {de.states.asOf(clockTime(since))}
    </span>
  );
}
