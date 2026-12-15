import { describe, expect, test } from 'bun:test';
import { authApp, cookieNames, cookies, safeReturn, type AuthConfig } from './app';
import { fakeZitadel } from './fake-zitadel';
import { base64url } from './oidc';

// The auth routes over HTTP: the OIDC code flow with PKCE, the login steps
// behind an HttpOnly cookie, and writes only from the console's origin.
// No secret (client secret, service token, Zitadel session token) ever
// reaches the browser.

const ORIGIN = 'http://localhost:5173';
const CONFIG: AuthConfig = {
  origin: ORIGIN,
  issuer: 'https://auth.example.test',
  clientId: 'console-client',
  clientSecret: 'client-secret-value',
  loginToken: 'service-token-value',
};
const SECRETS = ['client-secret-value', 'service-token-value', 'token-s'];

const idToken = (claims: Record<string, unknown>) =>
  ['e30', base64url(new TextEncoder().encode(JSON.stringify(claims))), 'signature-part'].join('.');

function setup(claims: (nonce: string) => Record<string, unknown> = () => ({})) {
  const fake = fakeZitadel({ clientId: 'console-client', accounts: [{ id: 'u-anna', loginName: 'anna@example.test', password: 'correct horse battery', methods: ['password'], emailVerified: false }] });
  const tokenCalls: { headers: Headers; body: URLSearchParams }[] = [];
  let nonce = '';
  const fetcher = async (input: string, init?: RequestInit): Promise<Response> => {
    expect(input).toBe('https://auth.example.test/oauth/v2/token');
    const body = new URLSearchParams(String(init?.body));
    tokenCalls.push({ headers: new Headers(init?.headers), body });
    if (body.get('code') !== 'good-code') return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({
      access_token: 'access-token-value',
      expires_in: 3600,
      id_token: idToken({
        iss: 'https://auth.example.test',
        aud: ['console-client', 'project'],
        sub: 'u-anna',
        nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
        name: 'Anna Beispiel',
        preferred_username: 'anna@example.test',
        'urn:zitadel:iam:user:resourceowner:id': 'org-1',
        'urn:zitadel:iam:user:resourceowner:name': 'Beispiel GmbH',
        'urn:zitadel:iam:org:project:roles': { admin: { 'org-1': 'example' }, owner: { 'org-other': 'other' } },
        ...claims(nonce),
      }),
    });
  };
  const app = authApp(CONFIG, { fetch: fetcher, zitadel: fake.api });
  const setNonce = (value: string) => {
    nonce = value;
  };
  return { app, fake, tokenCalls, setNonce };
}

const get = (path: string, cookie = '') => new Request(`${ORIGIN}${path}`, { headers: cookie === '' ? {} : { cookie } });
const post = (path: string, body: unknown, cookie = '', origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });

/** The `name=value` of a Set-Cookie answer, for the next request. */
const cookieOf = (response: Response, name: string): string => {
  const line = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (line === undefined) throw new Error(`no cookie ${name}`);
  return line.split(';')[0] ?? '';
};

async function exposes(response: Response): Promise<string[]> {
  const text = `${[...response.headers.entries()].join('\n')}\n${await response.clone().text()}`;
  return SECRETS.filter((secret) => text.includes(secret));
}

async function signIn(s: ReturnType<typeof setup>, returnTo = '/#/chat') {
  const start = await s.app.handle(get(`/auth/signin?returnTo=${encodeURIComponent(returnTo)}`));
  const authorize = new URL(start.headers.get('location') ?? '');
  s.setNonce(authorize.searchParams.get('nonce') ?? '');
  const state = authorize.searchParams.get('state') ?? '';
  return { start, authorize, state, pending: cookieOf(start, 'lf_signin') };
}

describe('OIDC sign-in', () => {
  test('signin sends the browser to Zitadel with PKCE (S256), state and nonce, and remembers them only server-side', async () => {
    const s = setup();
    const { start, authorize, state, pending } = await signIn(s);
    expect(start.status).toBe(302);
    expect(authorize.origin + authorize.pathname).toBe('https://auth.example.test/oauth/v2/authorize');
    expect(authorize.searchParams.get('client_id')).toBe('console-client');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/callback`);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorize.searchParams.get('scope')).toContain('openid');
    expect(pending).toBe(`lf_signin=${state}`);
    const line = start.headers.getSetCookie()[0] ?? '';
    expect(line).toContain('HttpOnly');
    expect(line).toContain('SameSite=Lax');
    expect(await exposes(start)).toEqual([]);
  });

  test('the callback exchanges the code with the client secret and the verifier, and opens a console session', async () => {
    const s = setup();
    const { state, pending } = await signIn(s);
    const back = await s.app.handle(get(`/auth/callback?code=good-code&state=${state}`, pending));
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/#/chat');
    const call = s.tokenCalls[0];
    expect(call?.headers.get('authorization')).toBe(`Basic ${btoa('console-client:client-secret-value')}`);
    expect(call?.body.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const session = cookieOf(back, 'lf_session');
    const info = await s.app.handle(get('/auth/session', session));
    expect(await info.json()).toMatchObject({
      signedIn: true,
      subject: 'u-anna',
      name: 'Anna Beispiel',
      loginName: 'anna@example.test',
      organization: { id: 'org-1', name: 'Beispiel GmbH' },
      roles: ['admin'],
    });
    const body = await (await s.app.handle(get('/auth/session', session))).text();
    expect(body).not.toContain('access-token-value');
    expect(body).not.toContain('signature-part');
  });

  test('a callback with another browser’s state, a used state or a refused code fails without a session', async () => {
    const s = setup();
    const { state, pending } = await signIn(s);
    const foreign = await s.app.handle(get(`/auth/callback?code=good-code&state=${state}`, 'lf_signin=other'));
    expect(foreign.headers.get('location')).toBe('/login?failed=1');
    const refused = await s.app.handle(get(`/auth/callback?code=bad-code&state=${state}`, pending));
    expect(refused.headers.get('location')).toBe('/login?failed=1');
    const reused = await s.app.handle(get(`/auth/callback?code=good-code&state=${state}`, pending));
    expect(reused.headers.get('location')).toBe('/login?failed=1');
    expect(reused.headers.getSetCookie().some((c) => c.startsWith('lf_session='))).toBe(false);
  });

  test('an ID token with the wrong nonce, issuer or audience is refused', async () => {
    for (const bad of [{ nonce: 'other' }, { iss: 'https://evil.example.test' }, { aud: 'someone-else' }, { exp: 1 }]) {
      const s = setup(() => bad);
      const { state, pending } = await signIn(s);
      const back = await s.app.handle(get(`/auth/callback?code=good-code&state=${state}`, pending));
      expect(back.headers.get('location')).toBe('/login?failed=1');
    }
  });

  test('returnTo stays on the console', () => {
    expect(safeReturn('/#/projekte', ORIGIN)).toBe('/#/projekte');
    expect(safeReturn('/chat?x=1#a', ORIGIN)).toBe('/chat?x=1#a');
    for (const evil of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/%09/x', null]) {
      expect(safeReturn(evil, ORIGIN)).toMatch(/^\/(?!\/)/);
      expect(new URL(safeReturn(evil, ORIGIN), ORIGIN).origin).toBe(ORIGIN);
    }
    expect(safeReturn('/\t/evil.example', ORIGIN)).toBe('/');
    for (const dots of ['/.//evil.example', '/..//evil.example', '/%2e//evil.example', '/x/..///evil.example']) expect(safeReturn(dots, ORIGIN)).toBe('/');
  });

  test('without a session the console is told so', async () => {
    const s = setup();
    expect(await (await s.app.handle(get('/auth/session'))).json()).toEqual({ signedIn: false });
    expect(await (await s.app.handle(get('/auth/session', 'lf_session=made-up'))).json()).toEqual({ signedIn: false });
  });

  test('sign-out ends the console session and sends the browser to Zitadel’s end-session', async () => {
    const s = setup();
    const { state, pending } = await signIn(s);
    const session = cookieOf(await s.app.handle(get(`/auth/callback?code=good-code&state=${state}`, pending)), 'lf_session');
    const out = await s.app.handle(post('/auth/signout', {}, session));
    const { redirect } = (await out.json()) as { redirect: string };
    expect(new URL(redirect).pathname).toBe('/oidc/v1/end_session');
    expect(new URL(redirect).searchParams.get('post_logout_redirect_uri')).toBe(`${ORIGIN}/`);
    expect(await (await s.app.handle(get('/auth/session', session))).json()).toEqual({ signedIn: false });
  });
});

describe('login steps over HTTP', () => {
  test('a password sign-in runs behind an HttpOnly flow cookie and ends in Zitadel’s callback URL', async () => {
    const s = setup();
    const start = await s.app.handle(post('/auth/login/start', { authRequest: 'V2_42' }));
    expect(start.status).toBe(200);
    const flow = cookieOf(start, 'lf_login');
    expect(start.headers.getSetCookie()[0]).toContain('Path=/;');
    expect(start.headers.getSetCookie()[0]).toContain('HttpOnly');
    const name = await s.app.handle(post('/auth/login/name', { loginName: 'anna@example.test' }, flow));
    expect(await name.clone().json()).toEqual({ kind: 'password', loginName: 'anna@example.test', passkey: false });
    const wrong = await s.app.handle(post('/auth/login/password', { password: 'nope' }, flow));
    expect(wrong.status).toBe(400);
    expect(await wrong.clone().json()).toEqual({ error: 'failed' });
    const done = await s.app.handle(post('/auth/login/password', { password: 'correct horse battery' }, flow));
    expect(await done.clone().json()).toEqual({ kind: 'done', redirect: `${ORIGIN}/auth/callback?code=C-V2_42&state=x` });
    for (const response of [start, name, wrong, done]) {
      expect(await exposes(response)).toEqual([]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  test('a step without a flow is expired (410)', async () => {
    const s = setup();
    const answer = await s.app.handle(post('/auth/login/name', { loginName: 'anna@example.test' }));
    expect(answer.status).toBe(410);
    expect(await answer.json()).toEqual({ error: 'expired' });
  });

  test('writes from another origin, without an origin or not as JSON are refused', async () => {
    const s = setup();
    expect((await s.app.handle(post('/auth/login/start', { authRequest: 'V2_1' }, '', 'https://evil.example'))).status).toBe(403);
    const form = new Request(`${ORIGIN}/auth/login/start`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'authRequest=V2_1',
    });
    expect((await s.app.handle(form)).status).toBe(403);
    const bare = new Request(`${ORIGIN}/auth/signout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect((await s.app.handle(bare)).status).toBe(403);
  });

  test('Zitadel being down is "unavailable", without its message', async () => {
    const fake = fakeZitadel();
    const broken = { ...fake.api, authRequest: async () => Promise.reject(new Error('connect ECONNREFUSED auth.example.test')) };
    const app = authApp(CONFIG, { zitadel: broken });
    const answer = await app.handle(post('/auth/login/start', { authRequest: 'V2_1' }));
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ error: 'unavailable' });
  });

  test('malformed JSON and unknown steps are refused', async () => {
    const s = setup();
    const broken = new Request(`${ORIGIN}/auth/login/start`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{' });
    expect(await (await s.app.handle(broken)).json()).toEqual({ error: 'invalid' });
    expect((await s.app.handle(post('/auth/login/nothing', {}))).status).toBe(404);
  });
});

test('on https the cookies carry the prefixes no sibling subdomain can plant', () => {
  expect(cookieNames(true)).toEqual({ pending: '__Host-lf_signin', flow: '__Host-lf_login', session: '__Host-lf_session' });
  expect(cookieNames(false).session).toBe('lf_session');
});

test('cookies are parsed by name', () => {
  expect(cookies(new Request(ORIGIN, { headers: { cookie: 'a=1; lf_login=x=y; b=' } }))).toEqual({ a: '1', lf_login: 'x=y', b: '' });
});
