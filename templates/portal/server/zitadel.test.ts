import { describe, expect, test } from 'bun:test';
import { configFrom, pageHeaders } from './main';
import { zitadel, ZitadelError } from './zitadel';

// The calls to Zitadel's v2 APIs: paths, bodies and the service token,
// against a recording fetch; and the server's configuration and headers.

function recording(answers: Record<string, unknown> = {}, status = 200) {
  const calls: { method: string; path: string; body: unknown; headers: Headers }[] = [];
  const fetcher = async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const path = `${url.pathname}${url.search}`;
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)), headers: new Headers(init?.headers) });
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    return Response.json(answers[key] ?? {}, { status });
  };
  return { calls, api: zitadel('https://auth.example.test', 'service-token', fetcher) };
}

describe('Zitadel v2 client', () => {
  test('creates a session for a login name with the service token', async () => {
    const z = recording({
      'POST /v2/sessions': { sessionId: 's1', sessionToken: 't1' },
      'GET /v2/sessions/s1': { session: { factors: { user: { id: 'u1', organizationId: 'o1' } } } },
    });
    expect(await z.api.createSession('anna@example.test')).toEqual({ sessionId: 's1', sessionToken: 't1', userId: 'u1', organizationId: 'o1' });
    expect(z.calls[0]).toMatchObject({ method: 'POST', path: '/v2/sessions', body: { checks: { user: { loginName: 'anna@example.test' } } } });
    expect(z.calls[0]?.headers.get('authorization')).toBe('Bearer service-token');
  });

  test('checks a password and a TOTP code on the session', async () => {
    const z = recording({ 'PATCH /v2/sessions/s1': { sessionToken: 't2' } });
    expect(await z.api.checkPassword('s1', 'pw')).toEqual({ sessionId: 's1', sessionToken: 't2' });
    expect(await z.api.checkTotp('s1', '123456')).toEqual({ sessionId: 's1', sessionToken: 't2' });
    expect(z.calls.map((c) => c.body)).toEqual([{ checks: { password: { password: 'pw' } } }, { checks: { totp: { code: '123456' } } }]);
  });

  test('asks for a passkey challenge with user verification on the given domain', async () => {
    const options = { publicKey: { challenge: 'abc' } };
    const z = recording({ 'PATCH /v2/sessions/s1': { sessionToken: 't2', challenges: { webAuthN: { publicKeyCredentialRequestOptions: options } } } });
    expect(await z.api.passkeyChallenge('s1', 'console.example.test')).toEqual({ sessionId: 's1', sessionToken: 't2', options });
    expect(z.calls[0]?.body).toEqual({
      challenges: { webAuthN: { domain: 'console.example.test', userVerificationRequirement: 'USER_VERIFICATION_REQUIREMENT_REQUIRED' } },
    });
  });

  test('finishes the auth request with the session', async () => {
    const z = recording({ 'POST /v2/oidc/auth_requests/V2_1': { callbackUrl: 'https://app.example.test/cb?code=x' } });
    expect(await z.api.finishAuthRequest('V2_1', { sessionId: 's1', sessionToken: 't1' })).toBe('https://app.example.test/cb?code=x');
    expect(z.calls[0]?.body).toEqual({ session: { sessionId: 's1', sessionToken: 't1' } });
  });

  test('reads the login policy into what the screens need', async () => {
    const z = recording({
      'GET /v2/settings/login': {
        settings: { allowUsernamePassword: true, allowRegister: false, forceMfa: false, forceMfaLocalOnly: true, passkeysType: 'PASSKEYS_TYPE_ALLOWED', secondFactors: ['SECOND_FACTOR_TYPE_OTP'] },
      },
    });
    expect(await z.api.loginSettings()).toEqual({
      allowUsernamePassword: true,
      allowRegister: false,
      forceMfa: true,
      passkeysAllowed: true,
      hidePasswordReset: false,
      totpAllowed: true,
    });
  });

  test("reads an organization's login policy by its id", async () => {
    const z = recording({ 'GET /v2/settings/login': { settings: { forceMfa: true } } });
    expect((await z.api.loginSettings('o1')).forceMfa).toBe(true);
    expect(z.calls[0]?.path).toBe('/v2/settings/login?ctx.orgId=o1');
  });

  test("reads whether a person's email is verified", async () => {
    const yes = recording({ 'GET /v2/users/u1': { user: { human: { email: { email: 'a@example.test', isVerified: true } } } } });
    expect(await yes.api.emailVerified('u1')).toBe(true);
    const no = recording({ 'GET /v2/users/u1': { user: { human: { email: { email: 'a@example.test' } } } } });
    expect(await no.api.emailVerified('u1')).toBe(false);
  });

  test('maps the authentication methods', async () => {
    const z = recording({
      'GET /v2/users/u1/authentication_methods': {
        authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_PASSWORD', 'AUTHENTICATION_METHOD_TYPE_TOTP', 'AUTHENTICATION_METHOD_TYPE_U2F', 'AUTHENTICATION_METHOD_TYPE_IDP'],
      },
    });
    expect(await z.api.authMethods('u1')).toEqual(['password', 'totp', 'second-other', 'other']);
  });

  test('registers a passkey with a returned code, never a link by email', async () => {
    const z = recording({
      'POST /v2/users/u1/passkeys/registration_link': { code: { id: 'c1', code: 'secret-code' } },
      'POST /v2/users/u1/passkeys': { passkeyId: 'pk1', publicKeyCredentialCreationOptions: { publicKey: {} } },
    });
    expect(await z.api.registerPasskey('u1', 'localhost')).toEqual({ passkeyId: 'pk1', options: { publicKey: {} } });
    expect(z.calls.map((c) => c.body)).toEqual([
      { returnCode: {} },
      { code: { id: 'c1', code: 'secret-code' }, authenticator: 'PASSKEY_AUTHENTICATOR_UNSPECIFIED', domain: 'localhost' },
    ]);
  });

  test('finds a user only by one exact login name', async () => {
    const one = recording({ 'POST /v2/users': { result: [{ userId: 'u1' }] } });
    expect(await one.api.findUserByLoginName('anna@example.test')).toBe('u1');
    expect(one.calls[0]?.body).toMatchObject({ queries: [{ loginNameQuery: { loginName: 'anna@example.test', method: 'TEXT_QUERY_METHOD_EQUALS_IGNORE_CASE' } }] });
    const two = recording({ 'POST /v2/users': { result: [{ userId: 'u1' }, { userId: 'u2' }] } });
    expect(await two.api.findUserByLoginName('a')).toBeUndefined();
  });

  test('sends the reset link and sets the password with the code', async () => {
    const z = recording();
    await z.api.sendPasswordReset('u1', 'https://c.example.test/login?user={{.UserID}}&code={{.Code}}');
    await z.api.setPassword('u1', 'R-1', 'new pass');
    expect(z.calls.map((c) => [c.path, c.body])).toEqual([
      ['/v2/users/u1/password_reset', { sendLink: { notificationType: 'NOTIFICATION_TYPE_Email', urlTemplate: 'https://c.example.test/login?user={{.UserID}}&code={{.Code}}' } }],
      ['/v2/users/u1/password', { newPassword: { password: 'new pass', changeRequired: false }, verificationCode: 'R-1' }],
    ]);
  });

  test('ids are escaped into paths', async () => {
    const z = recording({ 'GET /v2/users/a%2F..%2Fb/authentication_methods': { authMethodTypes: [] } });
    await z.api.authMethods('a/../b');
    expect(z.calls[0]?.path).toBe('/v2/users/a%2F..%2Fb/authentication_methods');
  });

  test('a refusal carries status and code, never Zitadel’s message', async () => {
    const fetcher = async () => Response.json({ code: 3, message: 'Password for anna@example.test is wrong' }, { status: 400 });
    const api = zitadel('https://auth.example.test', 'service-token', fetcher);
    const error = await api.checkPassword('s1', 'pw').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZitadelError);
    expect(error).toMatchObject({ status: 400, code: 3 });
    expect(String((error as Error).message)).not.toContain('anna');
  });
});

describe('server configuration', () => {
  const env = {
    CONSOLE_ORIGIN: 'http://localhost:5173',
    ZITADEL_ISSUER: 'https://auth.example.test/',
    ZITADEL_CLIENT_ID: 'id',
    ZITADEL_CLIENT_SECRET_FILE: '/run/secret',
    ZITADEL_LOGIN_TOKEN: 'token',
  };

  test('reads values or files, and normalizes origins', () => {
    const config = configFrom(env, (path) => (path === '/run/secret' ? 'from-file\n' : ''));
    expect(config).toMatchObject({ origin: 'http://localhost:5173', issuer: 'https://auth.example.test', clientSecret: 'from-file' });
  });

  test('refuses a missing secret and plain http outside localhost', () => {
    expect(() => configFrom({ ...env, ZITADEL_LOGIN_TOKEN: '' }, () => 'x')).toThrow('ZITADEL_LOGIN_TOKEN');
    expect(() => configFrom({ ...env, ZITADEL_ISSUER: 'http://auth.example.test' }, () => 'x')).toThrow('https');
  });

  test('pages get a strict content security policy', () => {
    const headers = pageHeaders(configFrom({ ...env, CONSOLE_ORIGIN: 'https://console.example.test' }, () => 'x'));
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['strict-transport-security']).toBeDefined();
  });
});
