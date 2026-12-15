/**
 * The console's server side of sign-in, under `/auth/`:
 * - `GET /auth/signin` and `GET /auth/callback`: the console as an OIDC
 *   client of Zitadel (code flow with PKCE, a confidential client);
 * - `GET /auth/session`, `POST /auth/signout`: who is signed in, sign out;
 * - `POST /auth/login/*`: the login screens' steps on the Session API
 *   (login.ts), for the auth request Zitadel sends to `/login`.
 * State lives on the server behind opaque, HttpOnly cookies; the service
 * user's token, the client secret and Zitadel's session tokens never reach
 * the browser. Writes must come from the console's own origin as JSON.
 */
import { LoginFailure, type LoginError, type SessionInfo } from '../src/login/contract';
import { loginFlows, type Flow } from './login';
import { authorizeUrl, endSessionUrl, exchangeCode, randomToken, type OidcClient, type Pending, type Signed } from './oidc';
import { memoryStore, type Store } from './store';
import { zitadel as zitadelApi, ZitadelError, type Fetch, type Zitadel } from './zitadel';

export interface AuthConfig {
  /** The console's own origin, e.g. http://localhost:5173. */
  readonly origin: string;
  /** Zitadel's issuer URL. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The login service user's token (instance role IAM_LOGIN_CLIENT). */
  readonly loginToken: string;
  readonly signupOrganization?: string | undefined;
}

export interface AuthDeps {
  readonly fetch?: Fetch;
  readonly zitadel?: Zitadel;
  readonly now?: () => number;
}

const TEN_MINUTES = 10 * 60 * 1000;
const EIGHT_HOURS = 8 * 60 * 60 * 1000;
/** Cookie names; on https all `__Host-` (Path=/, no Domain), so no sibling subdomain can plant one. */
export function cookieNames(secure: boolean) {
  const prefix = secure ? '__Host-' : '';
  return { pending: `${prefix}lf_signin`, flow: `${prefix}lf_login`, session: `${prefix}lf_session` } as const;
}

export function authApp(config: AuthConfig, deps: AuthDeps = {}) {
  const fetcher = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const zitadel = deps.zitadel ?? zitadelApi(config.issuer, config.loginToken, fetcher);
  const secure = new URL(config.origin).protocol === 'https:';
  const COOKIES = cookieNames(secure);
  const client: OidcClient = {
    issuer: config.issuer,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: `${config.origin}/auth/callback`,
  };
  const pending: Store<Pending> = memoryStore(TEN_MINUTES, now);
  const flows: Store<Flow> = memoryStore(TEN_MINUTES, now);
  const sessions: Store<Signed> = memoryStore(EIGHT_HOURS, now);
  const login = loginFlows({ zitadel, flows, origin: config.origin, signupOrganization: config.signupOrganization, clientId: config.clientId, resets: memoryStore(60_000, now) });

  const cookie = (name: string, value: string, path: string, maxAge: number): string =>
    [`${name}=${value}`, `Path=${path}`, `Max-Age=${maxAge}`, 'HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : [])].join('; ');
  const clear = (name: string, path: string): string => cookie(name, '', path, 0);

  const signedIn = (request: Request): { id: string; session: Signed } | undefined => {
    const id = cookies(request)[COOKIES.session];
    const session = id === undefined ? undefined : sessions.get(id);
    if (id === undefined || session === undefined) return undefined;
    if (session.expiresAt <= now()) {
      sessions.delete(id);
      return undefined;
    }
    return { id, session };
  };

  async function signin(url: URL): Promise<Response> {
    const state = randomToken();
    const entry: Pending = { state, nonce: randomToken(), verifier: randomToken(48), returnTo: safeReturn(url.searchParams.get('returnTo'), config.origin) };
    pending.set(state, entry);
    const prompt = url.searchParams.get('prompt') === 'create' ? 'create' : undefined;
    return redirect(await authorizeUrl(client, entry, prompt), [cookie(COOKIES.pending, state, '/', TEN_MINUTES / 1000)]);
  }

  async function callback(request: Request, url: URL): Promise<Response> {
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const remembered = cookies(request)[COOKIES.pending];
    const entry = state === null ? undefined : pending.get(state);
    const done = clear(COOKIES.pending, '/');
    // The state must be the one this browser started, used once.
    if (state === null || code === null || entry === undefined || remembered !== state) return redirect('/login?failed=1', [done]);
    pending.delete(state);
    try {
      const session = await exchangeCode(client, entry, code, fetcher, now());
      const id = randomToken();
      sessions.set(id, session);
      return redirect(entry.returnTo, [done, cookie(COOKIES.session, id, '/', EIGHT_HOURS / 1000)]);
    } catch {
      return redirect('/login?failed=1', [done]);
    }
  }

  async function loginStep(request: Request, step: string): Promise<Response> {
    const body = await jsonBody(request);
    const flowId = cookies(request)[COOKIES.flow];
    const answer = (value: unknown, extra: string[] = []) => json(value, 200, extra);
    switch (step) {
      case 'start': {
        const id = randomToken();
        return answer(await login.start(id, body.authRequest), [cookie(COOKIES.flow, id, '/', TEN_MINUTES / 1000)]);
      }
      case 'name':
        return answer(await login.loginName(flowId, body.loginName));
      case 'password':
        return answer(await login.password(flowId, body.password));
      case 'passkey/options':
        return answer(await login.passkeyOptions(flowId));
      case 'passkey':
        return answer(await login.passkey(flowId, body.credential));
      case 'totp':
        return answer(await login.totp(flowId, body.code));
      case 'totp/setup':
        return answer(await login.totpSetup(flowId));
      case 'totp/verify':
        return answer(await login.totpVerify(flowId, body.code));
      case 'passkey/setup/options':
        return answer(await login.passkeySetupOptions(flowId));
      case 'passkey/setup':
        return answer(await login.passkeySetup(flowId, body.credential));
      case 'skip':
        return answer(await login.skip(flowId));
      case 'register':
        return answer(await login.register(flowId, body.person));
      case 'reset':
        await login.requestReset(body.loginName);
        return answer({ sent: true });
      case 'reset/confirm':
        await login.confirmReset(body.userId, body.code, body.password);
        return answer({ changed: true });
      default:
        return json({ error: 'invalid' }, 404);
    }
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/auth/signin') return signin(url);
    if (request.method === 'GET' && path === '/auth/callback') return callback(request, url);
    if (request.method === 'GET' && path === '/auth/session') {
      const found = signedIn(request);
      return found === undefined ? json({ signedIn: false }) : json(info(found.session));
    }
    if (request.method !== 'POST') return json({ error: 'invalid' }, 405);
    // Every write: from the console's own pages, as JSON (no form can send it cross-site).
    if (request.headers.get('origin') !== config.origin || !(request.headers.get('content-type') ?? '').startsWith('application/json')) {
      return json({ error: 'invalid' }, 403);
    }
    if (path === '/auth/signout') {
      const found = signedIn(request);
      if (found !== undefined) sessions.delete(found.id);
      const target = found === undefined ? `${config.origin}/` : endSessionUrl(client, found.session.idToken, `${config.origin}/`);
      return json({ redirect: target }, 200, [clear(COOKIES.session, '/')]);
    }
    if (path.startsWith('/auth/login/')) {
      try {
        return await loginStep(request, path.slice('/auth/login/'.length));
      } catch (error) {
        return failure(error);
      }
    }
    return json({ error: 'invalid' }, 404);
  }

  return { handle };
}

function info(session: Signed): SessionInfo & { signedIn: true } {
  return {
    signedIn: true,
    subject: session.subject,
    name: session.name,
    loginName: session.loginName,
    organization: session.organization,
    roles: session.roles,
    expiresAt: new Date(session.expiresAt).toISOString(),
  };
}

function failure(error: unknown): Response {
  if (error instanceof LoginFailure) return json({ error: error.reason }, statusOf(error.reason));
  // Zitadel unreachable or answering 5xx; never its message, which may name the user.
  if (!(error instanceof ZitadelError)) console.error('login:', error instanceof Error ? error.message : 'unknown error');
  else console.error('login:', error.message);
  return json({ error: 'unavailable' satisfies LoginError }, 503);
}

function statusOf(reason: LoginError): number {
  if (reason === 'expired') return 410;
  if (reason === 'register-off') return 403;
  if (reason === 'unavailable') return 503;
  return 400;
}

/** Only a place on the console: never another origin (open redirect). */
export function safeReturn(value: string | null, origin: string): string {
  // Control characters and backslashes are dropped or rewritten by browsers.
  if (value === null || !value.startsWith('/') || [...value].some((c) => c <= ' ' || c === '\u007f' || c === '\\')) return '/';
  let target: URL;
  try {
    target = new URL(value, origin);
  } catch {
    return '/';
  }
  if (target.origin !== new URL(origin).origin) return '/';
  const path = `${target.pathname}${target.search}${target.hash}`;
  // Dot segments can collapse into `//host`, which a browser reads as another origin.
  return path.startsWith('//') ? '/' : path;
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? '0') > 64 * 1024) throw new LoginFailure('invalid');
  const text = await request.text();
  if (text.length > 64 * 1024) throw new LoginFailure('invalid');
  if (text === '') return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    throw new LoginFailure('invalid');
  }
}

export function cookies(request: Request): Record<string, string> {
  const header = request.headers.get('cookie') ?? '';
  const found: Record<string, string> = {};
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== undefined && name !== '') found[name] = rest.join('=');
  }
  return found;
}

/** Headers on every answer of the auth routes: never cached, never framed, no referrer with codes in it. */
const NO_STORE = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const;

function json(value: unknown, status: number = 200, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ ...NO_STORE, 'content-type': 'application/json' });
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(JSON.stringify(value), { status, headers });
}

function redirect(location: string, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ ...NO_STORE, location });
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(null, { status: 302, headers });
}
