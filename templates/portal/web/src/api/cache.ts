/**
 * The resource cache: the last answer of every `GET` a screen reads, kept
 * for the tab's life in memory only (plan 4.5). TanStack Query v5 is the
 * model; this is the part of it the console needs.
 *
 * - A resource's key is its full URL, path parameters and query included
 *   (`keyOf`), because the server's `ETag` names the build and the user,
 *   not the path.
 * - Stale-while-revalidate: a screen gets the last value at once; a watched
 *   resource reloads when it is missing, failed, invalidated or older than
 *   `FRESH_MS`, sending its `ETag`, so an unchanged one costs a `304`.
 * - Concurrent loads of one key share one request.
 * - `invalidate` marks a resource behind the server (the pulse calls it when
 *   a `rev` moved) and reloads it when a screen watches it.
 * - Structural sharing: a new answer keeps the identity of every subtree
 *   equal to the last one, so unchanged rows do not re-render. The
 *   loader's value is not changed: a changed answer is shared in a copy.
 * - `mutate` patches optimistically, rolls back when the write fails, and
 *   keeps the patch after success until a load that started later lands.
 * - `mutate` also reloads after a write that got no answer (status 0): the
 *   server may have applied it.
 * - `clear` drops everything: on `session-expired` (`connect`), on logout
 *   (`logout`), and when a `session` answer names another user than the
 *   last one (a sign-in as someone else in another tab); after that switch
 *   it reloads what the screens watch. `refreshOnFocus` reloads the
 *   session whenever the window gets the focus, so that switch is noticed
 *   when the user comes back to this tab.
 * - At most `MAX_UNWATCHED` resources no screen watches are kept; the one
 *   used longest ago goes first, never one with a pending patch.
 *
 * The states, as `useResource` gives them: `loading` (no value yet),
 * `ready`, `stale` (a value, but the last load failed or it was invalidated
 * and nothing reloads it), `error` (no value, the load failed), `forbidden`
 * (a `403`; the value is dropped).
 */
import { url, type Client, type Clock, type Result } from '@/api/client';
import { clientError, type ApiError } from '@/api/errors';
import type { LogoutAnswer } from '@/api/gen';
import { isRecord } from '@/api/guards';
import { ROUTES, type Answer, type OptionsArg, type RouteKey, type RouteTypes } from '@/api/routes';

/** A value younger than this is not reloaded when a screen starts watching it. */
export const FRESH_MS = 5_000;
/** Resources no screen watches, kept beyond this many: the oldest go. */
export const MAX_UNWATCHED = 100;

/** The routes a resource can be: reads only. */
export type ReadRoute = { [K in RouteKey]: RouteTypes[K]['method'] extends 'GET' ? K : never }[RouteKey];

export type State = 'loading' | 'ready' | 'stale' | 'error' | 'forbidden';

export interface Snapshot<T> {
  readonly data: T | undefined;
  readonly state: State;
  /** When the value was last confirmed by the server (the clock's ms). */
  readonly at: number | null;
  /** Why the last load failed; `null` after a success. */
  readonly error: ApiError | null;
}

export interface Key<K extends ReadRoute> {
  readonly route: K;
  /** The full URL: path, parameters and query. */
  readonly url: string;
}

/**
 * Loads a resource; pass `signal` and `cached` on to `client.request`. The
 * value it answers is the cache's from then on: the loader must not change
 * it later.
 */
export type Loader<T> = (context: {
  signal: AbortSignal;
  cached: { value: T; etag: string } | undefined;
}) => Promise<Result<T>>;

export interface Cache {
  read<K extends ReadRoute>(key: Key<K> | null): Snapshot<Answer<K>>;
  /** Watches a resource, loading it when due; the function returned stops watching. */
  watch<K extends ReadRoute>(key: Key<K>, loader: Loader<Answer<K>>, listener: () => void): () => void;
  /** Loads a resource when due, as a prefetch on hover or focus. */
  load<K extends ReadRoute>(key: Key<K>, loader: Loader<Answer<K>>): Promise<void>;
  /**
   * Marks `path` and its queries behind the server, with `deep` also every
   * path below it, and reloads the ones a screen watches.
   */
  invalidate(path: string, deep?: boolean): void;
  /** Shows `update` at once, runs `write`, and takes `update` back when the write fails. */
  mutate<K extends ReadRoute, W>(
    key: Key<K>,
    update: (data: Answer<K>) => Answer<K>,
    write: () => Promise<Result<W>>,
  ): Promise<Result<W>>;
  clear(): void;
  onClear(listener: () => void): () => void;
}

const LOADING: Snapshot<never> = { data: undefined, state: 'loading', at: null, error: null };

interface Patch<T> {
  readonly update: (data: T) => T;
  /** The loads started when its write succeeded: a later load already holds it. */
  settled: number | null;
}

/** What `clear`, `invalidate` and eviction need of an entry, whatever its type. */
interface Handle {
  readonly route: ReadRoute;
  readonly url: string;
  readonly listeners: Set<() => void>;
  readonly patches: readonly unknown[];
  inflight: Promise<void> | null;
  /** Marks it behind the server; `publish` shows it. */
  mark(loads: number): void;
  reload(): void;
  publish(): void;
  reset(): void;
}

class Entry<T> implements Handle {
  base: T | undefined = undefined;
  view: T | undefined = undefined;
  etag: string | null = null;
  at: number | null = null;
  error: ApiError | null = null;
  forbidden = false;
  /** The loads started when it was invalidated: a load started later clears it. */
  staleAfter: number | null = null;
  patches: Patch<T>[] = [];
  inflight: Promise<void> | null = null;
  controller: AbortController | null = null;
  loader: Loader<T> | null = null;
  snapshot: Snapshot<T> = LOADING;
  readonly listeners = new Set<() => void>();

  constructor(
    readonly route: ReadRoute,
    readonly url: string,
    private readonly load: (entry: Entry<T>) => Promise<void>,
  ) {}

  mark(loads: number): void {
    this.staleAfter = loads;
  }

  reload(): void {
    if (this.listeners.size > 0) void this.load(this);
  }

  reset(): void {
    this.controller?.abort();
    this.controller = null;
    this.inflight = null;
    this.base = undefined;
    this.etag = null;
    this.at = null;
    this.error = null;
    this.forbidden = false;
    this.staleAfter = null;
    this.patches = [];
    this.recompute();
  }

  /** The value shown: the server's, under the pending patches. */
  recompute(): void {
    let view = this.base;
    if (view !== undefined) for (const patch of this.patches) view = patch.update(view);
    this.view = view;
    this.publish();
  }

  state(): State {
    if (this.forbidden) return 'forbidden';
    if (this.view === undefined) return this.error !== null && this.inflight === null ? 'error' : 'loading';
    if (this.error !== null || (this.staleAfter !== null && this.inflight === null)) return 'stale';
    return 'ready';
  }

  publish(): void {
    const { snapshot } = this;
    const state = this.state();
    if (snapshot.data === this.view && snapshot.state === state && snapshot.at === this.at && snapshot.error === this.error) {
      return;
    }
    this.snapshot = { data: this.view, state, at: this.at, error: this.error };
    for (const listener of this.listeners) listener();
  }
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function idOf(value: unknown): string | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, 'id')) return undefined;
  const id = value['id'];
  return typeof id === 'string' ? id : undefined;
}

/** Whether `next` equals `prev`; on the way, every equal subtree of `next` becomes `prev`'s. */
function same(prev: unknown, next: unknown): boolean {
  if (Object.is(prev, next)) return true;
  if (isList(prev) && isList(next)) {
    // Elements with an `id` match by it, so that a removed row keeps the rows after it.
    const byId = new Map<string, unknown>();
    for (const item of prev) {
      const id = idOf(item);
      if (id !== undefined) byId.set(id, item);
    }
    let equal = prev.length === next.length;
    for (const [index, item] of next.entries()) {
      const id = idOf(item);
      const old = id === undefined ? prev[index] : byId.get(id);
      if (same(old, item)) next[index] = old;
      if (!Object.is(prev[index], next[index])) equal = false;
    }
    return equal;
  }
  if (isRecord(prev) && isRecord(next)) {
    const keys = Object.keys(next);
    let equal = keys.length === Object.keys(prev).length;
    for (const key of keys) {
      if (key !== '__proto__' && Object.hasOwn(prev, key) && same(prev[key], next[key])) next[key] = prev[key];
      else equal = false;
    }
    return equal;
  }
  return false;
}

/**
 * Structural sharing: `prev` when `next` equals it, else a copy of `next`
 * with every subtree equal to `prev`'s replaced by `prev`'s own. Neither
 * argument is changed.
 */
export function share<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev;
  const copy = structuredClone(next);
  return same(prev, copy) ? prev : copy;
}

/** The user a `session` answer names. */
function userOf(session: unknown): string | undefined {
  return idOf(isRecord(session) && Object.hasOwn(session, 'user') ? session['user'] : undefined);
}

interface KeyOptions {
  params?: Readonly<Record<string, string>> | undefined;
  query?: object | undefined;
}

/** The key of a read: `null` when a path parameter is not a safe segment. */
export function keyOf<K extends ReadRoute>(route: K, ...options: OptionsArg<K>): Key<K> | null;
export function keyOf(route: ReadRoute, options: KeyOptions = {}): Key<ReadRoute> | null {
  const target = url(ROUTES[route].path, options.params, options.query);
  return target === null ? null : { route, url: target };
}

const systemClock: Pick<Clock, 'now'> = { now: () => Date.now() };

type Tables = { [K in ReadRoute]: Map<string, Entry<Answer<K>>> };

/** A table per route, so that an entry's type follows from its key's route. */
function tablesOf(): Tables {
  return {
    session: new Map(),
    pulse: new Map(),
    glance: new Map(),
    offen: new Map(),
    'chat.channels': new Map(),
    'chat.messages': new Map(),
    'secrets.list': new Map(),
    projects: new Map(),
    project: new Map(),
    monitoring: new Map(),
    deployments: new Map(),
    'intents.status': new Map(),
  };
}

export function createCache(clock: Pick<Clock, 'now'> = systemClock): Cache {
  const tables = tablesOf();
  /** Every entry, the one used longest ago first. */
  const all = new Map<string, Handle>();
  const cleared = new Set<() => void>();
  let loads = 0;
  let generation = 0;
  /** The user of the last `session` answer. */
  let user: string | undefined;

  /** The entry of `key`, made when missing; either way it becomes the one used last. */
  function entry<K extends ReadRoute>(key: Key<K>): Entry<Answer<K>> {
    const table: Map<string, Entry<Answer<K>>> = tables[key.route];
    const found = table.get(key.url);
    if (found !== undefined) {
      all.delete(key.url);
      all.set(key.url, found);
      return found;
    }
    const created = new Entry<Answer<K>>(key.route, key.url, load);
    table.set(key.url, created);
    all.set(key.url, created);
    evict(created);
    return created;
  }

  function drop(handle: Handle): void {
    all.delete(handle.url);
    tables[handle.route].delete(handle.url);
  }

  /**
   * Drops the unwatched entries used longest ago beyond `MAX_UNWATCHED`:
   * never `keep`, which is about to be used, one loading, or one with a
   * pending patch.
   */
  function evict(keep: Handle): void {
    let unwatched = 0;
    for (const handle of all.values()) if (handle.listeners.size === 0) unwatched += 1;
    for (const handle of all.values()) {
      if (unwatched <= MAX_UNWATCHED) return;
      if (handle !== keep && handle.listeners.size === 0 && handle.inflight === null && handle.patches.length === 0) {
        drop(handle);
        unwatched -= 1;
      }
    }
  }

  function due<T>(e: Entry<T>): boolean {
    if (e.inflight !== null) return false;
    if (e.base === undefined || e.at === null || e.error !== null || e.staleAfter !== null) return true;
    return clock.now() - e.at >= FRESH_MS;
  }

  function settle<T>(e: Entry<T>, result: Result<T>, started: number): void {
    e.inflight = null;
    e.controller = null;
    if (result.ok && e.route === 'session') {
      const named = userOf(result.value);
      if (user !== undefined && named !== undefined && named !== user) {
        // Another user signed in, in another tab: nothing of the last one may stay.
        clear();
        user = named;
        invalidate('/api/v1', true);
        return;
      }
      user = named;
    }
    if (result.ok) {
      e.base = e.base === undefined ? result.value : share(e.base, result.value);
      e.etag = result.etag;
      e.at = clock.now();
      e.error = null;
      e.forbidden = false;
      if (e.staleAfter !== null && started > e.staleAfter) e.staleAfter = null;
      e.patches = e.patches.filter((patch) => patch.settled === null || started <= patch.settled);
      // Invalidated while it loaded: the answer may predate the change.
      if (e.staleAfter !== null) e.reload();
    } else if (result.status === 403) {
      e.base = undefined;
      e.etag = null;
      e.patches = [];
      e.forbidden = true;
      e.error = result.error;
    } else {
      e.error = result.error;
    }
    e.recompute();
  }

  function load<T>(e: Entry<T>): Promise<void> {
    if (e.inflight !== null) return e.inflight;
    const loader = e.loader;
    if (loader === null) return Promise.resolve();
    loads += 1;
    const started = loads;
    const at = generation;
    const controller = new AbortController();
    const cached = e.base !== undefined && e.etag !== null ? { value: e.base, etag: e.etag } : undefined;
    const done = (result: Result<T>): void => {
      if (at === generation && e.controller === controller) settle(e, result, started);
    };
    e.controller = controller;
    e.inflight = loader({ signal: controller.signal, cached }).then(done, () =>
      done({ ok: false, status: 0, error: clientError('network', 'the loader threw') }),
    );
    e.publish();
    return e.inflight;
  }

  function invalidate(path: string, deep = false): void {
    for (const handle of all.values()) {
      const target = handle.url;
      if (target === path || target.startsWith(`${path}?`) || (deep && target.startsWith(`${path}/`))) {
        // Marked before the reload starts, so that the reload counts as newer.
        handle.mark(loads);
        handle.reload();
        handle.publish();
      }
    }
  }

  function clear(): void {
    generation += 1;
    user = undefined;
    for (const handle of all.values()) {
      handle.reset();
      if (handle.listeners.size === 0) drop(handle);
    }
    for (const listener of cleared) listener();
  }

  async function mutate<K extends ReadRoute, W>(
    key: Key<K>,
    update: (data: Answer<K>) => Answer<K>,
    write: () => Promise<Result<W>>,
  ): Promise<Result<W>> {
    const e = entry(key);
    const patch: Patch<Answer<K>> = { update, settled: null };
    e.patches.push(patch);
    e.recompute();
    const at = generation;
    const result = await write().catch(
      (): Result<W> => ({ ok: false, status: 0, error: clientError('network', 'the write threw') }),
    );
    if (at !== generation) return result;
    if (result.ok) {
      patch.settled = loads;
      // A load already running may predate the write: only a later one replaces the patch.
      e.mark(loads);
      e.reload();
      e.publish();
    } else {
      e.patches = e.patches.filter((pending) => pending !== patch);
      e.recompute();
      // No answer: the server may have applied the write all the same.
      if (result.status === 0) {
        e.mark(loads);
        e.reload();
        e.publish();
      }
    }
    return result;
  }

  return {
    read: (key) => (key === null ? LOADING : (tables[key.route].get(key.url)?.snapshot ?? LOADING)),
    watch(key, loader, listener) {
      const e = entry(key);
      e.loader = loader;
      e.listeners.add(listener);
      if (due(e)) void load(e);
      return () => {
        e.listeners.delete(listener);
      };
    },
    load(key, loader) {
      const e = entry(key);
      e.loader = loader;
      return due(e) ? load(e) : (e.inflight ?? Promise.resolve());
    },
    invalidate,
    mutate,
    clear,
    onClear(listener) {
      cleared.add(listener);
      return () => {
        cleared.delete(listener);
      };
    },
  };
}

/** Clears `cache` whenever `client` reports `session-expired`; the function returned stops it. */
export function connect(cache: Cache, client: Pick<Client, 'onSessionExpired'>): () => void {
  return client.onSessionExpired(() => cache.clear());
}

/**
 * Reloads the session whenever `target` (the window) gets focus: a sign-in
 * as someone else in another tab then reaches `settle`, which clears the
 * cache on the other user. The function returned stops it.
 */
export function refreshOnFocus(cache: Pick<Cache, 'invalidate'>, target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>): () => void {
  const refresh = (): void => cache.invalidate('/api/v1/session');
  target.addEventListener('focus', refresh);
  return () => target.removeEventListener('focus', refresh);
}

/** Signs out: the cache is cleared whatever the server answers. */
export async function logout(client: Pick<Client, 'request'>, cache: Cache): Promise<Result<LogoutAnswer>> {
  try {
    return await client.request('auth.logout');
  } finally {
    cache.clear();
  }
}
