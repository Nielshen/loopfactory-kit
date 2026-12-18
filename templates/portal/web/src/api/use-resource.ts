/**
 * The hooks over the cache and the poller. A screen reads its data with
 * `useResource` only:
 *
 *     const key = keyOf('project', { params: { id } });
 *     const { data, state, at } = useResource(key, ({ signal, cached }) =>
 *       client.request('project', { params: { id }, signal, cached }));
 *
 * `key` and the loader must name the same route and options. A `null` key
 * (a parameter not known yet, or not a safe segment) reads as `loading`
 * and loads nothing.
 */
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { Cache, Key, Loader, ReadRoute, Snapshot } from '@/api/cache';
import type { Pulse } from '@/api/gen';
import type { Poller } from '@/api/pulse';
import type { Answer } from '@/api/routes';

const CacheContext = createContext<Cache | null>(null);

export function CacheProvider(props: { cache: Cache; children?: ReactNode }): ReactNode {
  return createElement(CacheContext.Provider, { value: props.cache }, props.children);
}

function useCache(): Cache {
  const cache = useContext(CacheContext);
  if (cache === null) throw new Error('useResource needs a CacheProvider');
  return cache;
}

const noop = (): void => {};

export function useResource<K extends ReadRoute>(key: Key<K> | null, loader: Loader<Answer<K>>): Snapshot<Answer<K>> {
  const cache = useCache();
  const latest = useRef(loader);
  useLayoutEffect(() => {
    latest.current = loader;
  });
  const route = key?.route;
  const target = key?.url;
  const subscribe = useCallback(
    (listener: () => void) =>
      route === undefined || target === undefined
        ? noop
        : cache.watch({ route, url: target }, (context) => latest.current(context), listener),
    [cache, route, target],
  );
  return useSyncExternalStore(subscribe, () => cache.read(key));
}

/** The last pulse, re-rendering when it changes. */
export function usePulse(poller: Poller): Pulse | undefined {
  return useSyncExternalStore(poller.subscribe, poller.current);
}
