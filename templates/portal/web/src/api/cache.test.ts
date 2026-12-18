import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { createClient, type Result } from '@/api/client';
import {
  FRESH_MS,
  MAX_UNWATCHED,
  connect,
  createCache,
  keyOf,
  logout,
  refreshOnFocus,
  share,
  type Cache,
  type Key,
  type Loader,
  type ReadRoute,
} from '@/api/cache';
import { clientError } from '@/api/errors';
import type { OffenPage, ProjectList } from '@/api/gen';
import { decode, type Decoder } from '@/api/guards';
import { ROUTES, type Answer } from '@/api/routes';
import { CacheProvider, useResource } from '@/api/use-resource';
import { fakeFetch, json } from '../../test/fake-http';

const FIXTURES = join(import.meta.dir, '../../../fixtures/api/v1/default');
function typed<T>(decoder: Decoder<T>, name: string): T {
  const decoded = decode(decoder, JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
  if (!decoded.ok) throw new Error(`${name}.json does not decode: ${decoded.reason}`);
  return decoded.value;
}
/** A fresh copy each time, as the decoder hands out. */
const projects = (): ProjectList => typed(ROUTES.projects.answer, 'projects');
const offen = (): OffenPage => typed(ROUTES.offen.answer, 'offen');

function must<K extends ReadRoute>(key: Key<K> | null): Key<K> {
  if (key === null) throw new Error('no key');
  return key;
}
const PROJECTS = must(keyOf('projects'));
const OFFEN = must(keyOf('offen'));

const ok = <T>(value: T, etag: string | null = null): Result<T> => ({ ok: true, value, etag, notModified: false });
const failed = (status: number): Result<never> => ({
  ok: false,
  status,
  error: { ...clientError(status === 403 ? 'forbidden' : 'unavailable', `HTTP ${status}`) },
});

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A loader whose answers the test hands out one by one. */
function manual<T>() {
  const pending: { resolve: (result: Result<T>) => void; signal: AbortSignal; cached: unknown }[] = [];
  const loader: Loader<T> = ({ signal, cached }) =>
    new Promise((resolve) => {
      pending.push({ resolve, signal, cached });
    });
  return {
    loader,
    pending,
    calls: () => pending.length,
    async answer(result: Result<T>, index = pending.length - 1): Promise<void> {
      pending[index]?.resolve(result);
      await flush();
    },
  };
}

function clock(start = 1_000_000) {
  let now = start;
  return { clock: { now: () => now }, advance: (ms: number) => (now += ms) };
}

/** Watches `key` and records every snapshot the listener is told of. */
function watching<K extends ReadRoute>(cache: Cache, key: Key<K>, loader: Loader<Answer<K>>) {
  const seen: string[] = [];
  const stop = cache.watch(key, loader, () => seen.push(cache.read(key).state));
  return { seen, stop };
}

describe('keys', () => {
  test('are the full URL, parameters and query included', () => {
    expect(keyOf('projects')).toEqual({ route: 'projects', url: '/api/v1/projects' });
    expect(keyOf('deployments', { params: { id: 'shop' }, query: { env: 'prod', limit: 20 } })?.url).toBe(
      '/api/v1/projects/shop/deployments?env=prod&limit=20',
    );
    expect(keyOf('project', { params: { id: '..' } })).toBeNull();
  });

  test('a null key reads as loading and loads nothing', () => {
    expect(createCache().read(null)).toEqual({ data: undefined, state: 'loading', at: null, error: null });
  });
});

describe('loading', () => {
  test('goes from loading to ready with the time of the answer', async () => {
    const time = clock();
    const cache = createCache(time.clock);
    const load = manual<ProjectList>();
    const { seen } = watching(cache, PROJECTS, load.loader);
    expect(cache.read(PROJECTS).state).toBe('loading');
    const value = projects();
    await load.answer(ok(value, '"e1"'));
    expect(cache.read(PROJECTS)).toEqual({ data: value, state: 'ready', at: 1_000_000, error: null });
    expect(seen).toEqual(['ready']);
  });

  test('concurrent loads of one key share one request', async () => {
    const cache = createCache();
    const load = manual<ProjectList>();
    watching(cache, PROJECTS, load.loader);
    watching(cache, PROJECTS, load.loader);
    const prefetch = cache.load(PROJECTS, load.loader);
    expect(load.calls()).toBe(1);
    await load.answer(ok(projects()));
    await prefetch;
    expect(load.calls()).toBe(1);
  });

  test('a fresh value is not reloaded; an older one is shown at once and revalidated with its ETag', async () => {
    const time = clock();
    const cache = createCache(time.clock);
    const load = manual<ProjectList>();
    const first = watching(cache, PROJECTS, load.loader);
    const value = projects();
    await load.answer(ok(value, '"e1"'));
    first.stop();

    time.advance(FRESH_MS - 1);
    watching(cache, PROJECTS, load.loader).stop();
    expect(load.calls()).toBe(1);

    time.advance(1);
    const second = watching(cache, PROJECTS, load.loader);
    expect(load.calls()).toBe(2);
    expect(load.pending[1]?.cached).toEqual({ value, etag: '"e1"' });
    expect(cache.read(PROJECTS)).toMatchObject({ data: value, state: 'ready' });
    await load.answer(ok(value, '"e1"'));
    expect(cache.read(PROJECTS)).toMatchObject({ data: value, state: 'ready', at: 1_000_000 + FRESH_MS });
    expect(second.seen).toEqual(['ready']);
  });

  test('a failure without a value is error; with one it is stale and keeps it', async () => {
    const time = clock();
    const cache = createCache(time.clock);
    const load = manual<ProjectList>();
    watching(cache, PROJECTS, load.loader);
    await load.answer(failed(503));
    expect(cache.read(PROJECTS)).toMatchObject({ data: undefined, state: 'error', at: null });
    expect(cache.read(PROJECTS).error?.code).toBe('unavailable');

    cache.invalidate('/api/v1/projects');
    const value = projects();
    await load.answer(ok(value));
    time.advance(FRESH_MS);
    cache.invalidate('/api/v1/projects');
    await load.answer(failed(503));
    expect(cache.read(PROJECTS)).toMatchObject({ data: value, state: 'stale', at: 1_000_000 });
  });

  test('a 403 is forbidden and drops the value', async () => {
    const cache = createCache();
    const load = manual<ProjectList>();
    watching(cache, PROJECTS, load.loader);
    await load.answer(ok(projects()));
    cache.invalidate('/api/v1/projects');
    await load.answer(failed(403));
    expect(cache.read(PROJECTS)).toMatchObject({ data: undefined, state: 'forbidden' });
  });

  test('a loader that throws counts as no answer, and does not wedge the key', async () => {
    const cache = createCache();
    let calls = 0;
    const loader: Loader<ProjectList> = () => {
      calls += 1;
      return Promise.reject(new Error('boom'));
    };
    watching(cache, PROJECTS, loader);
    await flush();
    expect(cache.read(PROJECTS).error?.code).toBe('network');
    await cache.load(PROJECTS, loader);
    expect(calls).toBe(2);
  });
});

describe('structural sharing', () => {
  test('an equal answer keeps the old value itself', () => {
    const before = projects();
    expect(share(before, projects())).toBe(before);
  });

  test('a change keeps the identity of every unchanged subtree, rows matched by id', () => {
    const before = offen();
    const next = offen();
    const [, second, third] = next.items;
    if (second === undefined || third === undefined) throw new Error('the fixture needs three items');
    next.items = [{ ...second, title: 'geändert' }, third];
    const after = share(before, next);
    expect(after).not.toBe(before);
    expect(after.items[1]).toBe(before.items[2]);
    expect(after.items[0]?.holder).toBe(before.items[1]?.holder);
    expect(after.items[0]?.title).toBe('geändert');
  });

  test('a list without ids matches by position; a new key or element is a change', () => {
    const before = { a: [1, 2], b: { c: 'x' } };
    const after = share(before, { a: [1, 2, 3], b: { c: 'x' } });
    expect(after).not.toBe(before);
    expect(after.b).toBe(before.b);
    expect(share({ a: 1 }, { a: 1, b: 2 })).toEqual({ a: 1, b: 2 });
  });

  test('the loader\'s value is never changed', () => {
    const before = offen();
    const next = offen();
    const title = next.items[0]?.title;
    const holder = next.items[1]?.holder;
    if (next.items[0] !== undefined) next.items[0] = { ...next.items[0], title: 'neu' };
    const snapshot = JSON.stringify(next);
    const after = share(before, next);
    expect(JSON.stringify(next)).toBe(snapshot);
    expect(next.items[1]?.holder).toBe(holder);
    expect(after.items[1]?.holder).toBe(before.items[1]?.holder);
    expect(after.items[0]?.title).toBe('neu');
    expect(title).not.toBe('neu');
  });

  test('a reload with the same content keeps the cached value and does not notify', async () => {
    const cache = createCache(clock().clock);
    const load = manual<ProjectList>();
    const { seen } = watching(cache, PROJECTS, load.loader);
    await load.answer(ok(projects()));
    const before = cache.read(PROJECTS);
    cache.invalidate('/api/v1/projects');
    await load.answer(ok(projects()));
    expect(cache.read(PROJECTS)).toBe(before);
    expect(seen).toEqual(['ready']);
  });
});

describe('invalidation', () => {
  test('reloads a watched resource, quietly, and its queries; deep reaches the paths below', async () => {
    const cache = createCache();
    const list = manual<ProjectList>();
    const one = manual<Answer<'project'>>();
    const query = manual<OffenPage>();
    const projectKey = must(keyOf('project', { params: { id: 'shop' } }));
    const queried = must(keyOf('offen', { query: { limit: 10 } }));
    const { seen } = watching(cache, PROJECTS, list.loader);
    watching(cache, projectKey, one.loader);
    watching(cache, queried, query.loader);
    await list.answer(ok(projects()));
    await one.answer(ok(typed(ROUTES.project.answer, 'project')));
    await query.answer(ok(offen()));

    cache.invalidate('/api/v1/projects');
    expect([list.calls(), one.calls()]).toEqual([2, 1]);
    cache.invalidate('/api/v1/projects', true);
    expect(one.calls()).toBe(2);
    cache.invalidate('/api/v1/offen');
    expect(query.calls()).toBe(2);
    expect(seen).toEqual(['ready']);
  });

  test('an unwatched resource turns stale and reloads when watched again', async () => {
    const cache = createCache();
    const load = manual<ProjectList>();
    const first = watching(cache, PROJECTS, load.loader);
    await load.answer(ok(projects()));
    first.stop();
    cache.invalidate('/api/v1/projects');
    expect(load.calls()).toBe(1);
    expect(cache.read(PROJECTS).state).toBe('stale');
    watching(cache, PROJECTS, load.loader);
    expect(load.calls()).toBe(2);
    expect(cache.read(PROJECTS).state).toBe('ready');
  });

  test('an invalidation during a load loads again: the answer may predate it', async () => {
    const cache = createCache();
    const load = manual<ProjectList>();
    watching(cache, PROJECTS, load.loader);
    cache.invalidate('/api/v1/projects');
    expect(load.calls()).toBe(1);
    await load.answer(ok(projects()), 0);
    expect(load.calls()).toBe(2);
    await load.answer(ok(projects()), 1);
    expect(load.calls()).toBe(2);
    expect(cache.read(PROJECTS).state).toBe('ready');
  });
});

describe('optimistic writes', () => {
  const without = (id: string) => (page: OffenPage): OffenPage => ({ ...page, items: page.items.filter((item) => item.id !== id) });

  async function loaded() {
    const cache = createCache();
    const load = manual<OffenPage>();
    watching(cache, OFFEN, load.loader);
    const base = offen();
    await load.answer(ok(base));
    const [first, second] = base.items;
    if (first === undefined || second === undefined) throw new Error('the fixture needs two items');
    return { cache, load, base, first: first.id, second: second.id };
  }

  test('a failed write puts the value back, as it was', async () => {
    const { cache, load, base, first } = await loaded();
    let fail: (result: Result<never>) => void = () => {};
    const write = cache.mutate(OFFEN, without(first), () => new Promise<Result<never>>((resolve) => (fail = resolve)));
    expect(cache.read(OFFEN).data?.items.map((item) => item.id)).not.toContain(first);
    fail(failed(503));
    expect((await write).ok).toBe(false);
    expect(cache.read(OFFEN).data).toBe(base);
    expect(load.calls()).toBe(1);
  });

  test('a rollback keeps the other pending patch', async () => {
    const { cache, first, second } = await loaded();
    let fail: (result: Result<never>) => void = () => {};
    const one = cache.mutate(OFFEN, without(first), () => new Promise<Result<never>>((resolve) => (fail = resolve)));
    void cache.mutate(OFFEN, without(second), () => new Promise<Result<never>>(() => {}));
    fail(failed(409));
    await one;
    const ids = cache.read(OFFEN).data?.items.map((item) => item.id);
    expect(ids).toContain(first);
    expect(ids).not.toContain(second);
  });

  test('a write that throws rolls back too', async () => {
    const { cache, base, first } = await loaded();
    const result = await cache.mutate(OFFEN, without(first), () => Promise.reject(new Error('boom')));
    expect(result.ok).toBe(false);
    expect(cache.read(OFFEN).data).toBe(base);
  });

  test('a write that got no answer rolls back and reloads: the component may have applied it', async () => {
    const { cache, load, base, first } = await loaded();
    const lost = await cache.mutate(OFFEN, without(first), () => Promise.resolve(failed(0)));
    expect(lost.ok).toBe(false);
    expect(cache.read(OFFEN).data).toBe(base);
    expect(load.calls()).toBe(2);
    await load.answer(ok(offen()));
    const refused = await cache.mutate(OFFEN, without(first), () => Promise.resolve(failed(409)));
    expect(refused.ok).toBe(false);
    expect(load.calls()).toBe(2);
  });

  test('a successful write keeps its patch until a load started after it lands', async () => {
    const { cache, load, first } = await loaded();
    const ids = (): string[] | undefined => cache.read(OFFEN).data?.items.map((item) => item.id);
    // A load already running when the write succeeds predates it.
    cache.invalidate('/api/v1/offen');
    expect(load.calls()).toBe(2);
    expect((await cache.mutate(OFFEN, without(first), () => Promise.resolve(ok({ actionId: 'a1', item: first })))).ok).toBe(true);
    await load.answer(ok(offen()), 1);
    expect(ids()).not.toContain(first);
    expect(load.calls()).toBe(3);
    const after = offen();
    after.items = after.items.filter((item) => item.id !== first);
    await load.answer(ok(after), 2);
    expect(ids()).not.toContain(first);
    expect(cache.read(OFFEN).state).toBe('ready');
    // The patch is gone: a later answer is shown as it is.
    cache.invalidate('/api/v1/offen');
    await load.answer(ok(offen()), 3);
    expect(ids()).toContain(first);
  });
});

describe('clearing', () => {
  test('a session of another user clears everything and reloads what is watched', async () => {
    const cache = createCache();
    const session = manual<Answer<'session'>>();
    const list = manual<ProjectList>();
    watching(cache, must(keyOf('session')), session.loader);
    watching(cache, PROJECTS, list.loader);
    const mara = typed(ROUTES.session.answer, 'session');
    await session.answer(ok(mara));
    await list.answer(ok(projects()));
    let heard = 0;
    cache.onClear(() => (heard += 1));

    cache.invalidate('/api/v1/session');
    await session.answer(ok(typed(ROUTES.session.answer, 'session')));
    expect(heard).toBe(0);

    cache.invalidate('/api/v1/session');
    await session.answer(ok({ ...mara, user: { ...mara.user, id: 'u-someone-else' } }));
    expect(heard).toBe(1);
    expect(cache.read(PROJECTS)).toMatchObject({ data: undefined, state: 'loading' });
    expect([session.calls(), list.calls()]).toEqual([4, 2]);
    await session.answer(ok({ ...mara, user: { ...mara.user, id: 'u-someone-else' } }), 3);
    await list.answer(ok(projects()), 1);
    expect(cache.read(PROJECTS).state).toBe('ready');
    expect(heard).toBe(1);
  });

  test('window focus reloads the session, so a sign-in as someone else in another tab clears the cache', async () => {
    const cache = createCache();
    const target = new EventTarget();
    const stop = refreshOnFocus(cache, target);
    const session = manual<Answer<'session'>>();
    const list = manual<ProjectList>();
    watching(cache, must(keyOf('session')), session.loader);
    watching(cache, PROJECTS, list.loader);
    const mara = typed(ROUTES.session.answer, 'session');
    await session.answer(ok(mara));
    await list.answer(ok(projects()));
    let heard = 0;
    cache.onClear(() => (heard += 1));

    target.dispatchEvent(new Event('focus'));
    expect(session.calls()).toBe(2);
    await session.answer(ok({ ...mara, user: { ...mara.user, id: 'u-someone-else' } }));
    expect(heard).toBe(1);
    expect(cache.read(PROJECTS)).toMatchObject({ data: undefined, state: 'loading' });
    // The clear reloads what is watched, the session too.
    expect(session.calls()).toBe(3);
    await session.answer(ok({ ...mara, user: { ...mara.user, id: 'u-someone-else' } }), 2);

    stop();
    target.dispatchEvent(new Event('focus'));
    expect(session.calls()).toBe(3);
  });

  test('drops every value, aborts the loads and ignores their late answers', async () => {
    const cache = createCache();
    const load = manual<ProjectList>();
    const other = manual<OffenPage>();
    const { seen } = watching(cache, PROJECTS, load.loader);
    await load.answer(ok(projects()));
    watching(cache, OFFEN, other.loader);
    let heard = 0;
    cache.onClear(() => (heard += 1));
    cache.clear();
    expect(other.pending[0]?.signal.aborted).toBe(true);
    await other.answer(ok(offen()));
    expect(cache.read(PROJECTS)).toMatchObject({ data: undefined, state: 'loading' });
    expect(cache.read(OFFEN)).toMatchObject({ data: undefined, state: 'loading' });
    expect(seen).toEqual(['ready', 'loading']);
    expect(heard).toBe(1);
    // A watcher survives the clear: a new sign-in reloads it.
    cache.invalidate('/api/v1', true);
    await load.answer(ok(projects()));
    expect(cache.read(PROJECTS).state).toBe('ready');
  });

  test('on session-expired, once connected', async () => {
    const http = fakeFetch(json(401, {}));
    const client = createClient({ fetch: http.fetch });
    const cache = createCache();
    connect(cache, client);
    const load = manual<ProjectList>();
    watching(cache, PROJECTS, load.loader);
    await load.answer(ok(projects()));
    await client.request('glance');
    await flush();
    expect(cache.read(PROJECTS).data).toBeUndefined();
  });

  test('on logout, whatever the component answers', async () => {
    for (const answer of [json(200, {}), json(503, {})]) {
      const client = createClient({ fetch: fakeFetch(answer).fetch, random: () => 0 });
      const cache = createCache();
      const load = manual<ProjectList>();
      watching(cache, PROJECTS, load.loader);
      await load.answer(ok(projects()));
      await logout(client, cache);
      expect(cache.read(PROJECTS).data).toBeUndefined();
    }
  });
});

test('keeps at most MAX_UNWATCHED resources no screen watches, dropping the oldest', async () => {
  const cache = createCache();
  const loader: Loader<ProjectList> = () => Promise.resolve(ok(projects()));
  const keys = Array.from({ length: MAX_UNWATCHED + 2 }, (_, i) => must(keyOf('project', { params: { id: `p${i}` } })));
  const watched = watching(cache, PROJECTS, loader);
  for (const key of keys) await cache.load(key, () => Promise.resolve(ok(typed(ROUTES.project.answer, 'project'))));
  expect(cache.read(keys[0] ?? null).state).toBe('loading');
  expect(cache.read(keys[1] ?? null).state).toBe('loading');
  expect(cache.read(keys[2] ?? null).state).toBe('ready');
  expect(cache.read(PROJECTS).state).toBe('ready');
  watched.stop();
});

test('evicts the resource used longest ago, never one with a pending patch', async () => {
  const cache = createCache();
  const answer = (): Promise<Result<Answer<'project'>>> => Promise.resolve(ok(typed(ROUTES.project.answer, 'project')));
  const project = (id: string) => must(keyOf('project', { params: { id } }));
  // The oldest entry has a write pending.
  const pending = project('pending');
  await cache.load(pending, answer);
  void cache.mutate(pending, (value) => ({ ...value, name: 'neu' }), () => new Promise<Result<never>>(() => {}));
  const keys = Array.from({ length: MAX_UNWATCHED }, (_, i) => project(`p${i}`));
  for (const key of keys) await cache.load(key, answer);
  const [p0, p1, p2, p3] = keys;
  if (p0 === undefined || p1 === undefined || p2 === undefined || p3 === undefined) throw new Error('four keys');
  expect(cache.read(pending).data?.name).toBe('neu');
  expect(cache.read(p0).state).toBe('loading');
  // p1 is used again, so p2 is the one used longest ago.
  await cache.load(p1, answer);
  await cache.load(project('new'), answer);
  expect(cache.read(p1).state).toBe('ready');
  expect(cache.read(p2).state).toBe('loading');
  expect(cache.read(p3).state).toBe('ready');
  expect(cache.read(pending).data?.name).toBe('neu');
});

test('never drops the entry it just made, even when every other one is busy', async () => {
  const cache = createCache();
  const hang: Loader<Answer<'project'>> = () => new Promise(() => {});
  for (let i = 0; i <= MAX_UNWATCHED; i += 1) void cache.load(must(keyOf('project', { params: { id: `p${i}` } })), hang);
  const last = must(keyOf('project', { params: { id: 'last' } }));
  let heard = 0;
  cache.watch(last, () => Promise.resolve(ok(typed(ROUTES.project.answer, 'project'))), () => (heard += 1));
  await flush();
  expect(cache.read(last).state).toBe('ready');
  expect(heard).toBe(1);
});

describe('useResource', () => {
  function View(props: { id: string | null; loader: Loader<Answer<'project'>> }) {
    const key = props.id === null ? null : keyOf('project', { params: { id: props.id } });
    const { data, state } = useResource(key, props.loader);
    return createElement('p', null, `${state}:${data?.name ?? '-'}`);
  }

  test('renders the states, follows its key and stops watching on unmount', async () => {
    const cache = createCache();
    const load = manual<Answer<'project'>>();
    const page = render(createElement(CacheProvider, { cache }, createElement(View, { id: 'shop', loader: load.loader })));
    expect(page.container.textContent).toBe('loading:-');
    const project = typed(ROUTES.project.answer, 'project');
    await act(() => load.answer(ok(project)));
    expect(page.container.textContent).toBe(`ready:${project.name}`);

    page.rerender(createElement(CacheProvider, { cache }, createElement(View, { id: null, loader: load.loader })));
    expect(page.container.textContent).toBe('loading:-');
    page.unmount();
    cache.invalidate('/api/v1/projects', true);
    expect(load.calls()).toBe(1);
  });

  test('without a provider it says so', () => {
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(() => render(createElement(View, { id: 'shop', loader: manual<Answer<'project'>>().loader }))).toThrow(
        'CacheProvider',
      );
    } finally {
      console.error = quiet;
    }
  });
});
