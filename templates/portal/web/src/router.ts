/**
 * The console's routes are paths (plan section 2.3): `/chat`,
 * `/chat/offen`, `/chat/<channel>`, `/chat/<channel>/<message>`,
 * `/projekte`, `/projekte/<id>`, `/projekte/<id>/<tab>`,
 * `/verwaltung/<page>` and `/<entry>` for a module or an extension on top.
 * The component answers every path without a file extension with
 * `index.html`, so a deep link works on a reload and through the login.
 * Whether a route is shown is the shell's decision (the session's
 * features); this table only says what a path means.
 */
import { useSyncExternalStore } from 'react';

export type Route =
  | { readonly name: 'root' }
  /** Chat without a channel: Offen when the session has it. */
  | { readonly name: 'chat' }
  | { readonly name: 'offen' }
  | { readonly name: 'channel'; readonly channel: string; readonly message?: string }
  | { readonly name: 'projects' }
  /** `tab` is `ueberblick` for `/projekte/<id>`. */
  | { readonly name: 'project'; readonly project: string; readonly tab: string }
  | { readonly name: 'admin'; readonly page: string }
  /** A top entry that is no core section: `/dateien`, `/bestellungen`. */
  | { readonly name: 'entry'; readonly entry: string }
  | { readonly name: 'not-found' };

/** The first segments the table owns: no top entry can take them. */
export const RESERVED: readonly string[] = ['chat', 'projekte', 'verwaltung', 'auth', 'api'];

/** A project's first tab, left out of its path. */
export const DEFAULT_TAB = 'ueberblick';

function segments(pathname: string): string[] | undefined {
  try {
    return pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
}

/** What a path means; a path the table does not know is `not-found`. */
export function parsePath(pathname: string): Route {
  const parts = segments(pathname);
  if (parts === undefined) return { name: 'not-found' };
  const [first, second, third, ...rest] = parts;
  if (first === undefined) return { name: 'root' };
  if (rest.length > 0) return { name: 'not-found' };
  if (first === 'chat') {
    if (second === undefined) return { name: 'chat' };
    if (second === 'offen') return third === undefined ? { name: 'offen' } : { name: 'not-found' };
    return third === undefined ? { name: 'channel', channel: second } : { name: 'channel', channel: second, message: third };
  }
  if (first === 'projekte') {
    if (second === undefined) return { name: 'projects' };
    return { name: 'project', project: second, tab: third ?? DEFAULT_TAB };
  }
  if (first === 'verwaltung') return second !== undefined && third === undefined ? { name: 'admin', page: second } : { name: 'not-found' };
  if (second === undefined && !RESERVED.includes(first)) return { name: 'entry', entry: first };
  return { name: 'not-found' };
}

const seg = (value: string) => encodeURIComponent(value);

/**
 * A path from segments. The component takes a last segment with a dot for
 * a file and answers 404 when it has none, so a path whose last id holds a
 * dot (`/projekte/shop.de`) ends in `/`, which it serves `index.html` for.
 */
function join(parts: readonly string[]): string {
  const path = `/${parts.map(seg).join('/')}`;
  return parts.at(-1)?.includes('.') ? `${path}/` : path;
}

/** The canonical path of a route: `parsePath(pathOf(r))` is `r` again. */
export function pathOf(route: Route): string {
  switch (route.name) {
    case 'root':
    case 'not-found':
      return '/';
    case 'chat':
      return '/chat';
    case 'offen':
      return '/chat/offen';
    case 'channel':
      return join(route.message === undefined ? ['chat', route.channel] : ['chat', route.channel, route.message]);
    case 'projects':
      return '/projekte';
    case 'project':
      return join(route.tab === DEFAULT_TAB ? ['projekte', route.project] : ['projekte', route.project, route.tab]);
    case 'admin':
      return join(['verwaltung', route.page]);
    case 'entry':
      return join([route.entry]);
  }
}

/** A link to a route, with a query and a fragment if given. */
export function href(route: Route, query: Record<string, string> = {}, fragment?: string): string {
  const search = new URLSearchParams(query).toString();
  return `${pathOf(route)}${search ? `?${search}` : ''}${fragment ? `#${encodeURIComponent(fragment)}` : ''}`;
}

/** A link from slash-separated segments: `to('projekte/shop')` is `/projekte/shop`. */
export function to(path: string, query: Record<string, string> = {}): string {
  const search = new URLSearchParams(query).toString();
  return `${join(path.split('/').filter(Boolean))}${search ? `?${search}` : ''}`;
}

/** Where the browser is: the route, its query and its fragment. */
export interface Place {
  readonly route: Route;
  readonly path: string;
  readonly query: URLSearchParams;
  /** The `#<anchor>` without `#`, decoded; empty without one. */
  readonly fragment: string;
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('popstate', emit);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('popstate', emit);
  };
}

/** The current path, query and fragment, as one string. */
export const currentPlace = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

function decodeFragment(hash: string): string {
  try {
    return decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return '';
  }
}

/** A place from the parts of a URL. */
export function placeOf(pathname: string, search: string, hash: string): Place {
  return { route: parsePath(pathname), path: pathname, query: new URLSearchParams(search), fragment: decodeFragment(hash) };
}

let cachedKey: string | undefined;
let cachedPlace: Place = placeOf('/', '', '');

function snapshot(): Place {
  const key = currentPlace();
  if (key !== cachedKey) {
    cachedKey = key;
    cachedPlace = placeOf(window.location.pathname, window.location.search, window.location.hash);
  }
  return cachedPlace;
}

/** The current place; re-renders on a navigation and on Back and Forward. */
export function usePlace(): Place {
  return useSyncExternalStore(subscribe, snapshot);
}

/** Whether a path is one the console renders, not one the component serves itself. */
export function isConsolePath(pathname: string): boolean {
  if (/^\/(?:auth|api)(?:\/|$)/.test(pathname)) return false;
  // The component's rule (`static_files.rs`): a last segment with a dot is a file.
  return !(pathname.split('/').at(-1) ?? '').includes('.');
}

/**
 * Goes to a same-origin target through the History API. A path that is
 * not the console's (`/auth/…`, `/api/…`, a file) is loaded by the browser.
 */
export function navigate(target: string, options: { replace?: boolean } = {}): void {
  const url = new URL(target, window.location.href);
  if (url.origin !== window.location.origin || !isConsolePath(url.pathname)) {
    window.location.assign(url.href);
    return;
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next === currentPlace()) return;
  const samePage = url.pathname === window.location.pathname && url.search === window.location.search;
  if (options.replace) window.history.replaceState(null, '', next);
  else window.history.pushState(null, '', next);
  emit();
  if (!samePage && url.hash === '') window.scrollTo(0, 0);
}

/**
 * Plain clicks on links inside the console stay in the page: a primary
 * click without a modifier on a same-origin console path. New tabs,
 * downloads, `target`s and the login keep the browser's behaviour.
 */
export function interceptLinks(root: Document = document): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest('a[href]');
    if (!(link instanceof HTMLAnchorElement)) return;
    if ((link.target !== '' && link.target !== '_self') || link.hasAttribute('download')) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || !isConsolePath(url.pathname)) return;
    // A fragment on the same page is the browser's own jump.
    if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash !== '') return;
    event.preventDefault();
    navigate(url.href);
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

/**
 * An old hash link (`/#/projekte/shop`) as its path, replacing the entry,
 * so bookmarks from the hash router keep working.
 */
export function upgradeHashLink(): void {
  const { pathname, hash } = window.location;
  if (pathname !== '/' || !hash.startsWith('#/')) return;
  const url = new URL(safeReturnTo(hash.slice(1)), window.location.origin);
  // The hash router named a message as `?m=`; a path names it now.
  const route = parsePath(url.pathname);
  const message = url.searchParams.get('m');
  if (route.name === 'channel' && route.message === undefined && message !== null) {
    url.searchParams.delete('m');
    url.pathname = pathOf({ ...route, message });
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  emit();
}

const BASE = 'http://console.invalid';

/**
 * A `return_to` for the login: a relative path that starts with exactly
 * one `/`, as the component accepts it (section 5.1). Anything else, and
 * a path the component serves itself, becomes `/`.
 */
export function safeReturnTo(target: string): string {
  if (!target.startsWith('/') || target.startsWith('//')) return '/';
  // Control characters and backslashes never belong in a place to return to.
  if ([...target].some((c) => c === '\\' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return '/';
  let url: URL;
  try {
    url = new URL(target, BASE);
  } catch {
    return '/';
  }
  // Dot segments can make `/a/..//host` out of a path that started with one slash.
  if (url.origin !== BASE || url.pathname.startsWith('//') || !isConsolePath(url.pathname)) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in link that brings the user back to `place`, the current one by default. */
export function loginHref(place: string = currentPlace()): string {
  return `/auth/login?return_to=${encodeURIComponent(safeReturnTo(place))}`;
}
