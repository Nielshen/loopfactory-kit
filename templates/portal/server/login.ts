/**
 * The login flows on Zitadel's Session API v2, modelled on Zitadel's own
 * Login V2: a login name, then a password or a passkey, then TOTP where the
 * account has it or the policy forces a second factor; sign-up and password
 * reset beside them. One flow belongs to one OIDC auth request and lives on
 * the server; the browser holds only its opaque id.
 *
 * The service user may act on any account, so every step checks here what
 * the person has already proven: a second factor is set up only after the
 * password and only when the account has none, a passkey is added only by
 * a fully signed-in person, and the auth request is finished only when the
 * policy is met.
 */
import { LoginFailure, type LoginOptions, type Registration, type Started, type Step, type WebAuthnJson } from '../src/login/contract';
import type { Store } from './store';
import { ZitadelError, type AuthMethod, type LoginSettings, type SessionTokens, type Zitadel } from './zitadel';

export interface Flow {
  readonly authRequest: string;
  readonly settings: LoginSettings;
  loginName?: string;
  userId?: string;
  /** False when the login name matched nobody: every check then fails alike. */
  known: boolean;
  session?: SessionTokens;
  methods: readonly AuthMethod[];
  first?: 'password' | 'passkey';
  second: boolean;
  /** Signed up in this flow: offered a passkey once. */
  registered: boolean;
  passkeyOffered: boolean;
  /** A started TOTP registration, verified next. */
  totpPending: boolean;
  /** A started passkey registration. */
  passkeyPending?: string;
  failures: number;
}

export interface LoginDeps {
  readonly zitadel: Zitadel;
  readonly flows: Store<Flow>;
  /** The console's origin; its host is the passkeys' relying party. */
  readonly origin: string;
  /** The organization sign-ups go into; the instance's default when unset. */
  readonly signupOrganization?: string | undefined;
}

/** Wrong guesses one flow allows before it ends; Zitadel's lockout policy counts too. */
export const MAX_FAILURES = 5;

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function loginFlows(deps: LoginDeps) {
  const { zitadel, flows } = deps;
  const domain = new URL(deps.origin).hostname;

  const flowOf = (id: string | undefined): Flow => {
    const flow = id === undefined ? undefined : flows.get(id);
    if (flow === undefined) throw new LoginFailure('expired');
    return flow;
  };

  /** A wrong answer: counted, and the flow ends after too many. */
  const failed = (id: string, flow: Flow): LoginFailure => {
    flow.failures += 1;
    if (flow.failures >= MAX_FAILURES) flows.delete(id);
    return new LoginFailure('failed');
  };

  const satisfied = (flow: Flow): boolean => {
    if (flow.first === 'passkey') return true;
    if (flow.first !== 'password') return false;
    if (flow.second) return true;
    return !hasSecondFactor(flow.methods) && !flow.settings.forceMfa;
  };

  const next = async (id: string, flow: Flow): Promise<Step> => {
    if (flow.first === 'password' && !flow.second) {
      if (flow.methods.includes('totp')) return { kind: 'totp' };
      if (hasSecondFactor(flow.methods)) throw new LoginFailure('method-unsupported');
      if (flow.settings.forceMfa) {
        if (!flow.settings.totpAllowed) throw new LoginFailure('method-unsupported');
        return { kind: 'totp-setup', required: true };
      }
    }
    if (!satisfied(flow)) throw new LoginFailure('expired');
    if (flow.registered && !flow.passkeyOffered && flow.settings.passkeysAllowed && !flow.methods.includes('passkey')) {
      flow.passkeyOffered = true;
      return { kind: 'passkey-setup' };
    }
    const session = flow.session;
    if (session === undefined) throw new LoginFailure('expired');
    const redirect = await zitadel.finishAuthRequest(flow.authRequest, session);
    flows.delete(id);
    return { kind: 'done', redirect };
  };

  const sessionOf = (flow: Flow): SessionTokens => {
    if (flow.session === undefined) throw new LoginFailure('expired');
    return flow.session;
  };

  const userOf = (flow: Flow): string => {
    if (flow.userId === undefined) throw new LoginFailure('expired');
    return flow.userId;
  };

  return {
    async start(newId: string, authRequest: unknown): Promise<Started> {
      if (typeof authRequest !== 'string' || !ID.test(authRequest)) throw new LoginFailure('invalid');
      const request = await zitadel.authRequest(authRequest).catch((error: unknown) => {
        throw notFound(error) ? new LoginFailure('expired') : error;
      });
      const settings = await zitadel.loginSettings();
      flows.set(newId, { authRequest: request.id, settings, known: false, methods: [], second: false, registered: false, passkeyOffered: false, totpPending: false, failures: 0 });
      return {
        options: publicOptions(settings),
        step: { kind: 'loginname', ...(request.loginHint === undefined ? {} : { loginHint: request.loginHint }) },
        register: request.prompt.includes('PROMPT_CREATE') && settings.allowRegister,
      };
    },

    async loginName(id: string | undefined, loginName: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof loginName !== 'string' || loginName.trim() === '' || loginName.length > 200) throw new LoginFailure('invalid');
      const name = loginName.trim();
      // A new name starts over: nothing proven for the last one carries over.
      Object.assign(flow, { loginName: name, userId: undefined, session: undefined, known: false, methods: [], first: undefined, second: false, totpPending: false, passkeyPending: undefined });
      try {
        const created = await zitadel.createSession(name);
        flow.userId = created.userId;
        flow.session = { sessionId: created.sessionId, sessionToken: created.sessionToken };
        flow.methods = await zitadel.authMethods(created.userId);
        flow.known = true;
      } catch (error) {
        if (!notFound(error)) throw error;
      }
      const passkey = flow.known && flow.settings.passkeysAllowed && flow.methods.includes('passkey');
      const password = flow.settings.allowUsernamePassword && (!flow.known || flow.methods.includes('password'));
      if (passkey) return { kind: 'passkey', loginName: name, password };
      if (!password) throw new LoginFailure('method-unsupported');
      return { kind: 'password', loginName: name, passkey: false };
    },

    async password(id: string | undefined, password: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof password !== 'string' || password === '' || password.length > 1000) throw new LoginFailure('invalid');
      if (!flow.settings.allowUsernamePassword) throw new LoginFailure('method-unsupported');
      if (!flow.known || flow.session === undefined) throw failed(flowIdOf(id), flow);
      try {
        flow.session = await zitadel.checkPassword(flow.session.sessionId, password);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      flow.first = 'password';
      return next(flowIdOf(id), flow);
    },

    async passkeyOptions(id: string | undefined): Promise<WebAuthnJson> {
      const flow = flowOf(id);
      if (!flow.known || !flow.settings.passkeysAllowed) throw new LoginFailure('method-unsupported');
      const challenged = await zitadel.passkeyChallenge(sessionOf(flow).sessionId, domain);
      flow.session = { sessionId: challenged.sessionId, sessionToken: challenged.sessionToken };
      return challenged.options;
    },

    async passkey(id: string | undefined, credential: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof credential !== 'object' || credential === null) throw new LoginFailure('invalid');
      try {
        flow.session = await zitadel.checkPasskey(sessionOf(flow).sessionId, credential);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      flow.first = 'passkey';
      return next(flowIdOf(id), flow);
    },

    async totp(id: string | undefined, code: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (!isCode(code)) throw new LoginFailure('invalid');
      if (flow.first !== 'password' || !flow.methods.includes('totp')) throw new LoginFailure('expired');
      try {
        flow.session = await zitadel.checkTotp(sessionOf(flow).sessionId, code);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      flow.second = true;
      return next(flowIdOf(id), flow);
    },

    async totpSetup(id: string | undefined): Promise<{ uri: string; secret: string }> {
      const flow = flowOf(id);
      // Only after the password, and only for an account without any second
      // factor: otherwise a password alone could replace the second factor.
      if (flow.first !== 'password' || flow.second || hasSecondFactor(flow.methods) || !flow.settings.totpAllowed) {
        throw new LoginFailure('expired');
      }
      const started = await zitadel.registerTotp(userOf(flow));
      flow.totpPending = true;
      return started;
    },

    async totpVerify(id: string | undefined, code: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (!isCode(code)) throw new LoginFailure('invalid');
      if (!flow.totpPending) throw new LoginFailure('expired');
      try {
        await zitadel.verifyTotp(userOf(flow), code);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      flow.totpPending = false;
      flow.methods = [...flow.methods, 'totp'];
      // The person just proved the new factor; the session's TOTP check follows on the next sign-in.
      flow.second = true;
      return next(flowIdOf(id), flow);
    },

    async passkeySetupOptions(id: string | undefined): Promise<WebAuthnJson> {
      const flow = flowOf(id);
      if (!satisfied(flow) || !flow.settings.passkeysAllowed) throw new LoginFailure('expired');
      const started = await zitadel.registerPasskey(userOf(flow), domain);
      flow.passkeyPending = started.passkeyId;
      return started.options;
    },

    async passkeySetup(id: string | undefined, credential: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof credential !== 'object' || credential === null) throw new LoginFailure('invalid');
      if (flow.passkeyPending === undefined || !satisfied(flow)) throw new LoginFailure('expired');
      try {
        await zitadel.verifyPasskey(userOf(flow), flow.passkeyPending, credential, 'Passkey');
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      flow.passkeyPending = undefined;
      flow.methods = [...flow.methods, 'passkey'];
      return next(flowIdOf(id), flow);
    },

    async skip(id: string | undefined): Promise<Step> {
      const flow = flowOf(id);
      // Only the optional passkey offer can be skipped, never a required step.
      if (!satisfied(flow)) throw new LoginFailure('expired');
      flow.passkeyOffered = true;
      return next(flowIdOf(id), flow);
    },

    async register(id: string | undefined, input: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (!flow.settings.allowRegister) throw new LoginFailure('register-off');
      const person = registration(input);
      let userId: string;
      try {
        userId = await zitadel.addHuman({ ...person, organizationId: deps.signupOrganization });
      } catch (error) {
        if (error instanceof ZitadelError && error.code === 3) throw new LoginFailure('password-policy');
        if (error instanceof ZitadelError && error.status < 500) throw new LoginFailure('register-failed');
        throw error;
      }
      const session = await zitadel.createSessionForUser(userId);
      flow.session = await zitadel.checkPassword(session.sessionId, person.password);
      Object.assign(flow, { loginName: person.email, userId, known: true, methods: ['password'], first: 'password', second: false, registered: true });
      return next(flowIdOf(id), flow);
    },

    async requestReset(loginName: unknown): Promise<void> {
      if (typeof loginName !== 'string' || loginName.trim() === '' || loginName.length > 200) throw new LoginFailure('invalid');
      const userId = await zitadel.findUserByLoginName(loginName.trim());
      if (userId === undefined) return;
      const template = `${deps.origin}/login?reset=1&user={{.UserID}}&code={{.Code}}`;
      await zitadel.sendPasswordReset(userId, template).catch((error: unknown) => {
        // The same answer as for an unknown name; only an outage surfaces.
        if (!(error instanceof ZitadelError) || error.status >= 500) throw error;
      });
    },

    async confirmReset(userId: unknown, code: unknown, password: unknown): Promise<void> {
      if (typeof userId !== 'string' || !ID.test(userId)) throw new LoginFailure('invalid');
      if (typeof code !== 'string' || code === '' || code.length > 100) throw new LoginFailure('invalid');
      if (typeof password !== 'string' || password === '' || password.length > 1000) throw new LoginFailure('invalid');
      try {
        await zitadel.setPassword(userId, code, password);
      } catch (error) {
        if (error instanceof ZitadelError && error.code === 3) throw new LoginFailure('password-policy');
        if (error instanceof ZitadelError && error.status < 500) throw new LoginFailure('failed');
        throw error;
      }
    },
  };
}

export type LoginFlows = ReturnType<typeof loginFlows>;

function flowIdOf(id: string | undefined): string {
  if (id === undefined) throw new LoginFailure('expired');
  return id;
}

function hasSecondFactor(methods: readonly AuthMethod[]): boolean {
  return methods.includes('totp') || methods.includes('second-other');
}

function publicOptions(settings: LoginSettings): LoginOptions {
  return {
    allowPassword: settings.allowUsernamePassword,
    allowRegister: settings.allowRegister,
    passkeys: settings.passkeysAllowed,
    passwordReset: settings.allowUsernamePassword && !settings.hidePasswordReset,
  };
}

function isCode(code: unknown): code is string {
  return typeof code === 'string' && /^\d{6,8}$/.test(code);
}

function registration(input: unknown): Registration {
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const field = (key: keyof Registration, max: number): string => {
    const raw = value[key];
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > max) throw new LoginFailure('invalid');
    return key === 'password' ? raw : raw.trim();
  };
  const person = { givenName: field('givenName', 200), familyName: field('familyName', 200), email: field('email', 200), password: field('password', 1000) };
  if (!EMAIL.test(person.email)) throw new LoginFailure('invalid');
  return person;
}

/** Zitadel found no such user (or auth request). */
function notFound(error: unknown): boolean {
  return error instanceof ZitadelError && (error.status === 404 || error.code === 5);
}

/** Zitadel refused a check: a wrong password, code or passkey. Outages are not refusals. */
function refused(error: unknown): boolean {
  return error instanceof ZitadelError && error.status >= 400 && error.status < 500;
}
