/**
 * The fixture responder: a `fetch` that answers `/api/v1` and `/auth/logout`
 * from the BFF fixtures of one scenario, `fixtures/api/v1/<scenario>/`, so
 * `dev:ui` and the demo build run the console on its one data path (client,
 * cache, `useResource`) without the server.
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
 * - Writes change the responder's own copy, as the server would:
 *   - an Offen action takes the item out of `offen`; a key used before
 *     answers its action again, for another item or verb it is `409`; an
 *     item of someone else is `403`, an action it does not offer `400`;
 *   - Rückgängig puts the item back where it was and answers the action,
 *     also a second time; an action the responder did not take is `404`;
 *   - a message is appended to its channel (once per `Idempotency-Key`);
 *   - a secret's value is dropped at once and only its version counted, from
 *     what `secrets.list` says or 0: naming another version is `409`;
 *   - a read mark moves the channel's `readSeq`;
 *   - each moves the `pulse` as the server's pulse record would: the
 *     Offen counts and `rev`, the channel's `lastSeq` and `unread`. So a
 *     second runtime over the same responder is another tab.
 * - The query is ignored, except `after` on `chat.messages` and the place on
 *   `secrets.list`, whose entries carry what was set here.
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

/** A request's route, its first path parameter and, on Rückgängig, the action's id. */
export interface Matched {
  readonly route: RouteKey;
  readonly id: string | undefined;
  readonly action?: string;
}

/** The route and its path parameters, if the request names a route of the map. */
export function matchRoute(method: string, pathname: string): Matched | undefined {
  for (const matcher of MATCHERS) {
    if (matcher.method !== method) continue;
    const found = matcher.pattern.exec(pathname);
    if (found === null) continue;
    let decoded: (string | undefined)[];
    try {
      decoded = found.slice(1, 3).map((raw) => (raw === undefined ? undefined : decodeURIComponent(raw)));
    } catch {
      return undefined;
    }
    const [id, action] = decoded;
    return action === undefined ? { route: matcher.route, id } : { route: matcher.route, id, action };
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

/** An Offen action the responder took: what it took out and where it was. */
interface Taken {
  readonly item: string;
  /** The action and its choice: a key used again must name the same. */
  readonly verb: string;
  readonly value: unknown;
  readonly at: number;
  undone: boolean;
}

export function createFixtureFetch(options: FixtureOptions): FetchLike {
  const state = new Map<string, unknown>(Object.entries(structuredClone({ ...options.files, ...options.overrides })));
  const now = options.now ?? Date.now;
  /** Messages sent here, by `Idempotency-Key`: a retry answers the same one. */
  const sent = new Map<string, unknown>();
  /** Offen actions taken here, by `Idempotency-Key`, which is the action's id. */
  const taken = new Map<string, Taken>();
  let actions = 0;
  /** The secrets set here, by place: version and time, never a value. */
  const secrets = new Map<string, { version: number; setAt: string }>();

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
    if (route === 'secrets.list') {
      const items = list(whole).map((entry) => {
        const here = secrets.get([query.get('project'), query.get('env'), text(entry, 'name')].join(' '));
        return isRecord(entry) && here !== undefined ? { ...entry, ...here } : entry;
      });
      return whole === undefined ? notFound(route) : { status: 200, body: { items } };
    }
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

  /** Moves the pulse record as a write in the server does. */
  function pulse(change: (record: Record<string, unknown>) => Record<string, unknown>): void {
    const record = state.get('pulse');
    if (isRecord(record)) state.set('pulse', change(record));
  }

  function offenMoved(): void {
    const items = list(state.get('offen'));
    const mine = items.filter((item) => isRecord(item) && item['mine'] === true).length;
    pulse((record) => {
      const offen = isRecord(record['offen']) ? record['offen'] : {};
      const rev = String(Number(text(offen, 'rev') ?? '0') + 1);
      return { ...record, offen: { ...offen, mine, others: items.length - mine, rev } };
    });
  }

  function channelMoved(id: string, change: Record<string, unknown>): void {
    const move = (channels: readonly unknown[]) => channels.map((c) => (text(c, 'id') === id && isRecord(c) ? { ...c, ...change } : c));
    const channels = state.get('chat.channels');
    if (isRecord(channels)) state.set('chat.channels', { ...channels, items: move(list(channels)) });
    pulse((record) => ({ ...record, channels: move(Array.isArray(record['channels']) ? record['channels'] : []) }));
  }

  function act(id: string | undefined, body: unknown, key: string | null): { status: number; body: unknown } {
    const verb = `${text(body, 'action') ?? ''}:${text(body, 'choice') ?? ''}`;
    const actionId = key ?? `fx-action-${actions + 1}`;
    const earlier = taken.get(actionId);
    if (earlier !== undefined) {
      if (earlier.item !== id || earlier.verb !== verb) return { status: 409, body: errorBody('conflict', 'the key was used for another action') };
      return { status: 200, body: { actionId, item: id } };
    }
    const offen = state.get('offen');
    const items = list(offen);
    const at = items.findIndex((item) => text(item, 'id') === id);
    const item = items[at];
    if (id === undefined || !isRecord(offen) || !isRecord(item)) return notFound(`item ${id ?? ''}`);
    if (item['mine'] !== true) return { status: 403, body: errorBody('forbidden', 'the item is not yours') };
    const action = text(body, 'action');
    const offered = Array.isArray(item['actions']) ? item['actions'] : [];
    const choices = Array.isArray(item['choices']) ? item['choices'] : [];
    const choice = text(body, 'choice');
    if (action === undefined || !offered.includes(action) || (action === 'choose') !== (choice !== undefined) || (choice !== undefined && !choices.some((c) => text(c, 'id') === choice))) {
      return { status: 400, body: errorBody('invalid', 'the item does not offer it') };
    }
    state.set('offen', { ...offen, items: items.filter((_, i) => i !== at) });
    actions += 1;
    taken.set(actionId, { item: id, verb, value: item, at, undone: false });
    offenMoved();
    return { status: 200, body: { actionId, item: id } };
  }

  function undo(id: string | undefined, actionId: string | undefined): { status: number; body: unknown } {
    const action = actionId === undefined ? undefined : taken.get(actionId);
    if (action === undefined || action.item !== id) return notFound(`action ${actionId ?? ''}`);
    const offen = state.get('offen');
    if (!action.undone && isRecord(offen)) {
      const items = [...list(offen)];
      items.splice(Math.min(action.at, items.length), 0, action.value);
      state.set('offen', { ...offen, items });
      action.undone = true;
      offenMoved();
    }
    return { status: 200, body: { actionId, item: id } };
  }

  function nextSeq(): string {
    const seqs = list(state.get('chat.messages'))
      .concat([...sent.values()])
      .map((m) => text(m, 'seq') ?? '0');
    const max = seqs.reduce((a, b) => (compareSeq(a, b) >= 0 ? a : b), '0');
    return (BigInt(max) + 1n).toString();
  }

  function write(found: Matched, body: unknown, key: string | null): { status: number; body: unknown } {
    const { route, id } = found;
    if (route === 'offen.action') return act(id, body, key);
    if (route === 'offen.undo') return undo(id, found.action);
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
      channelMoved(id, { lastSeq: message.seq });
      return { status: 200, body: message };
    }
    if (route === 'chat.read') {
      const seq = text(body, 'seq');
      if (id === undefined || seq === undefined) return { status: 400, body: errorBody('invalid', 'seq is missing') };
      channelMoved(id, { readSeq: seq, unread: 0 });
      return { status: 200, body: { channel: id, seq } };
    }
    if (route === 'secrets.set') {
      const place = ['project', 'env', 'name'].map((key) => text(body, key));
      const version = isRecord(body) ? body['version'] : undefined;
      if (place.includes(undefined) || typeof version !== 'number' || (text(body, 'value') ?? '').trim() === '') {
        return { status: 400, body: errorBody('invalid', 'project, env, name, version or value is missing') };
      }
      const listed = list(state.get('secrets.list')).find((entry) => text(entry, 'name') === place[2]);
      const before = isRecord(listed) && typeof listed['version'] === 'number' ? listed['version'] : 0;
      const set = secrets.get(place.join(' '))?.version ?? before;
      if (version !== set) return { status: 409, body: errorBody('conflict', 'another version is set') };
      secrets.set(place.join(' '), { version: set + 1, setAt: new Date(now()).toISOString() });
      return { status: 200, body: { version: set + 1 } };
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
      method === 'GET' ? read(found.route, found.id, target.searchParams) : write(found, body, headers.get('idempotency-key'));
    return respond(answer.status, answer.body, method === 'GET' ? headers.get('if-none-match') : null);
  };
}
