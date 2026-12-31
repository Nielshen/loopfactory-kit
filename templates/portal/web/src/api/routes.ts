/**
 * The route map: every route of `/api/v1` the console calls, and the logout,
 * with its method, path, answer decoder, and the types of its query and body.
 * `client.ts` accepts only a key of this map, so a route that is not here
 * does not compile.
 *
 * Written by hand until the Rust route table emits `api/gen/routes.ts`
 * (task K22). Until then `routes.test.ts` holds it to `routes.snapshot.json`:
 * every route the server serves there is here with the same method and
 * path, and every other route here is named as pending. The keys are the
 * names of the BFF fixtures (`fixtures/api/v1/default/<key>.json`).
 */
import type * as A from '@/api/gen';
import * as G from '@/api/guards';
import type { Decoder } from '@/api/guards';

/** What crosses the wire for one route. `keyed`: a write the server deduplicates by `Idempotency-Key`. */
interface Io<Method extends string, Path extends string, Answer, Query = never, Body = never, Key = false> {
  method: Method;
  path: Path;
  answer: Answer;
  query: Query;
  body: Body;
  keyed: Key;
}

/** The types of every route; `ROUTES` below must agree with it. */
export interface RouteTypes {
  session: Io<'GET', '/api/v1/session', A.Session>;
  pulse: Io<'GET', '/api/v1/pulse', A.Pulse, A.PulseQuery>;
  glance: Io<'GET', '/api/v1/glance', A.Glance>;
  offen: Io<'GET', '/api/v1/offen', A.OffenPage, A.OffenQuery>;
  'offen.action': Io<'POST', '/api/v1/offen/{id}/actions', A.OffenActionAccepted, never, A.OffenActionRequest, true>;
  /** Rückgängig: takes the action back; a second time answers the same. */
  'offen.undo': Io<'DELETE', '/api/v1/offen/{id}/actions/{actionId}', A.OffenActionAccepted>;
  'chat.channels': Io<'GET', '/api/v1/chat/channels', A.ChannelList>;
  'chat.messages': Io<'GET', '/api/v1/chat/channels/{id}/messages', A.MessagePage, A.MessagesQuery>;
  'chat.send': Io<'POST', '/api/v1/chat/channels/{id}/messages', A.Message, never, A.SendMessageRequest, true>;
  'chat.read': Io<'PUT', '/api/v1/chat/channels/{id}/read', A.ReadCursor, never, A.ReadCursorRequest>;
  projects: Io<'GET', '/api/v1/projects', A.ProjectList>;
  project: Io<'GET', '/api/v1/projects/{id}', A.Project>;
  monitoring: Io<'GET', '/api/v1/projects/{id}/monitoring', A.Monitoring, A.MonitoringQuery>;
  deployments: Io<'GET', '/api/v1/projects/{id}/deployments', A.DeploymentPage, A.DeploymentsQuery>;
  'intents.create': Io<'POST', '/api/v1/intents', A.IntentCreated, never, A.IntentCreateRequest>;
  'intents.status': Io<'GET', '/api/v1/intents/{id}', A.IntentStatus>;
  'secrets.list': Io<'GET', '/api/v1/secrets', A.SecretList, A.SecretsQuery>;
  'secrets.set': Io<'POST', '/api/v1/secrets', A.SecretSet, never, A.SecretSetRequest>;
  'auth.logout': Io<'POST', '/auth/logout', A.LogoutAnswer>;
}

export type RouteKey = keyof RouteTypes;
export type Answer<K extends RouteKey> = RouteTypes[K]['answer'];

export interface RouteSpec<K extends RouteKey> {
  readonly method: RouteTypes[K]['method'];
  readonly path: RouteTypes[K]['path'];
  readonly answer: Decoder<Answer<K>>;
  readonly keyed: RouteTypes[K]['keyed'];
}

export const ROUTES: { readonly [K in RouteKey]: RouteSpec<K> } = {
  session: { method: 'GET', path: '/api/v1/session', answer: G.session, keyed: false },
  pulse: { method: 'GET', path: '/api/v1/pulse', answer: G.pulse, keyed: false },
  glance: { method: 'GET', path: '/api/v1/glance', answer: G.glance, keyed: false },
  offen: { method: 'GET', path: '/api/v1/offen', answer: G.offen, keyed: false },
  'offen.action': { method: 'POST', path: '/api/v1/offen/{id}/actions', answer: G.offenAction, keyed: true },
  'offen.undo': { method: 'DELETE', path: '/api/v1/offen/{id}/actions/{actionId}', answer: G.offenAction, keyed: false },
  'chat.channels': { method: 'GET', path: '/api/v1/chat/channels', answer: G.channels, keyed: false },
  'chat.messages': { method: 'GET', path: '/api/v1/chat/channels/{id}/messages', answer: G.messages, keyed: false },
  'chat.send': { method: 'POST', path: '/api/v1/chat/channels/{id}/messages', answer: G.message, keyed: true },
  'chat.read': { method: 'PUT', path: '/api/v1/chat/channels/{id}/read', answer: G.readCursor, keyed: false },
  projects: { method: 'GET', path: '/api/v1/projects', answer: G.projects, keyed: false },
  project: { method: 'GET', path: '/api/v1/projects/{id}', answer: G.project, keyed: false },
  monitoring: { method: 'GET', path: '/api/v1/projects/{id}/monitoring', answer: G.monitoring, keyed: false },
  deployments: { method: 'GET', path: '/api/v1/projects/{id}/deployments', answer: G.deployments, keyed: false },
  'intents.create': { method: 'POST', path: '/api/v1/intents', answer: G.intentCreated, keyed: false },
  'intents.status': { method: 'GET', path: '/api/v1/intents/{id}', answer: G.intentStatus, keyed: false },
  'secrets.list': { method: 'GET', path: '/api/v1/secrets', answer: G.secretList, keyed: false },
  'secrets.set': { method: 'POST', path: '/api/v1/secrets', answer: G.secretSet, keyed: false },
  'auth.logout': { method: 'POST', path: '/auth/logout', answer: G.logout, keyed: false },
};

/** `{ id: string }` for `/projects/{id}`; nothing for a path without a parameter. */
type PathParams<P extends string> = P extends `${string}{${infer Name}}${infer Rest}`
  ? Record<Name, string> & PathParams<Rest>
  : unknown;

type Empty = Record<never, never>;

type ParamsOption<K extends RouteKey> = RouteTypes[K]['path'] extends `${string}{${string}}${string}`
  ? { params: PathParams<RouteTypes[K]['path']> }
  : { params?: undefined };

type QueryOption<K extends RouteKey> = [RouteTypes[K]['query']] extends [never]
  ? { query?: undefined }
  : Empty extends RouteTypes[K]['query']
    ? { query?: RouteTypes[K]['query'] }
    : { query: RouteTypes[K]['query'] };

type BodyOption<K extends RouteKey> = [RouteTypes[K]['body']] extends [never]
  ? { body?: undefined }
  : { body: RouteTypes[K]['body'] };

/**
 * A keyed write needs the key of the user action: one per click or send,
 * the same on every retry of it (the chat's is the message's id).
 */
type KeyOption<K extends RouteKey> = RouteTypes[K]['keyed'] extends true ? { key: string } : { key?: undefined };

export type RequestOptions<K extends RouteKey> = {
  /** Aborts the request and any retry still waiting. */
  signal?: AbortSignal;
  /**
   * The last answer and its `ETag`: sent as `If-None-Match`, and the answer
   * again on `304`. The server's tag names the build and the user, not
   * the path: a cache must key it by the full URL (path, parameters and
   * query), and drop it on `session-expired` and on logout.
   */
  cached?: { value: Answer<K>; etag: string };
} & ParamsOption<K> &
  QueryOption<K> &
  BodyOption<K> &
  KeyOption<K>;

/** The options as an argument: optional where every option is. */
type Args = {
  [K in RouteKey]: Empty extends RequestOptions<K> ? [options?: RequestOptions<K>] : [options: RequestOptions<K>];
};
export type OptionsArg<K extends RouteKey> = Args[K];
