/**
 * The one fetch client of the console: the only file that calls `fetch`.
 *
 * - `request(route, options)` takes a key of the route map and answers
 *   `{ ok: true, value, etag }` with a value its decoder produced, or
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
 * - A path parameter that is empty, `.`, `..`, holds a `/` or `\`, or
 *   decodes to one of those is refused before sending (`invalid`).
 * - Events: `session-expired` on a `401` or a redirect, once until an
 *   `/api/v1` answer succeeds again; `new-build` when `Lf-Build` differs
 *   from the first one this client saw, once per build; `unknown` when an
 *   answer held values of a later build (a fallback or a dropped element).
 */
import { answerError, clientError, type ApiError, type ApiErrorCode } from '@/api/errors';
import { decode, type Note } from '@/api/guards';
import { ROUTES, type Answer, type OptionsArg, type RouteKey } from '@/api/routes';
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
}

export interface Client {
  request<K extends RouteKey>(route: K, ...options: OptionsArg<K>): Promise<Result<Answer<K>>>;
  /** Subscribes; the function returned unsubscribes. Listeners run as their own microtasks. */
  onSessionExpired(listener: () => void): () => void;
  onNewBuild(listener: (build: string) => void): () => void;
  onUnknown(listener: (route: RouteKey, notes: readonly Note[]) => void): () => void;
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

function transient(result: Result<unknown>): boolean {
  if (result.ok) return false;
  return result.status === 0 ? RETRY_CODE.has(result.error.code) : RETRY_STATUS.has(result.status);
}

/** A path parameter that cannot climb out of its segment, in any encoding. */
function safeSegment(value: string): boolean {
  let text = value;
  for (let round = 0; round < 4; round += 1) {
    if (text === '' || text === '.' || text === '..' || /[/\\]/.test(text)) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      return true;
    }
    if (decoded === text) return true;
    text = decoded;
  }
  return false;
}

/**
 * The path with its parameters, and the query without its absent fields;
 * `null` when a parameter is missing or not a safe segment.
 */
export function url(path: string, params?: Readonly<Record<string, string>>, query?: object): string | null {
  let refused = false;
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params !== undefined && Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined || !safeSegment(value)) refused = true;
    return encodeURIComponent(value ?? '');
  });
  if (refused) return null;
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      search.append(name, String(value));
    }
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

function subscribe<L>(listeners: Set<L>, listener: L): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function createClient(overrides: Partial<ClientDeps> = {}): Client {
  const deps: ClientDeps = {
    fetch: (input, init) => fetch(input, init),
    clock: systemClock,
    random: Math.random,
    ...overrides,
  };
  const expired = new Set<() => void>();
  const builds = new Set<(build: string) => void>();
  const unknowns = new Set<(route: RouteKey, notes: readonly Note[]) => void>();
  const seenBuilds = new Set<string>();
  let sessionExpired = false;

  /**
   * Raises the events of an answer. The first `Lf-Build` is this tab's: a
   * reload then serves the bundle of that build, so a later one is new and
   * a reload clears it. A `2xx` under `/api/v1` re-arms `session-expired`:
   * the user may have signed in again in another tab.
   */
  function watch(response: Response, target: string): void {
    const build = response.headers.get('lf-build');
    if (build !== null && !seenBuilds.has(build)) {
      if (seenBuilds.size > 0) for (const listener of builds) queueMicrotask(() => listener(build));
      seenBuilds.add(build);
    }
    if (response.status === 401 || response.type === 'opaqueredirect') {
      if (!sessionExpired) for (const listener of expired) queueMicrotask(listener);
      sessionExpired = true;
    } else if (response.ok && target.startsWith('/api/v1/')) {
      sessionExpired = false;
    }
  }

  async function answer(route: RouteKey, response: Response, options: Loose, signal: AbortSignal): Promise<Result<unknown>> {
    const etag = response.headers.get('etag');
    if (response.type === 'opaqueredirect') return failure(0, clientError('unauthenticated', 'redirected'));
    if (response.status === 304) {
      if (options.cached === undefined) return failure(304, clientError('malformed', '304 to a request without If-None-Match'));
      return { ok: true, value: options.cached.value, etag: etag ?? options.cached.etag, notModified: true };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      // A time-out or an abort while reading is the attempt's, not the body's.
      if (signal.aborted) throw error;
      if (response.ok) return failure(response.status, clientError('malformed', 'the answer is not JSON'));
    }
    if (!response.ok) {
      return failure(response.status, answerError(response.status, body, response.headers, deps.clock.now()));
    }
    const decoded = decode<unknown>(ROUTES[route].answer, body);
    if (!decoded.ok) return failure(response.status, clientError('malformed', `${route}: ${decoded.reason}`));
    if (decoded.notes.length > 0) for (const listener of unknowns) queueMicrotask(() => listener(route, decoded.notes));
    return { ok: true, value: decoded.value, etag, notModified: false };
  }

  /** One attempt, under its own time-out. */
  async function attempt(route: RouteKey, target: string, init: RequestInit, options: Loose): Promise<Result<unknown>> {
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
      const response = await deps.fetch(target, { ...init, signal: controller.signal });
      watch(response, target);
      return await answer(route, response, options, controller.signal);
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
    const target = url(spec.path, options.params, options.query);
    if (target === null) return failure(0, clientError('invalid', `${route}: a path parameter is not a safe segment`));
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
      redirect: 'manual',
      cache: 'no-store',
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    const retryable = !write || spec.keyed;

    for (let tries = 0; ; tries += 1) {
      const result = await attempt(route, target, init, options);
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
    onSessionExpired: (listener) => subscribe(expired, listener),
    onNewBuild: (listener) => subscribe(builds, listener),
    onUnknown: (listener) => subscribe(unknowns, listener),
  };
}
