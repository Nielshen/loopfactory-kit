/**
 * The pulse poller: one `GET /api/v1/pulse` per tab (plan 4.4). A screen
 * never polls its own resource; the pulse invalidates it when its `rev`
 * moved, and the cache reloads it when a screen watches it.
 *
 * - Cadence: 4 s while the tab is visible and focused, 15 s visible but not
 *   focused, 60 s hidden; the session's poll hints replace these, and the
 *   pulse's `pollMs` is a floor under all three, so the component can slow
 *   every tab down without a deploy. Each wait is jittered by ±20 %.
 * - Errors: the interval doubles with every failure in a row, up to 60 s
 *   (or the interval itself, when it is longer), and resets on success. A
 *   `Retry-After` is waited out in full. A `401` is an error like any
 *   other: the poller goes on at its backoff.
 * - Idle: after 30 min hidden the poller stops; it resumes as soon as the
 *   tab is visible again.
 * - Health: `health()` counts the pulses in a row that got no answer or a
 *   gateway's `502`, `503` or `504` (the offline line shows after two),
 *   and keeps when the last one succeeded and the interval in effect, so a
 *   screen can tell data older than twice that interval (plan 3.2).
 *   While pulses fail so, `retryNow` (the browser's `online`) and the tab
 *   getting focus poll at once instead of waiting out the backoff, so the
 *   offline line goes as soon as the connection is back.
 * - One request at a time, sending the last `cursor` and `ETag`; a `304`
 *   changes nothing.
 * - The cache's `clear` (logout, `session-expired`) drops the last pulse,
 *   its cursor and `ETag`, and cancels the request in flight; an answer to
 *   a request from before the clear is dropped. The first pulse that
 *   succeeds after a clear (a sign-in again, in this tab or another)
 *   invalidates every resource, so that the screens the clear left
 *   `loading` load again.
 */
import type { Client, Clock, Result } from '@/api/client';
import { clientError } from '@/api/errors';
import type { Cache, Snapshot } from '@/api/cache';
import type { MessagePage, OffenCounts, OffenPage, PollHints, Pulse } from '@/api/gen';

export const DEFAULT_HINTS: PollHints = { focusedMs: 4_000, visibleMs: 15_000, hiddenMs: 60_000 };
export const MAX_BACKOFF_MS = 60_000;
export const IDLE_MS = 30 * 60_000;
export const JITTER = 0.2;

/** How the user has the tab. */
export type Mode = 'focused' | 'visible' | 'hidden';

export interface Presence {
  mode(): Mode;
  /** Calls `listener` when the mode may have changed; the function returned stops it. */
  onChange(listener: () => void): () => void;
}

/** How the pulse is doing, for the offline line and the stale marks. */
export interface PollHealth {
  /** Pulses in a row that got no answer or a `502`, `503` or `504`. */
  readonly failures: number;
  /** When the last pulse succeeded, a `304` too; `null` before the first. */
  readonly okAt: number | null;
  /** The interval between pulses in the tab's mode now, without jitter or backoff. */
  readonly intervalMs: number;
}

/** Statuses that say the console is not reachable, not that it answered no. */
const UNREACHABLE = new Set([0, 502, 503, 504]);

/** `polling`, `idle` (stopped by 30 min hidden, resumes when visible) or `stopped`. */
export type PollState = 'polling' | 'idle' | 'stopped';

export interface Poller {
  start(): void;
  /** Stops polling and cancels the request in flight; nothing is left waiting. */
  stop(): void;
  /** The session's poll hints. */
  setHints(hints: PollHints): void;
  /** The last pulse; `undefined` before the first and after a clear. */
  current(): Pulse | undefined;
  state(): PollState;
  /** Called after every pulse that changed and after a clear. */
  subscribe(listener: () => void): () => void;
  /** The same object until it changes. */
  health(): PollHealth;
  /** Polls at once while pulses fail for want of a connection; a `Retry-After` still holds. */
  retryNow(): void;
  /** Called when `health()` changed. */
  watchHealth(listener: () => void): () => void;
  /** Stops, and lets go of the cache and the listeners. */
  dispose(): void;
}

export interface PollerDeps {
  client: Pick<Client, 'request'>;
  cache: Pick<Cache, 'invalidate' | 'onClear'>;
  clock: Clock;
  random: () => number;
  presence: Presence;
}

/** The tab's presence, from the document's visibility and the window's focus. */
export function documentPresence(doc: Document = document, win: Window = window): Presence {
  return {
    mode: () => (doc.visibilityState === 'hidden' ? 'hidden' : doc.hasFocus() ? 'focused' : 'visible'),
    onChange(listener) {
      doc.addEventListener('visibilitychange', listener);
      win.addEventListener('focus', listener);
      win.addEventListener('blur', listener);
      return () => {
        doc.removeEventListener('visibilitychange', listener);
        win.removeEventListener('focus', listener);
        win.removeEventListener('blur', listener);
      };
    },
  };
}

/** The resources a pulse field stands for, invalidated when it changes. */
function invalidate(cache: Pick<Cache, 'invalidate'>, before: Pulse, after: Pulse): void {
  if (before.offen.rev !== after.offen.rev) cache.invalidate('/api/v1/offen');
  if (before.revs.glance !== after.revs.glance) cache.invalidate('/api/v1/glance');
  if (before.revs.projects !== after.revs.projects) cache.invalidate('/api/v1/projects', true);
  if (JSON.stringify(before.channels) !== JSON.stringify(after.channels)) cache.invalidate('/api/v1/chat/channels');
}

export function createPoller(deps: PollerDeps): Poller {
  const { client, cache, clock, random, presence } = deps;
  const listeners = new Set<() => void>();
  const healthListeners = new Set<() => void>();
  let hints = DEFAULT_HINTS;
  let last: { pulse: Pulse; etag: string | null } | undefined;
  let state: PollState = 'stopped';
  /** When the last request ended. */
  let lastAt: number | null = null;
  let errors = 0;
  /** From `Retry-After`: no request before this time. */
  let notBefore = 0;
  let hiddenSince: number | null = null;
  let cancelTimer: (() => void) | null = null;
  let controller: AbortController | null = null;
  let unlisten: (() => void) | null = null;
  /** Bumped by every clear: an answer to a request of an older one is dropped. */
  let epoch = 0;
  /** A clear happened, and no pulse has succeeded since. */
  let cleared = false;
  let unreachable = 0;
  let okAt: number | null = null;

  function baseInterval(): number {
    const mode = presence.mode();
    const base = mode === 'focused' ? hints.focusedMs : mode === 'visible' ? hints.visibleMs : hints.hiddenMs;
    return Math.max(base, last?.pulse.pollMs ?? 0);
  }

  let health: PollHealth = { failures: 0, okAt: null, intervalMs: baseInterval() };

  /** Makes a new `health` when a field moved, and tells who watches it. */
  function refreshHealth(): void {
    const intervalMs = baseInterval();
    if (health.failures === unreachable && health.okAt === okAt && health.intervalMs === intervalMs) return;
    health = { failures: unreachable, okAt, intervalMs };
    for (const listener of healthListeners) listener();
  }

  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const unclear = cache.onClear(() => {
    epoch += 1;
    cleared = true;
    last = undefined;
    if (controller !== null) {
      // The request cancelled counts as ended now, so the next one keeps the cadence.
      controller.abort();
      controller = null;
      lastAt = clock.now();
    }
    notify();
    refreshHealth();
    schedule();
  });

  function interval(): number {
    const floor = baseInterval();
    return errors === 0 ? floor : Math.min(floor * 2 ** errors, Math.max(MAX_BACKOFF_MS, floor));
  }

  function schedule(): void {
    cancelTimer?.();
    cancelTimer = null;
    if (state !== 'polling' || controller !== null) return;
    const now = clock.now();
    const wait = interval() * (1 - JITTER + 2 * JITTER * random());
    const due = Math.max(lastAt === null ? now : lastAt + wait, notBefore);
    cancelTimer = clock.after(Math.max(0, due - now), tick);
  }

  function tick(): void {
    cancelTimer = null;
    if (hiddenSince !== null && clock.now() - hiddenSince >= IDLE_MS) {
      state = 'idle';
      return;
    }
    void poll();
  }

  async function poll(): Promise<void> {
    const mine = new AbortController();
    controller = mine;
    const at = epoch;
    const before = last;
    const result = await client
      .request('pulse', {
        signal: mine.signal,
        query: before === undefined ? {} : { cursor: before.pulse.cursor },
        cached: before === undefined || before.etag === null ? undefined : { value: before.pulse, etag: before.etag },
      })
      .catch((): Result<Pulse> => ({ ok: false, status: 0, error: clientError('network', 'the request threw') }));
    if (controller !== mine || at !== epoch) return;
    controller = null;
    lastAt = clock.now();
    if (result.ok) {
      errors = 0;
      unreachable = 0;
      okAt = lastAt;
      notBefore = 0;
      last = { pulse: result.value, etag: result.etag };
      if (cleared) {
        cleared = false;
        cache.invalidate('/api/v1', true);
      }
      if (result.value !== before?.pulse) {
        if (before !== undefined) invalidate(cache, before.pulse, result.value);
        notify();
      }
    } else {
      errors += 1;
      // An answer that says no (a `401`, say) is a connection all the same.
      unreachable = UNREACHABLE.has(result.status) ? unreachable + 1 : 0;
      notBefore = lastAt + (result.error.retryAfterMs ?? 0);
    }
    refreshHealth();
    schedule();
  }

  function stop(): void {
    state = 'stopped';
    cancelTimer?.();
    cancelTimer = null;
    controller?.abort();
    controller = null;
    unlisten?.();
    unlisten = null;
  }

  function retryNow(): void {
    if (state !== 'polling' || controller !== null || unreachable === 0) return;
    errors = 0;
    lastAt = null;
    schedule();
  }

  function changed(): void {
    const hidden = presence.mode() === 'hidden';
    hiddenSince = hidden ? (hiddenSince ?? clock.now()) : null;
    if (state === 'idle' && !hidden) state = 'polling';
    refreshHealth();
    if (presence.mode() === 'focused' && unreachable > 0) retryNow();
    else schedule();
  }

  return {
    start() {
      if (state !== 'stopped') return;
      state = 'polling';
      unlisten = presence.onChange(changed);
      changed();
    },
    stop,
    setHints(next) {
      hints = next;
      refreshHealth();
      schedule();
    },
    current: () => last?.pulse,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    health: () => health,
    retryNow,
    watchHealth(listener) {
      healthListeners.add(listener);
      return () => {
        healthListeners.delete(listener);
      };
    },
    dispose() {
      stop();
      unclear();
      listeners.clear();
      healthListeners.clear();
    },
  };
}

/** Compares two sequences, which are decimal strings without leading zeros. */
export function compareSeq(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * The read mark after showing a page read with `after` (or the newest
 * page): the last sequence the component sent, not the last message shown,
 * since this build drops a message of a later build from the page, and a
 * mark before it would leave the channel unread for good. The protocol
 * settles where it is: such a page always carries `nextCursor`, the
 * sequence of the newest message the component included (`MessagePage` in
 * `crates/api/src/chat.rs`). The last message shown is the fallback for a
 * component that breaks that rule.
 */
export function readMark(page: MessagePage): string | undefined {
  const shown = page.items.at(-1)?.seq;
  const sent = page.nextCursor;
  if (sent === undefined || shown === undefined) return sent ?? shown;
  return compareSeq(sent, shown) >= 0 ? sent : shown;
}

/**
 * The Offen badge. `pulse.offen` counts every open item, an item of a later
 * build too, which this build drops from the Offen list. So while the list
 * is complete (no `nextCursor`) and current (`ready`), the badge counts the
 * list as decoded; otherwise it shows the pulse's counts, the best known.
 * The list reloads when `offen.rev` moves, so the two agree again after one
 * request.
 */
export function offenBadge(counts: OffenCounts, list: Snapshot<OffenPage>): { mine: number; others: number } {
  const page = list.data;
  if (list.state !== 'ready' || page === undefined || page.nextCursor !== undefined) {
    return { mine: counts.mine, others: counts.others };
  }
  const mine = page.items.filter((item) => item.mine).length;
  return { mine, others: page.items.length - mine };
}
