/**
 * A fake clock and a fake fetch for the API client's tests: time moves only
 * when a test settles a promise, and every request is recorded.
 */
import type { Clock } from '@/api/client';

interface Timer {
  at: number;
  run: () => void;
}

export interface FakeClock {
  clock: Clock;
  /** Milliseconds since the fake clock started. */
  elapsed(): number;
  /** Timers still waiting. */
  pending(): number;
  /** Runs `promise` to its end, moving time from timer to timer while it waits. */
  settle<T>(promise: Promise<T>): Promise<T>;
}

/** Lets every queued promise job and macrotask run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

export function fakeClock(start = Date.UTC(2026, 0, 5, 9, 0, 0)): FakeClock {
  let now = start;
  const timers = new Set<Timer>();
  return {
    clock: {
      now: () => now,
      after(ms, run) {
        const timer = { at: now + ms, run };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    },
    elapsed: () => now - start,
    pending: () => timers.size,
    async settle(promise) {
      let done = false;
      void promise.then(
        () => (done = true),
        () => (done = true),
      );
      for (;;) {
        await flush();
        if (done) return promise;
        const next = [...timers].sort((a, b) => a.at - b.at)[0];
        if (next === undefined) throw new Error('the promise waits, and no timer is left to move time');
        timers.delete(next);
        now = Math.max(now, next.at);
        next.run();
      }
    },
  };
}

export interface Call {
  url: string;
  init: RequestInit;
  headers: Headers;
}

/** What one fetch does: answer, fail as the network does, or hang until aborted. */
export type Step = Response | 'network' | 'hang' | ((call: Call) => Response | 'network' | 'hang');

export interface FakeFetch {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  calls: Call[];
}

/** Answers with `steps` in order, then with the last one again. */
export function fakeFetch(...steps: Step[]): FakeFetch {
  const calls: Call[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    const call = { url, init, headers: new Headers(init.headers) };
    calls.push(call);
    const step = steps[Math.min(calls.length, steps.length) - 1] ?? 'network';
    const now = typeof step === 'function' ? step(call) : step;
    if (now === 'network') return Promise.reject(new TypeError('Failed to fetch'));
    if (now === 'hang') {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return Promise.resolve(now.clone());
  };
  return { fetch, calls };
}

/** A JSON answer. */
export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** An answer with a body that is not JSON, as a proxy's error page. */
export function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } });
}
