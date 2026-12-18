/**
 * The one fetch client of the console: the only file that calls `fetch`.
 *
 * - `request(route, options)` takes a key of the route map and answers
 *   `{ ok: true, value, etag }` with a value its guard checked, or
 *   `{ ok: false, status, error }`; it never throws. `status` is 0 when no
 *   answer came.
 * - Every attempt has 10 s, the reading of the body included.
 * - A GET and a keyed write are retried twice on no answer, a time-out,
 *   `408`, `429`, `502`, `503` and `504`, after a full-jitter delay or the
 *   `Retry-After`, whichever is longer. A `Retry-After` over 5 s is not
 *   waited out: the caller gets it in `error.retryAfterMs`. Nothing else is
 *   retried: not another `4xx`, not `500`, not a write without a key.
 * - A write carries `X-LF-CSRF: 1` and `Content-Type: application/json`;
 *   a keyed write the caller's `Idempotency-Key`, the same on each retry.
 * - With `cached`, it sends `If-None-Match` and answers `304` with the
 *   cached value itself. Answers never go to the browser's HTTP cache
 *   (`cache: 'no-store'`): tenant data stays out of persistent storage.
 * - The first `401` raises `session-expired`, once per client; an
 *   `Lf-Build` other than this bundle's raises `new-build`, once per build.
 */
import { answerError, clientError, type ApiError, type ApiErrorCode } from '@/api/errors';
import { ROUTES, type Answer, type OptionsArg, type RouteKey } from '@/api/routes';
import { BUILD } from '@/common/build';
import { fullJitter } from '@/common/retry';

export const TIMEOUT_MS = 10_000;
export const RETRIES = 2;
export const MAX_RETRY_AFTER_MS = 5_000;

export type Result<T> =
  | { readonly ok: true; readonly value: T; readonly etag: string | null; readonly notModified: boolean }
  | { readonly ok: false; readonly status: number; readonly error: ApiError };

/** Time, as the client needs it; tests pass a fake one. */
export interface Clock {
  now(): number;
  /** Runs `run` after `ms`; the function returned cancels it. */
  after(ms: number, run: () => void): () => void;
}

export interface ClientDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  clock: Clock;
  /** A number in [0, 1), for the jitter. */
  random: () => number;
  /** This bundle's build, compared with each answer's `Lf-Build`. */
  build: string;
}

export interface Client {
  request<K extends RouteKey>(route: K, ...options: OptionsArg<K>): Promise<Result<Answer<K>>>;
  /** Subscribes; the function returned unsubscribes. */
  onSessionExpired(listener: () => void): () => void;
  onNewBuild(listener: (build: string) => void): () => void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** A new `Idempotency-Key`, one per user action. */
export function actionKey(): string {
  return crypto.randomUUID();
}

/**
 * The options as `send` reads them, whatever the route. `request`'s
 * signature ties them, and the answer, to the route's types.
 */
interface Loose {
  signal?: AbortSignal | undefined;
  cached?: { value: unknown; etag: string } | undefined;
  params?: Readonly<Record<string, string>> | undefined;
  query?: object | undefined;
  body?: unknown;
  key?: string | undefined;
}

const RETRY_STATUS = new Set([408, 429, 502, 503, 504]);
const RETRY_CODE = new Set<ApiErrorCode>(['network', 'timeout']);

function transient<T>(result: Result<T>): boolean {
  if (result.ok) return false;
  return result.status === 0 ? RETRY_CODE.has(result.error.code) : RETRY_STATUS.has(result.status);
}

/** The path with its parameters, and the query without its absent fields. */
export function url(path: string, params?: Readonly<Record<string, string>>, query?: object): string {
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params?.[name] ?? ''));
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') search.append(name, String(value));
  }
  const text = search.toString();
  return text === '' ? filled : `${filled}?${text}`;
}

function failure(status: number, error: ApiError): { ok: false; status: number; error: ApiError } {
  return { ok: false, status, error };
}

/** Waits `ms`; false when `signal` aborted first. */
function sleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(false);
      return;
    }
    const stop = (): void => {
      cancel();
      resolve(false);
    };
    const cancel = clock.after(ms, () => {
      signal?.removeEventListener('abort', stop);
      resolve(true);
    });
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export function createClient(overrides: Partial<ClientDeps> = {}): Client {
  const deps: ClientDeps = {
    fetch: (input, init) => fetch(input, init),
    clock: systemClock,
    random: Math.random,
    build: BUILD,
    ...overrides,
  };
  const expired = new Set<() => void>();
  const builds = new Set<(build: string) => void>();
  const seenBuilds = new Set<string>([deps.build]);
  let sessionExpired = false;

  /** Raises the events of an answer. Listeners run as their own tasks, so one that throws fails no request. */
  function watch(response: Response): void {
    const build = response.headers.get('lf-build');
    if (build !== null && !seenBuilds.has(build)) {
      seenBuilds.add(build);
      for (const listener of builds) queueMicrotask(() => listener(build));
    }
    if (response.status === 401 && !sessionExpired) {
      sessionExpired = true;
      for (const listener of expired) queueMicrotask(listener);
    }
  }

  /** One attempt, under its own time-out. */
  async function attempt(route: RouteKey, init: RequestInit, options: Loose): Promise<Result<unknown>> {
    const controller = new AbortController();
    let timedOut = false;
    const cancel = deps.clock.after(TIMEOUT_MS, () => {
      timedOut = true;
      controller.abort();
    });
    const abort = (): void => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      if (options.signal?.aborted === true) return failure(0, clientError('aborted', 'aborted before sending'));
      const target = url(ROUTES[route].path, options.params, options.query);
      const response = await deps.fetch(target, { ...init, signal: controller.signal });
      watch(response);
      const etag = response.headers.get('etag');
      if (response.status === 304 && options.cached !== undefined) {
        return { ok: true, value: options.cached.value, etag: etag ?? options.cached.etag, notModified: true };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
        body = undefined;
      }
      if (!response.ok || response.status === 304) {
        return failure(response.status, answerError(response.status, body, response.headers, deps.clock.now()));
      }
      if (ROUTES[route].answer(body)) return { ok: true, value: body, etag, notModified: false };
      return failure(response.status, clientError('malformed', `the answer is not ${route}`));
    } catch {
      if (timedOut) return failure(0, clientError('timeout', `no answer in ${TIMEOUT_MS} ms`));
      if (options.signal?.aborted === true) return failure(0, clientError('aborted', 'aborted'));
      return failure(0, clientError('network', 'no answer'));
    } finally {
      cancel();
      options.signal?.removeEventListener('abort', abort);
    }
  }

  async function send(route: RouteKey, options: Loose): Promise<Result<unknown>> {
    const spec = ROUTES[route];
    const write = spec.method !== 'GET';
    const headers: Record<string, string> = { accept: 'application/json' };
    if (write) {
      headers['x-lf-csrf'] = '1';
      headers['content-type'] = 'application/json';
    }
    if (options.key !== undefined) headers['idempotency-key'] = options.key;
    if (options.cached !== undefined) headers['if-none-match'] = options.cached.etag;
    const init: RequestInit = {
      method: spec.method,
      headers,
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    const retryable = !write || spec.keyed;

    for (let tries = 0; ; tries += 1) {
      const result = await attempt(route, init, options);
      if (result.ok || !retryable || tries >= RETRIES || !transient(result)) return result;
      const after = result.error.retryAfterMs ?? 0;
      if (after > MAX_RETRY_AFTER_MS) return result;
      const wait = Math.max(after, fullJitter(tries, deps.random));
      if (!(await sleep(deps.clock, wait, options.signal))) {
        return failure(0, clientError('aborted', 'aborted while waiting to retry'));
      }
    }
  }

  function request<K extends RouteKey>(route: K, ...options: OptionsArg<K>): Promise<Result<Answer<K>>>;
  function request(route: RouteKey, options: Loose = {}): Promise<Result<unknown>> {
    return send(route, options);
  }

  return {
    request,
    onSessionExpired(listener) {
      expired.add(listener);
      return () => {
        expired.delete(listener);
      };
    },
    onNewBuild(listener) {
      builds.add(listener);
      return () => {
        builds.delete(listener);
      };
    },
  };
}
