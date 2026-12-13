import { useEffect, useState } from 'react';

/** The current hash route: `#/apps/shop?fassung=main` is path ['apps', 'shop']. */
export interface Route {
  readonly path: readonly string[];
  readonly query: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?');
  return { path: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(query) };
}

/** A link target for a hash route. */
export function to(path: string, query: Record<string, string> = {}): string {
  const search = new URLSearchParams(query).toString();
  return `#/${path.replace(/^\//, '')}${search ? `?${search}` : ''}`;
}

/** Hash routing: works on any static host. Swap for a router when the portal grows. */
export function useRoute(): Route {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return parseHash(hash);
}

export function navigate(target: string): void {
  window.location.hash = target.replace(/^#/, '');
}
