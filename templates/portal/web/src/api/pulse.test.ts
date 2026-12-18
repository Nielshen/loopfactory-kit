import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { createClient, type Clock } from '@/api/client';
import { connect, createCache, keyOf, type Cache, type Snapshot } from '@/api/cache';
import type { MessagePage, OffenPage, Pulse } from '@/api/gen';
import { decode } from '@/api/guards';
import {
  IDLE_MS,
  compareSeq,
  createPoller,
  documentPresence,
  offenBadge,
  readMark,
  type Mode,
  type Poller,
} from '@/api/pulse';
import { ROUTES } from '@/api/routes';
import { usePulse } from '@/api/use-resource';
import { fakeFetch, json, type Call, type Step } from '../../test/fake-http';

const FIXTURES = join(import.meta.dir, '../../../fixtures/api/v1/default');
const raw = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
function pulseFixture(): Pulse {
  const decoded = decode(ROUTES.pulse.answer, raw('pulse'));
  if (!decoded.ok) throw new Error(decoded.reason);
  return decoded.value;
}
/** The default pulse with `change` applied. */
function pulse(change: (p: Pulse) => void = () => {}): Pulse {
  const p = pulseFixture();
  change(p);
  return p;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A clock that moves only when told, running its timers in order. */
function fakeTime() {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
  };
  return {
    clock,
    now: () => now,
    pending: () => timers.size,
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      for (;;) {
        await flush();
        const next = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        timers.delete(next);
        now = next.at;
        next.run();
      }
      now = end;
      await flush();
    },
  };
}

function fakePresence(start: Mode = 'focused') {
  let mode = start;
  const listeners = new Set<() => void>();
  return {
    presence: {
      mode: () => mode,
      onChange(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    listeners,
    set(next: Mode) {
      mode = next;
      for (const listener of listeners) listener();
    },
  };
}

function fakeCache() {
  const invalidated: string[] = [];
  const cleared = new Set<() => void>();
  const cache: Pick<Cache, 'invalidate' | 'onClear'> = {
    invalidate: (path, deep = false) => invalidated.push(deep ? `${path}/**` : path),
    onClear(listener) {
      cleared.add(listener);
      return () => {
        cleared.delete(listener);
      };
    },
  };
  return { cache, invalidated, clear: () => cleared.forEach((listener) => listener()) };
}

let running: Poller[] = [];
afterEach(() => {
  for (const poller of running) poller.dispose();
  running = [];
});

/** A poller on a real client over a fake fetch; `answers` serve the requests in order, then the last again. */
function setup(answers: Step[], options: { mode?: Mode; random?: number } = {}) {
  const time = fakeTime();
  const at: number[] = [];
  const calls: Call[] = [];
  const steps = answers.map((step): Step => (call) => {
    at.push(time.now());
    calls.push(call);
    return typeof step === 'function' ? step(call) : step;
  });
  const http = fakeFetch(...steps);
  const random = (): number => options.random ?? 0.5;
  const client = createClient({ fetch: http.fetch, clock: time.clock, random });
  const presence = fakePresence(options.mode);
  const cache = fakeCache();
  const poller = createPoller({ client, cache: cache.cache, clock: time.clock, random, presence: presence.presence });
  running.push(poller);
  return { time, at, calls, presence, cache, poller };
}

const OK = json(200, raw('pulse'), { etag: '"p1"' });
/** The gaps between requests. */
const gaps = (at: number[]): number[] => at.slice(1).map((t, i) => t - (at[i] ?? 0));

describe('cadence', () => {
  test('4 s focused, 15 s visible, 60 s hidden; nothing before start', async () => {
    for (const [mode, gap] of [['focused', 4_000], ['visible', 15_000], ['hidden', 60_000]] as const) {
      const { time, at, poller } = setup([OK], { mode });
      await time.advance(100_000);
      expect(at).toEqual([]);
      poller.start();
      await time.advance(gap * 3);
      expect(gaps(at)).toEqual([gap, gap, gap]);
      expect(poller.state()).toBe('polling');
    }
  });

  test('jitter is ±20 %', async () => {
    for (const [random, gap] of [[0, 3_200], [0.999_999, 4_799.9992]] as const) {
      const { time, at, poller } = setup([OK], { random });
      poller.start();
      await time.advance(10_000);
      expect(gaps(at)[0]).toBeCloseTo(gap, 2);
    }
  });

  test('a change of mode re-times the wait from the last request', async () => {
    const { time, at, poller, presence } = setup([OK]);
    poller.start();
    await time.advance(1_000);
    presence.set('hidden');
    await time.advance(30_000);
    expect(at).toEqual([0]);
    presence.set('visible');
    await time.advance(0);
    expect(at).toEqual([0, 31_000]);
    await time.advance(15_000);
    expect(at).toEqual([0, 31_000, 46_000]);
    presence.set('focused');
    await time.advance(4_000);
    expect(at).toEqual([0, 31_000, 46_000, 50_000]);
  });

  test('stops after 30 min hidden, with nothing left waiting, and resumes when visible', async () => {
    const { time, at, poller, presence } = setup([OK]);
    poller.start();
    await time.advance(10);
    presence.set('hidden');
    await time.advance(IDLE_MS + 60_000);
    expect(poller.state()).toBe('idle');
    expect(time.pending()).toBe(0);
    const before = at.length;
    expect(at[before - 1]).toBeLessThan(IDLE_MS + 10);
    await time.advance(3_600_000);
    expect(at.length).toBe(before);
    presence.set('focused');
    await time.advance(0);
    expect(poller.state()).toBe('polling');
    expect(at.length).toBe(before + 1);
  });

  test('time hidden counts from when the tab was hidden, and showing it resets the count', async () => {
    const { time, poller, presence } = setup([OK]);
    poller.start();
    presence.set('hidden');
    await time.advance(IDLE_MS - 60_000);
    presence.set('visible');
    presence.set('hidden');
    await time.advance(IDLE_MS - 60_000);
    expect(poller.state()).toBe('polling');
  });

  test('another event while hidden does not restart the 30 min', async () => {
    const { time, poller, presence } = setup([OK]);
    poller.start();
    presence.set('hidden');
    await time.advance(IDLE_MS - 60_000);
    presence.set('hidden');
    await time.advance(120_000);
    expect(poller.state()).toBe('idle');
  });
});

describe('the server and errors', () => {
  test('pollMs is a floor under every mode', async () => {
    const slow = json(200, pulse((p) => (p.pollMs = 20_000)));
    const { time, at, poller, presence } = setup([slow]);
    poller.start();
    await time.advance(40_000);
    expect(gaps(at)).toEqual([20_000, 20_000]);
    presence.set('hidden');
    await time.advance(120_000);
    expect(gaps(at).slice(2)).toEqual([60_000, 60_000]);
  });

  test('the session hints replace the defaults', async () => {
    const { time, at, poller } = setup([OK]);
    poller.setHints({ focusedMs: 10_000, visibleMs: 30_000, hiddenMs: 120_000 });
    poller.start();
    await time.advance(20_000);
    expect(gaps(at)).toEqual([10_000, 10_000]);
  });

  test('errors double the wait up to 60 s, and a success resets it', async () => {
    const down = json(500, {});
    const { time, at, poller } = setup([OK, down, down, down, down, down, down, OK, OK]);
    poller.start();
    await time.advance(4_000 + 8_000 + 16_000 + 32_000 + 60_000 + 60_000 + 60_000 + 4_000);
    expect(gaps(at)).toEqual([4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 4_000]);
  });

  test('a Retry-After longer than the backoff is waited out in full', async () => {
    const limited = json(429, {}, { 'retry-after': '90' });
    const { time, at, poller } = setup([OK, limited, OK]);
    poller.start();
    await time.advance(4_000 + 90_000 + 4_000);
    expect(gaps(at)).toEqual([4_000, 90_000, 4_000]);
  });

  test('sends the last cursor and ETag; a 304 changes nothing', async () => {
    const { time, calls, poller } = setup([OK, new Response(null, { status: 304, headers: { etag: '"p1"' } })]);
    let heard = 0;
    poller.subscribe(() => (heard += 1));
    poller.start();
    await time.advance(0);
    const first = poller.current();
    await time.advance(4_000);
    expect(calls[0]?.url).toBe('/api/v1/pulse');
    expect(calls[1]?.url).toBe(`/api/v1/pulse?cursor=${pulseFixture().cursor}`);
    expect(calls[1]?.headers.get('if-none-match')).toBe('"p1"');
    expect(poller.current()).toBe(first);
    expect(heard).toBe(1);
  });
});

describe('health', () => {
  test('counts pulses in a row without an answer or with a gateway 50x; an answer that says no resets it', async () => {
    // A pulse without an answer is three attempts: the client retries it twice.
    const lost: Step[] = ['network', 'network', 'network'];
    const gateway = json(503, {});
    const { time, poller } = setup([OK, ...lost, ...lost, json(401, {}), gateway, gateway, gateway, json(500, {}), OK]);
    const seen: number[] = [];
    poller.watchHealth(() => seen.push(poller.health().failures));
    poller.start();
    await time.advance(0);
    const okAt = poller.health().okAt;
    expect(okAt).toBe(0);
    await time.advance(200_000);
    // The first pulse, two lost, the 401, the gateway, the 500, the pulse that got through.
    expect(seen.slice(0, 7)).toEqual([0, 1, 2, 0, 1, 0, 0]);
    expect(poller.health().okAt).toBeGreaterThan(0);
  });

  test('retryNow polls at once while pulses get no answer, and does nothing otherwise', async () => {
    const lost: Step[] = ['network', 'network', 'network'];
    const { time, at, poller } = setup([OK, ...lost, ...lost, ...lost, OK]);
    poller.start();
    await time.advance(0);
    poller.retryNow();
    await time.advance(0);
    expect(at).toHaveLength(1);
    // Three pulses lost, with their retries: 4 s, 8 s and 16 s apart.
    await time.advance(40_000);
    expect(poller.health().failures).toBe(3);
    const before = at.length;
    poller.retryNow();
    await time.advance(1_000);
    expect(at.length).toBe(before + 1);
    expect(poller.health().failures).toBe(0);
  });

  test('the same object until a field moves; the interval follows the mode and pollMs', async () => {
    const { time, poller, presence } = setup([OK, OK, json(200, pulse((p) => (p.pollMs = 20_000)))]);
    poller.start();
    await time.advance(0);
    const first = poller.health();
    expect(first.intervalMs).toBe(4_000);
    expect(poller.health()).toBe(first);
    presence.set('visible');
    expect(poller.health().intervalMs).toBe(15_000);
    presence.set('focused');
    await time.advance(8_000);
    expect(poller.health().intervalMs).toBe(20_000);
  });
});

describe('revisions', () => {
  test('a changed rev invalidates its resources; an unchanged one nothing', async () => {
    const next = pulse((p) => {
      p.cursor = 'c2';
      p.offen.rev = '42';
      p.revs.projects = 'p2';
    });
    const chat = pulse((p) => {
      p.cursor = 'c3';
      p.offen.rev = '42';
      p.revs.projects = 'p2';
      p.revs.glance = 'g2';
      const [first] = p.channels;
      if (first !== undefined) first.lastSeq = '813';
    });
    const { time, poller, cache } = setup([OK, OK, json(200, next), json(200, chat)]);
    poller.start();
    await time.advance(4_000);
    expect(cache.invalidated).toEqual([]);
    await time.advance(4_000);
    expect(cache.invalidated).toEqual(['/api/v1/offen', '/api/v1/projects/**']);
    await time.advance(4_000);
    expect(cache.invalidated.slice(2)).toEqual(['/api/v1/glance', '/api/v1/chat/channels']);
  });

  test('a rev that disappears (its source is down) invalidates too', async () => {
    const down = pulse((p) => {
      delete p.revs.glance;
    });
    const { time, poller, cache } = setup([OK, json(200, down)]);
    poller.start();
    await time.advance(4_000);
    expect(cache.invalidated).toEqual(['/api/v1/glance']);
  });

  test('a clear of the cache drops the last pulse and its cursor', async () => {
    const { time, calls, poller, cache } = setup([OK]);
    poller.start();
    await time.advance(0);
    expect(poller.current()).toBeDefined();
    cache.clear();
    expect(poller.current()).toBeUndefined();
    await time.advance(4_000);
    expect(calls[1]?.url).toBe('/api/v1/pulse');
    expect(calls[1]?.headers.has('if-none-match')).toBe(false);
  });
});

describe('after a clear', () => {
  test('an answer to a request from before the clear is dropped, with its cursor and ETag', async () => {
    const time = fakeTime();
    const held: ((response: Response) => void)[] = [];
    const calls: Call[] = [];
    // A fetch that ignores the abort, so that only the poller's own guard can drop the old answer.
    const fetch = (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, init, headers: new Headers(init.headers) });
      return new Promise((resolve) => held.push(resolve));
    };
    const client = createClient({ fetch, clock: time.clock, random: () => 0.5 });
    const cache = fakeCache();
    const poller = createPoller({ client, cache: cache.cache, clock: time.clock, random: () => 0.5, presence: fakePresence().presence });
    running.push(poller);
    poller.start();
    await time.advance(0);
    held[0]?.(json(200, raw('pulse'), { etag: '"p1"' }));
    await time.advance(4_000);
    expect(calls.length).toBe(2);
    cache.clear();
    expect(calls[1]?.init.signal?.aborted).toBe(true);
    held[1]?.(json(200, pulse((p) => (p.cursor = 'old-user')), { etag: '"p2"' }));
    await time.advance(0);
    expect(poller.current()).toBeUndefined();
    await time.advance(4_000);
    expect(calls[2]?.url).toBe('/api/v1/pulse');
    expect(calls[2]?.headers.has('if-none-match')).toBe(false);
  });

  test('a 401, a sign-in elsewhere, a pulse that succeeds: the screens load again', async () => {
    const time = fakeTime();
    const http = fakeFetch(OK, json(401, {}), json(401, {}), OK);
    const client = createClient({ fetch: http.fetch, clock: time.clock, random: () => 0.5 });
    const cache = createCache(time.clock);
    connect(cache, client);
    const poller = createPoller({ client, cache, clock: time.clock, random: () => 0.5, presence: fakePresence().presence });
    running.push(poller);
    const key = keyOf('projects');
    if (key === null) throw new Error('no key');
    let loads = 0;
    const projects = raw('projects');
    const decoded = decode(ROUTES.projects.answer, projects);
    if (!decoded.ok) throw new Error(decoded.reason);
    const value = decoded.value;
    cache.watch(key, () => {
      loads += 1;
      return Promise.resolve({ ok: true, value: structuredClone(value), etag: null, notModified: false });
    }, () => {});
    poller.start();
    await time.advance(0);
    expect(cache.read(key).state).toBe('ready');
    // Tab A: the session expired; the cache is cleared and the screen is left loading.
    await time.advance(4_000);
    expect(cache.read(key).state).toBe('loading');
    expect(loads).toBe(1);
    await time.advance(8_000);
    expect(cache.read(key).state).toBe('loading');
    // Signed in again in tab B: the next pulse succeeds, and tab A's screen loads.
    await time.advance(16_000);
    expect(http.calls.length).toBeGreaterThanOrEqual(4);
    expect(loads).toBe(2);
    expect(cache.read(key).state).toBe('ready');
    // Only the first success after a clear does that.
    await time.advance(4_000);
    expect(loads).toBe(2);
  });
});

describe('stopping', () => {
  test('a request that rejects does not wedge the poller: it backs off and goes on', async () => {
    const time = fakeTime();
    let attempts = 0;
    const at: number[] = [];
    const broken: Clock = {
      now: time.clock.now,
      after() {
        attempts += 1;
        at.push(time.now());
        throw new Error('a bug in the client');
      },
    };
    const client = createClient({ fetch: fakeFetch(OK).fetch, clock: broken, random: () => 0.5 });
    const poller = createPoller({ client, cache: fakeCache().cache, clock: time.clock, random: () => 0.5, presence: fakePresence().presence });
    running.push(poller);
    poller.start();
    await time.advance(8_000 + 16_000);
    expect(at).toEqual([0, 8_000, 24_000]);
    expect(poller.state()).toBe('polling');
    expect(attempts).toBe(3);
  });

  test('stop cancels the request in flight and leaves no timer', async () => {
    const { time, calls, poller } = setup(['hang']);
    poller.start();
    await time.advance(0);
    expect(calls.length).toBe(1);
    expect(time.pending()).toBeGreaterThan(0);
    poller.stop();
    expect(calls[0]?.init.signal?.aborted).toBe(true);
    await time.advance(0);
    expect(time.pending()).toBe(0);
    expect(poller.state()).toBe('stopped');
  });

  test('the answer of a request cancelled by stop is not counted as an error', async () => {
    const { time, at, poller } = setup([OK, 'hang', OK]);
    poller.start();
    await time.advance(4_000);
    await time.advance(1_000);
    poller.stop();
    await time.advance(100);
    poller.start();
    await time.advance(0);
    expect(at).toEqual([0, 4_000, 5_100]);
  });

  test('stop between requests leaves no timer and no presence listener', async () => {
    const { time, at, poller, presence } = setup([OK]);
    poller.start();
    await time.advance(1_000);
    poller.stop();
    expect(time.pending()).toBe(0);
    expect(presence.listeners.size).toBe(0);
    await time.advance(60_000);
    expect(at).toEqual([0]);
    poller.start();
    await time.advance(0);
    expect(at).toEqual([0, 61_000]);
  });

  test('usePulse re-renders on a new pulse; unmounting leaves no timer once stopped', async () => {
    const { time, poller } = setup([OK, json(200, pulse((p) => (p.offen.mine = 7)))]);
    function Badge() {
      return createElement('p', null, String(usePulse(poller)?.offen.mine ?? '-'));
    }
    const page = render(createElement(Badge));
    expect(page.container.textContent).toBe('-');
    poller.start();
    await act(() => time.advance(0));
    expect(page.container.textContent).toBe('3');
    await act(() => time.advance(4_000));
    expect(page.container.textContent).toBe('7');
    page.unmount();
    poller.stop();
    expect(time.pending()).toBe(0);
  });
});

describe('presence from the document', () => {
  test('reads visibility and focus and listens to their events until stopped', () => {
    const presence = documentPresence();
    expect(['focused', 'visible', 'hidden']).toContain(presence.mode());
    let heard = 0;
    const stop = presence.onChange(() => (heard += 1));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
    stop();
    window.dispatchEvent(new Event('focus'));
    expect(heard).toBe(3);
  });
});

describe('what screens read off the pulse', () => {
  test('sequences compare as numbers', () => {
    expect(compareSeq('99', '100')).toBeLessThan(0);
    expect(compareSeq('812', '811')).toBeGreaterThan(0);
    expect(compareSeq('7', '7')).toBe(0);
  });

  test('the read mark is the last sequence sent, a dropped message included', () => {
    const page = (seqs: string[], nextCursor?: string): MessagePage => {
      const items = seqs.map((seq) => ({
        id: `m${seq}`,
        channel: 'c',
        seq,
        author: { id: 'a', kind: 'human' as const, name: 'A' },
        at: '2026-01-01T00:00:00Z',
        replies: 0,
        body: { type: 'text' as const, text: '', mentions: [] },
      }));
      return nextCursor === undefined ? { items } : { items, nextCursor };
    };
    // 813 was of a later build: the decoder dropped it, the cursor still names it.
    expect(readMark(page(['811', '812'], '813'))).toBe('813');
    expect(readMark(page(['99'], '100'))).toBe('100');
    expect(readMark(page(['812']))).toBe('812');
    expect(readMark(page([], '812'))).toBe('812');
    expect(readMark(page([]))).toBeUndefined();
  });

  test('the protocol\'s nextCursor carries the read mark past a message this build drops', () => {
    // The fixture's page, with a message of a later build at its end, as an `after=` page names it.
    const wire = raw('chat.messages');
    if (typeof wire !== 'object' || wire === null || !Array.isArray(Reflect.get(wire, 'items'))) throw new Error('fixture');
    const items: unknown[] = Reflect.get(wire, 'items');
    const later = structuredClone(items.at(-1));
    if (typeof later !== 'object' || later === null) throw new Error('fixture');
    Reflect.set(later, 'seq', '813');
    Reflect.set(later, 'id', 'fx-m-later');
    Reflect.set(later, 'body', { type: 'poll', question: '?' });
    items.push(later);
    Reflect.set(wire, 'nextCursor', '813');
    const decoded = decode(ROUTES['chat.messages'].answer, wire);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.notes.map((note) => note.kind)).toContain('dropped');
    expect(decoded.value.items.at(-1)?.seq).toBe('812');
    expect(readMark(decoded.value)).toBe('813');
  });

  test('the Offen badge counts the list as shown while it is complete and current', () => {
    const decoded = decode(ROUTES.offen.answer, raw('offen'));
    if (!decoded.ok) throw new Error(decoded.reason);
    const list = decoded.value;
    const mine = list.items.filter((item) => item.mine).length;
    const counts = { mine: 9, others: 9, rev: '41' };
    const snap = (state: Snapshot<OffenPage>['state'], data?: OffenPage): Snapshot<OffenPage> => ({ data, state, at: 0, error: null });
    expect(offenBadge(counts, snap('ready', list))).toEqual({ mine, others: list.items.length - mine });
    expect(offenBadge(counts, snap('loading'))).toEqual({ mine: 9, others: 9 });
    expect(offenBadge(counts, snap('stale', list))).toEqual({ mine: 9, others: 9 });
    expect(offenBadge(counts, snap('ready', { ...list, nextCursor: 'x' }))).toEqual({ mine: 9, others: 9 });
  });
});
