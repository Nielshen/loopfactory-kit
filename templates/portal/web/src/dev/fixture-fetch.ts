/**
 * The fixture responder: a `fetch` that answers `/api/v1` and `/auth/logout`
 * from the BFF fixtures of one scenario, `fixtures/api/v1/<scenario>/`, so
 * `dev:ui` and the demo build run the console on its one data path (client,
 * cache, `useResource`) without the component.
 *
 * Never in the product bundle: `main.tsx` imports `dev/` only in the `demo`
 * mode, and `scripts/bundle-check.ts` fails `build` when `FIXTURE_MARK` is
 * in `dist/`.
 *
 * - A read answers `<route>.json`, a route with an id `<route>.<id>.json`
 *   first. Without one: `project` is the list's entry, `deployments` and a
 *   channel's `chat.messages` are the scenario's list filtered to the id,
 *   `monitoring` keeps the alerts of the project. Nothing found is `404`.
 * - Every answer carries an `ETag` of its body and the session's build as
 *   `Lf-Build`; `If-None-Match` on an unchanged body is `304`.
 * - Writes change the responder's own copy: an Offen action takes the item
 *   out of `offen`, a message is appended to its channel (once per
 *   `Idempotency-Key`), a read mark answers as sent.
 * - The query is ignored, except `after` on `chat.messages`.
 */
import { isRecord } from '@/api/guards';
import { compareSeq } from '@/api/pulse';
import { ROUTES, type RouteKey } from '@/api/routes';

/** A string the minifier keeps: its presence in `dist/` means the responder shipped. */
export const FIXTURE_MARK = 'lf-fixture-responder';

/** One scenario's files: the file name without `.json` (`session`, `monitoring.shop`) to its JSON. */
export type FixtureFiles = Readonly<Record<string, unknown>>;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface FixtureOptions {
  readonly files: FixtureFiles;
  /** Replaces files of the scenario, as a test's world. */
  readonly overrides?: FixtureFiles;
  /** Each answer waits this long, to see skeletons. */
  readonly delayMs?: number;
  readonly now?: () => number;
}

const isRoute = (key: string): key is RouteKey => Object.hasOwn(ROUTES, key);

interface Matcher {
  readonly route: RouteKey;
  readonly method: string;
  readonly pattern: RegExp;
}

const MATCHERS: readonly Matcher[] = Object.keys(ROUTES)
  .filter(isRoute)
  .map((route) => ({
    route,
    method: ROUTES[route].method,
    pattern: new RegExp(`^${ROUTES[route].path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '([^/]+)')}$`),
  }));

/** The route and its one path parameter, if the request names a route of the map. */
export function matchRoute(method: string, pathname: string): { route: RouteKey; id: string | undefined } | undefined {
  for (const matcher of MATCHERS) {
    if (matcher.method !== method) continue;
    const found = matcher.pattern.exec(pathname);
    if (found === null) continue;
    const raw = found[1];
    let id: string | undefined;
    try {
      id = raw === undefined ? undefined : decodeURIComponent(raw);
    } catch {
      return undefined;
    }
    return { route: matcher.route, id };
  }
  return undefined;
}

/** `?scenario=<name>` when the catalogue has it, else `fallback`. */
export function pickScenario(search: string, available: readonly string[], fallback: string): string {
  const asked = new URLSearchParams(search).get('scenario');
  return asked !== null && available.includes(asked) ? asked : fallback;
}

function list(value: unknown): readonly unknown[] {
  return isRecord(value) && Array.isArray(value['items']) ? value['items'] : [];
}

function text(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const found = value[key];
  return typeof found === 'string' ? found : undefined;
}

/** A short, stable hash of a body, for its `ETag`. */
function hash(body: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i += 1) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function errorBody(code: string, message: string): unknown {
  return { error: { code, message, requestId: 'fx-request' } };
}

export function createFixtureFetch(options: FixtureOptions): FetchLike {
  const state = new Map<string, unknown>(Object.entries(structuredClone({ ...options.files, ...options.overrides })));
  const now = options.now ?? Date.now;
  /** Messages sent here, by `Idempotency-Key`: a retry answers the same one. */
  const sent = new Map<string, unknown>();
  let actions = 0;

  const build = (): string => text(state.get('session'), 'build') ?? 'fx-build';

  function respond(status: number, body: unknown, ifNoneMatch: string | null): Response {
    const headers = new Headers({ 'lf-build': build(), 'x-lf-fixture': FIXTURE_MARK });
    const json = JSON.stringify(body);
    if (status !== 200) {
      headers.set('content-type', 'application/json');
      return new Response(json, { status, headers });
    }
    const etag = `"fx-${hash(json)}"`;
    headers.set('etag', etag);
    if (ifNoneMatch === etag) return new Response(null, { status: 304, headers });
    headers.set('content-type', 'application/json');
    return new Response(json, { status, headers });
  }

  function notFound(what: string): { status: number; body: unknown } {
    return { status: 404, body: errorBody('not-found', `no fixture for ${what}`) };
  }

  function read(route: RouteKey, id: string | undefined, query: URLSearchParams): { status: number; body: unknown } {
    if (id !== undefined && state.has(`${route}.${id}`)) return { status: 200, body: state.get(`${route}.${id}`) };
    const whole = state.get(route);
    if (id === undefined) return whole === undefined ? notFound(route) : { status: 200, body: whole };
    if (route === 'project') {
      const entry = list(state.get('projects')).find((p) => text(p, 'id') === id) ?? (text(whole, 'id') === id ? whole : undefined);
      return entry === undefined ? notFound(`project ${id}`) : { status: 200, body: entry };
    }
    if (route === 'deployments') {
      if (whole === undefined) return notFound(route);
      return { status: 200, body: { items: list(whole).filter((d) => text(d, 'project') === id) } };
    }
    if (route === 'monitoring') {
      if (!isRecord(whole)) return notFound(route);
      const alerts = Array.isArray(whole['alerts']) ? whole['alerts'] : [];
      return { status: 200, body: { ...whole, alerts: alerts.filter((a) => [undefined, id].includes(text(a, 'project'))) } };
    }
    if (route === 'chat.messages') {
      if (!list(state.get('chat.channels')).some((c) => text(c, 'id') === id)) return notFound(`channel ${id}`);
      const after = query.get('after');
      const items = list(whole)
        .concat([...sent.values()])
        .filter((m) => text(m, 'channel') === id)
        .filter((m) => after === null || compareSeq(text(m, 'seq') ?? '0', after) > 0);
      const last = text(items.at(-1), 'seq') ?? after ?? undefined;
      return { status: 200, body: last === undefined ? { items } : { items, nextCursor: last } };
    }
    return whole === undefined ? notFound(route) : { status: 200, body: whole };
  }

  function nextSeq(): string {
    const seqs = list(state.get('chat.messages'))
      .concat([...sent.values()])
      .map((m) => text(m, 'seq') ?? '0');
    const max = seqs.reduce((a, b) => (compareSeq(a, b) >= 0 ? a : b), '0');
    return (BigInt(max) + 1n).toString();
  }

  function write(route: RouteKey, id: string | undefined, body: unknown, key: string | null): { status: number; body: unknown } {
    if (route === 'offen.action') {
      const offen = state.get('offen');
      const items = list(offen);
      if (id === undefined || !isRecord(offen) || !items.some((item) => text(item, 'id') === id)) return notFound(`item ${id ?? ''}`);
      state.set('offen', { ...offen, items: items.filter((item) => text(item, 'id') !== id) });
      actions += 1;
      return { status: 200, body: { actionId: key ?? `fx-action-${actions}`, item: id } };
    }
    if (route === 'chat.send') {
      if (id === undefined || !list(state.get('chat.channels')).some((c) => text(c, 'id') === id)) return notFound(`channel ${id ?? ''}`);
      const messageText = text(body, 'text');
      if (messageText === undefined || messageText.trim() === '') return { status: 400, body: errorBody('invalid', 'text is empty') };
      const messageKey = key ?? `fx-message-${sent.size + 1}`;
      const known = sent.get(messageKey);
      if (known !== undefined) return { status: 200, body: known };
      const session = state.get('session');
      const user = isRecord(session) ? session['user'] : undefined;
      const replyTo = text(body, 'replyTo');
      const message = {
        id: messageKey,
        channel: id,
        seq: nextSeq(),
        author: { id: text(user, 'id') ?? 'u-fx', kind: 'human', name: text(user, 'name') ?? 'Ich' },
        at: new Date(now()).toISOString(),
        ...(replyTo === undefined ? {} : { replyTo }),
        replies: 0,
        body: { type: 'text', text: messageText, mentions: [] },
      };
      sent.set(messageKey, message);
      return { status: 200, body: message };
    }
    if (route === 'chat.read') {
      const seq = text(body, 'seq');
      if (id === undefined || seq === undefined) return { status: 400, body: errorBody('invalid', 'seq is missing') };
      return { status: 200, body: { channel: id, seq } };
    }
    const whole = state.get(route);
    return whole === undefined ? notFound(route) : { status: 200, body: whole };
  }

  return async (input, init) => {
    const target = new URL(input, 'http://fixtures.invalid');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    if (options.delayMs !== undefined && options.delayMs > 0) {
      const delay = options.delayMs;
      await new Promise<void>((resolve, reject) => {
        const abort = (): void => {
          clearTimeout(timer);
          reject(new DOMException('aborted', 'AbortError'));
        };
        const timer = setTimeout(() => {
          init.signal?.removeEventListener('abort', abort);
          resolve();
        }, delay);
        init.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (init.signal?.aborted === true) throw new DOMException('aborted', 'AbortError');
    const found = matchRoute(method, target.pathname);
    if (found === undefined) return respond(404, errorBody('not-found', `${method} ${target.pathname} is no route`), null);
    let body: unknown;
    try {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    } catch {
      return respond(400, errorBody('invalid', 'the body is not JSON'), null);
    }
    const answer =
      method === 'GET' ? read(found.route, found.id, target.searchParams) : write(found.route, found.id, body, headers.get('idempotency-key'));
    return respond(answer.status, answer.body, method === 'GET' ? headers.get('if-none-match') : null);
  };
}
