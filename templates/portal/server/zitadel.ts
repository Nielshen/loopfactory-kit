/**
 * The few calls of Zitadel's v2 APIs the login needs (sessions, users,
 * settings, OIDC auth requests), made with the login's service user. Its
 * token carries the instance role IAM_LOGIN_CLIENT and stays on the server:
 * nothing here is ever sent to the browser.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A failed call. `status` is Zitadel's HTTP status, `code` its gRPC code. */
export class ZitadelError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'ZitadelError';
  }
}

/** The instance's login policy, as far as the screens need it. */
export interface LoginSettings {
  readonly allowUsernamePassword: boolean;
  readonly allowRegister: boolean;
  readonly forceMfa: boolean;
  readonly passkeysAllowed: boolean;
  readonly hidePasswordReset: boolean;
  readonly totpAllowed: boolean;
}

export interface AuthRequest {
  readonly id: string;
  readonly clientId: string;
  readonly loginHint?: string;
  /** OIDC `prompt` values, e.g. `PROMPT_CREATE` for a sign-up link. */
  readonly prompt: readonly string[];
}

export interface SessionTokens {
  readonly sessionId: string;
  readonly sessionToken: string;
}

/** `second-other`: a second factor these screens do not offer yet (U2F, OTP by SMS or email). */
export type AuthMethod = 'password' | 'passkey' | 'totp' | 'second-other' | 'other';

/** WebAuthn options as Zitadel returns them: `{ publicKey: … }`, binary fields base64url. */
export type WebAuthnOptions = Record<string, unknown>;

export interface Zitadel {
  /** The login policy of an organization, or the instance's without one. */
  loginSettings(organizationId?: string): Promise<LoginSettings>;
  authRequest(id: string): Promise<AuthRequest>;
  /** Finishes the OIDC auth request with a checked session; the browser goes to the returned URL. */
  finishAuthRequest(id: string, session: SessionTokens): Promise<string>;
  /** A session for a login name; unknown names fail with status 404. */
  createSession(loginName: string): Promise<SessionTokens & { readonly userId: string; readonly organizationId: string }>;
  /** Whether the person's email address is verified. */
  emailVerified(userId: string): Promise<boolean>;
  checkPassword(sessionId: string, password: string): Promise<SessionTokens>;
  checkTotp(sessionId: string, code: string): Promise<SessionTokens>;
  /** Asks for a passkey challenge on the session's user. */
  passkeyChallenge(sessionId: string, domain: string): Promise<SessionTokens & { readonly options: WebAuthnOptions }>;
  checkPasskey(sessionId: string, assertion: unknown): Promise<SessionTokens>;
  authMethods(userId: string): Promise<readonly AuthMethod[]>;
  /** Starts a TOTP registration; returns the otpauth URI and the secret for the user's app. */
  registerTotp(userId: string): Promise<{ readonly uri: string; readonly secret: string }>;
  verifyTotp(userId: string, code: string): Promise<void>;
  /** Starts a passkey registration (a registration code, then the creation options). */
  registerPasskey(userId: string, domain: string): Promise<{ readonly passkeyId: string; readonly options: WebAuthnOptions }>;
  verifyPasskey(userId: string, passkeyId: string, credential: unknown, name: string): Promise<void>;
  findUserByLoginName(loginName: string): Promise<string | undefined>;
  /** Sends the reset link by email; `urlTemplate` uses Zitadel's {{.UserID}} and {{.Code}}. */
  sendPasswordReset(userId: string, urlTemplate: string): Promise<void>;
  setPassword(userId: string, code: string, password: string): Promise<void>;
  addHuman(person: NewPerson): Promise<string>;
}

export interface NewPerson {
  readonly givenName: string;
  readonly familyName: string;
  readonly email: string;
  readonly password: string;
  /** The organization to sign up into; the instance's default when unset. */
  readonly organizationId?: string | undefined;
}

export function zitadel(baseUrl: string, token: string, fetcher: Fetch = fetch): Zitadel {
  const call = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetcher(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A hanging Zitadel must not hold the login open.
      signal: AbortSignal.timeout(10_000),
    });
    const payload = record(await response.json().catch(() => ({})));
    if (!response.ok) {
      const code = typeof payload.code === 'number' ? payload.code : undefined;
      // Only the status and path: Zitadel's message may name the user.
      throw new ZitadelError(response.status, code, `${method} ${path.split('?')[0]}: ${response.status}`);
    }
    return payload;
  };
  const tokens = (payload: Record<string, unknown>, sessionId?: string): SessionTokens => ({
    sessionId: sessionId ?? text(payload.sessionId, 'session id'),
    sessionToken: text(payload.sessionToken, 'session token'),
  });
  const user = (id: string) => `/v2/users/${encodeURIComponent(id)}`;
  const session = (id: string) => `/v2/sessions/${encodeURIComponent(id)}`;

  return {
    async loginSettings(organizationId) {
      const context = organizationId === undefined ? 'ctx.instance=true' : `ctx.orgId=${encodeURIComponent(organizationId)}`;
      const settings = record((await call('GET', `/v2/settings/login?${context}`)).settings);
      const second = Array.isArray(settings.secondFactors) ? settings.secondFactors : [];
      return {
        allowUsernamePassword: settings.allowUsernamePassword === true,
        allowRegister: settings.allowRegister === true,
        forceMfa: settings.forceMfa === true || settings.forceMfaLocalOnly === true,
        passkeysAllowed: settings.passkeysType === 'PASSKEYS_TYPE_ALLOWED',
        hidePasswordReset: settings.hidePasswordReset === true,
        totpAllowed: second.includes('SECOND_FACTOR_TYPE_OTP'),
      };
    },
    async authRequest(id) {
      const request = record((await call('GET', `/v2/oidc/auth_requests/${encodeURIComponent(id)}`)).authRequest);
      return {
        id: text(request.id, 'auth request id'),
        clientId: text(request.clientId, 'client id'),
        ...(typeof request.loginHint === 'string' && request.loginHint !== '' ? { loginHint: request.loginHint } : {}),
        prompt: Array.isArray(request.prompt) ? request.prompt.filter((p): p is string => typeof p === 'string') : [],
      };
    },
    async finishAuthRequest(id, tokens) {
      const done = await call('POST', `/v2/oidc/auth_requests/${encodeURIComponent(id)}`, { session: tokens });
      return text(done.callbackUrl, 'callback URL');
    },
    async createSession(loginName) {
      const created = await call('POST', '/v2/sessions', { checks: { user: { loginName } } });
      // The create answer carries no factors: read the session back for the user and organization.
      const user = await sessionUser(call, text(created.sessionId, 'session id'));
      return { ...tokens(created), ...user };
    },
    async emailVerified(userId) {
      const found = record((await call('GET', user(userId))).user);
      return record(record(found.human).email).isVerified === true;
    },
    async checkPassword(sessionId, password) {
      return tokens(await call('PATCH', session(sessionId), { checks: { password: { password } } }), sessionId);
    },
    async checkTotp(sessionId, code) {
      return tokens(await call('PATCH', session(sessionId), { checks: { totp: { code } } }), sessionId);
    },
    async passkeyChallenge(sessionId, domain) {
      const updated = await call('PATCH', session(sessionId), {
        challenges: { webAuthN: { domain, userVerificationRequirement: 'USER_VERIFICATION_REQUIREMENT_REQUIRED' } },
      });
      const options = record(record(record(updated.challenges).webAuthN).publicKeyCredentialRequestOptions);
      return { ...tokens(updated, sessionId), options };
    },
    async checkPasskey(sessionId, assertion) {
      return tokens(await call('PATCH', session(sessionId), { checks: { webAuthN: { credentialAssertionData: assertion } } }), sessionId);
    },
    async authMethods(userId) {
      const found = await call('GET', `${user(userId)}/authentication_methods`);
      const types = Array.isArray(found.authMethodTypes) ? found.authMethodTypes : [];
      return types.map((type): AuthMethod => {
        if (type === 'AUTHENTICATION_METHOD_TYPE_PASSWORD') return 'password';
        if (type === 'AUTHENTICATION_METHOD_TYPE_PASSKEY') return 'passkey';
        if (type === 'AUTHENTICATION_METHOD_TYPE_TOTP') return 'totp';
        if (type === 'AUTHENTICATION_METHOD_TYPE_U2F' || type === 'AUTHENTICATION_METHOD_TYPE_OTP_SMS' || type === 'AUTHENTICATION_METHOD_TYPE_OTP_EMAIL') {
          return 'second-other';
        }
        return 'other';
      });
    },
    async registerTotp(userId) {
      const started = await call('POST', `${user(userId)}/totp`, {});
      return { uri: text(started.uri, 'TOTP URI'), secret: text(started.secret, 'TOTP secret') };
    },
    async verifyTotp(userId, code) {
      await call('POST', `${user(userId)}/totp/verify`, { code });
    },
    async registerPasskey(userId, domain) {
      const link = record((await call('POST', `${user(userId)}/passkeys/registration_link`, { returnCode: {} })).code);
      const started = await call('POST', `${user(userId)}/passkeys`, {
        code: { id: text(link.id, 'registration code id'), code: text(link.code, 'registration code') },
        authenticator: 'PASSKEY_AUTHENTICATOR_UNSPECIFIED',
        domain,
      });
      return { passkeyId: text(started.passkeyId, 'passkey id'), options: record(started.publicKeyCredentialCreationOptions) };
    },
    async verifyPasskey(userId, passkeyId, credential, name) {
      await call('POST', `${user(userId)}/passkeys/${encodeURIComponent(passkeyId)}`, { publicKeyCredential: credential, passkeyName: name });
    },
    async findUserByLoginName(loginName) {
      const found = await call('POST', '/v2/users', {
        query: { limit: 2 },
        queries: [{ loginNameQuery: { loginName, method: 'TEXT_QUERY_METHOD_EQUALS_IGNORE_CASE' } }],
      });
      const result = Array.isArray(found.result) ? found.result.map(record) : [];
      // Exactly one match, or nobody: a login name is unique in an instance.
      return result.length === 1 && typeof result[0]?.userId === 'string' ? result[0].userId : undefined;
    },
    async sendPasswordReset(userId, urlTemplate) {
      await call('POST', `${user(userId)}/password_reset`, { sendLink: { notificationType: 'NOTIFICATION_TYPE_Email', urlTemplate } });
    },
    async setPassword(userId, code, password) {
      await call('POST', `${user(userId)}/password`, { newPassword: { password, changeRequired: false }, verificationCode: code });
    },
    async addHuman(person) {
      const created = await call('POST', '/v2/users/human', {
        username: person.email,
        ...(person.organizationId === undefined ? {} : { organization: { orgId: person.organizationId } }),
        profile: { givenName: person.givenName, familyName: person.familyName },
        email: { email: person.email, sendCode: {} },
        password: { password: person.password, changeRequired: false },
      });
      return text(created.userId, 'user id');
    },
  };
}

async function sessionUser(
  call: (method: 'GET', path: string) => Promise<Record<string, unknown>>,
  sessionId: string,
): Promise<{ userId: string; organizationId: string }> {
  const found = record((await call('GET', `/v2/sessions/${encodeURIComponent(sessionId)}`)).session);
  const user = record(record(found.factors).user);
  return { userId: text(user.id, 'user id'), organizationId: text(user.organizationId, 'organization id') };
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '') throw new ZitadelError(502, undefined, `Zitadel returned no ${what}`);
  return value;
}
