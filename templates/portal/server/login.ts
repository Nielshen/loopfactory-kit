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
 * policy is met. The steps of one flow run one at a time, so a step cannot
 * prove something for one account while another step switches to another.
 */
import { LoginFailure, type LoginOptions, type Registration, type Started, type Step, type WebAuthnJson } from '../src/login/contract';
import { memoryStore, type Store } from './store';
import { ZitadelError, type AuthMethod, type LoginSettings, type SessionTokens, type Zitadel } from './zitadel';

export interface Flow {
  readonly authRequest: string;
  /** The policy in force: the instance's, then the account's organization's. */
  settings: LoginSettings;
  readonly instanceSettings: LoginSettings;
  loginName?: string;
  userId?: string;
  /** False when the login name matched nobody: every check then fails alike. */
  known: boolean;
  session?: SessionTokens;
  methods: readonly AuthMethod[];
  first?: 'password' | 'passkey';
  second: boolean;
  /** The account's email is verified: only then may a new factor be added. */
  emailVerified: boolean;
  passkeyOffered: boolean;
  /** The setup the last step offered; only that setup may start. */
  offer?: 'totp-setup' | 'passkey-setup';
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
  /** The only OIDC client whose auth requests these screens finish. */
  readonly clientId: string;
  /** Remembers recent reset requests per login name (one a minute). */
  readonly resets?: Store<true>;
  /** Wrong second-factor codes per account, across flows (15 minutes). */
  readonly codeFailures?: Store<number>;
  /** Offer a passkey after a password sign-in, once per account (default on). */
  readonly offerPasskey?: boolean;
  /** Accounts offered a passkey lately (30 days), so the offer does not nag. */
  readonly passkeyOffers?: Store<true>;
}

/** Wrong guesses one flow allows before it ends; Zitadel's lockout policy counts too. */
export const MAX_FAILURES = 5;
/** Wrong codes one account allows in 15 minutes, across flows: a new flow does not reset them. */
export const MAX_CODE_FAILURES = 10;

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function loginFlows(deps: LoginDeps) {
  const { zitadel, flows } = deps;
  const domain = new URL(deps.origin).hostname;
  const resets = deps.resets ?? memoryStore<true>(60_000);
  const codeFailures = deps.codeFailures ?? memoryStore<number>(15 * 60_000);
  const passkeyOffers = deps.passkeyOffers ?? memoryStore<true>(30 * 24 * 60 * 60_000);
  const codeBlocked = (userId: string | undefined): boolean => userId !== undefined && (codeFailures.get(userId) ?? 0) >= MAX_CODE_FAILURES;
  const codeFailed = (userId: string | undefined): void => {
    if (userId !== undefined) codeFailures.set(userId, (codeFailures.get(userId) ?? 0) + 1);
  };
  const codeSucceeded = (userId: string | undefined): void => {
    const count = userId === undefined ? undefined : codeFailures.get(userId);
    if (userId !== undefined && count !== undefined) codeFailures.set(userId, Math.max(0, count - 1));
  };
  /** The running step of each flow; the next waits for it. */
  const running = new Map<string, Promise<unknown>>();

  /** Runs a flow's steps one after another, never interleaved. */
  const serial = <A extends unknown[], T>(step: (id: string | undefined, ...args: A) => Promise<T>) => {
    return (id: string | undefined, ...args: A): Promise<T> => {
      if (id === undefined) return step(id, ...args);
      const before = running.get(id) ?? Promise.resolve();
      const result = before.catch(() => undefined).then(() => step(id, ...args));
      const settled = result.catch(() => undefined);
      running.set(id, settled);
      void settled.then(() => {
        if (running.get(id) === settled) running.delete(id);
      });
      return result;
    };
  };

  /** After an await: the flow still belongs to the same account, else this step is void. */
  const same = (flow: Flow, userId: string | undefined, sessionId: string | undefined): void => {
    if (flow.userId !== userId || flow.session?.sessionId !== sessionId) throw new LoginFailure('expired');
  };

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
    flow.offer = undefined;
    if (flow.first === 'password' && !flow.second) {
      if (flow.methods.includes('totp')) return { kind: 'totp' };
      if (hasSecondFactor(flow.methods)) throw new LoginFailure('method-unsupported');
      if (flow.settings.forceMfa) {
        // An account with a passkey proves itself with it, never with a TOTP a password alone could add.
        if (flow.methods.includes('passkey') && flow.settings.passkeysAllowed) {
          return { kind: 'passkey', loginName: flow.loginName ?? '', password: false };
        }
        if (hasStrongFactor(flow.methods) || !flow.settings.totpAllowed) throw new LoginFailure('method-unsupported');
        if (!flow.emailVerified) throw new LoginFailure('email-unverified');
        flow.offer = 'totp-setup';
        return { kind: 'totp-setup', required: true };
      }
    }
    if (!satisfied(flow)) throw new LoginFailure('expired');
    // A passkey is offered after a password sign-in, only to an account whose
    // email is verified: a sign-up for someone else's address gets no factor.
    if (
      deps.offerPasskey !== false &&
      flow.first === 'password' &&
      flow.emailVerified &&
      !flow.passkeyOffered &&
      flow.userId !== undefined &&
      passkeyOffers.get(flow.userId) === undefined &&
      flow.settings.passkeysAllowed &&
      !flow.methods.includes('passkey')
    ) {
      flow.passkeyOffered = true;
      passkeyOffers.set(flow.userId, true);
      flow.offer = 'passkey-setup';
      return { kind: 'passkey-setup' };
    }
    const session = flow.session;
    if (session === undefined) throw new LoginFailure('expired');
    // The flow ends here whatever happens: a proven sign-in never lingers to set something up.
    flows.delete(id);
    let redirect: string;
    try {
      redirect = await zitadel.finishAuthRequest(flow.authRequest, session);
    } catch (error) {
      // Finished elsewhere or gone: start again.
      if (error instanceof ZitadelError && error.status < 500) throw new LoginFailure('expired');
      throw error;
    }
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

  const steps = {
    async start(newId: string, authRequest: unknown): Promise<Started> {
      if (typeof authRequest !== 'string' || !ID.test(authRequest)) throw new LoginFailure('invalid');
      const request = await zitadel.authRequest(authRequest).catch((error: unknown) => {
        throw notFound(error) ? new LoginFailure('expired') : error;
      });
      // These screens serve the console's client only.
      if (request.clientId !== deps.clientId) throw new LoginFailure('expired');
      const settings = await zitadel.loginSettings();
      // Sign-up follows the policy of the organization it goes into.
      const signup = deps.signupOrganization === undefined ? settings : await zitadel.loginSettings(deps.signupOrganization);
      flows.set(newId, { authRequest: request.id, settings, instanceSettings: settings, known: false, methods: [], second: false, emailVerified: false, passkeyOffered: false, totpPending: false, failures: 0 });
      return {
        options: { ...publicOptions(settings), allowRegister: signup.allowRegister && signup.allowUsernamePassword },
        step: { kind: 'loginname', ...(request.loginHint === undefined ? {} : { loginHint: request.loginHint }) },
        register: request.prompt.includes('PROMPT_CREATE') && signup.allowRegister && signup.allowUsernamePassword,
      };
    },

    async loginName(id: string | undefined, loginName: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof loginName !== 'string' || loginName.trim() === '' || loginName.length > 200) throw new LoginFailure('invalid');
      const name = loginName.trim();
      // A new name starts over: nothing proven for the last one carries over.
      Object.assign(flow, {
        loginName: name,
        userId: undefined,
        session: undefined,
        settings: flow.instanceSettings,
        known: false,
        methods: [],
        first: undefined,
        second: false,
        emailVerified: false,
        passkeyOffered: false,
        offer: undefined,
        totpPending: false,
        passkeyPending: undefined,
      });
      try {
        const created = await zitadel.createSession(name);
        const methods = await zitadel.authMethods(created.userId);
        // The account's organization may be stricter than the instance (forced MFA).
        const settings = await zitadel.loginSettings(created.organizationId);
        const emailVerified = await zitadel.emailVerified(created.userId);
        // All at once, after every await.
        Object.assign(flow, { userId: created.userId, session: { sessionId: created.sessionId, sessionToken: created.sessionToken }, methods, settings, emailVerified, known: true });
      } catch (error) {
        // Unknown, locked or deactivated: all look the same from here.
        if (!refused(error)) throw error;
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
      const { userId } = flow;
      const { sessionId } = flow.session;
      let checked: SessionTokens;
      try {
        checked = await zitadel.checkPassword(sessionId, password);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      same(flow, userId, sessionId);
      flow.session = checked;
      flow.first = 'password';
      return next(flowIdOf(id), flow);
    },

    async passkeyOptions(id: string | undefined): Promise<WebAuthnJson> {
      const flow = flowOf(id);
      if (!flow.known || !flow.settings.passkeysAllowed) throw new LoginFailure('method-unsupported');
      const { userId } = flow;
      const { sessionId } = sessionOf(flow);
      const challenged = await zitadel.passkeyChallenge(sessionId, domain);
      same(flow, userId, sessionId);
      flow.session = { sessionId: challenged.sessionId, sessionToken: challenged.sessionToken };
      return challenged.options;
    },

    async passkey(id: string | undefined, credential: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof credential !== 'object' || credential === null) throw new LoginFailure('invalid');
      const { userId } = flow;
      const { sessionId } = sessionOf(flow);
      let checked: SessionTokens;
      try {
        checked = await zitadel.checkPasskey(sessionId, credential);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      same(flow, userId, sessionId);
      flow.session = checked;
      flow.first = 'passkey';
      return next(flowIdOf(id), flow);
    },

    async totp(id: string | undefined, code: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (!isCode(code)) throw new LoginFailure('invalid');
      if (flow.first !== 'password' || !flow.methods.includes('totp')) throw new LoginFailure('expired');
      const { userId } = flow;
      const { sessionId } = sessionOf(flow);
      // Too many wrong codes for this account lately: refused without asking Zitadel.
      if (codeBlocked(userId)) throw failed(flowIdOf(id), flow);
      // Counted before the call, so parallel flows cannot all pass the limit at once.
      codeFailed(userId);
      let checked: SessionTokens;
      try {
        checked = await zitadel.checkTotp(sessionId, code);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      codeSucceeded(userId);
      same(flow, userId, sessionId);
      flow.session = checked;
      flow.second = true;
      return next(flowIdOf(id), flow);
    },

    async totpSetup(id: string | undefined): Promise<{ uri: string; secret: string }> {
      const flow = flowOf(id);
      // Only after the password, and only for an account without any second
      // factor: otherwise a password alone could replace the second factor.
      if (flow.offer !== 'totp-setup' || flow.first !== 'password' || flow.second || !flow.emailVerified || hasStrongFactor(flow.methods) || !flow.settings.totpAllowed) {
        throw new LoginFailure('expired');
      }
      const userId = userOf(flow);
      const sessionId = flow.session?.sessionId;
      const started = await zitadel.registerTotp(userId);
      same(flow, userId, sessionId);
      flow.totpPending = true;
      return started;
    },

    async totpVerify(id: string | undefined, code: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (!isCode(code)) throw new LoginFailure('invalid');
      if (!flow.totpPending) throw new LoginFailure('expired');
      const userId = userOf(flow);
      const sessionId = flow.session?.sessionId;
      try {
        await zitadel.verifyTotp(userId, code);
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      same(flow, userId, sessionId);
      flow.totpPending = false;
      flow.methods = [...flow.methods, 'totp'];
      // The person just proved the new factor; the session's TOTP check follows on the next sign-in.
      flow.second = true;
      return next(flowIdOf(id), flow);
    },

    async passkeySetupOptions(id: string | undefined): Promise<WebAuthnJson> {
      const flow = flowOf(id);
      if (flow.offer !== 'passkey-setup' || !flow.emailVerified || !satisfied(flow) || !flow.settings.passkeysAllowed) throw new LoginFailure('expired');
      const userId = userOf(flow);
      const sessionId = flow.session?.sessionId;
      const started = await zitadel.registerPasskey(userId, domain);
      same(flow, userId, sessionId);
      flow.passkeyPending = started.passkeyId;
      return started.options;
    },

    async passkeySetup(id: string | undefined, credential: unknown): Promise<Step> {
      const flow = flowOf(id);
      if (typeof credential !== 'object' || credential === null) throw new LoginFailure('invalid');
      if (flow.offer !== 'passkey-setup' || flow.passkeyPending === undefined || !satisfied(flow)) throw new LoginFailure('expired');
      const userId = userOf(flow);
      const sessionId = flow.session?.sessionId;
      try {
        await zitadel.verifyPasskey(userId, flow.passkeyPending, credential, 'Passkey');
      } catch (error) {
        if (refused(error)) throw failed(flowIdOf(id), flow);
        throw error;
      }
      same(flow, userId, sessionId);
      flow.passkeyPending = undefined;
      flow.methods = [...flow.methods, 'passkey'];
      return next(flowIdOf(id), flow);
    },

    async skip(id: string | undefined): Promise<Step> {
      const flow = flowOf(id);
      // Only the optional passkey offer can be skipped, never a required step.
      if (flow.offer !== 'passkey-setup' || !satisfied(flow)) throw new LoginFailure('expired');
      flow.passkeyOffered = true;
      return next(flowIdOf(id), flow);
    },

    async register(id: string | undefined, input: unknown): Promise<Step> {
      const flow = flowOf(id);
      // The policy of the organization sign-ups go into, else the instance's.
      const settings = deps.signupOrganization === undefined ? flow.instanceSettings : await zitadel.loginSettings(deps.signupOrganization);
      if (!settings.allowRegister) throw new LoginFailure('register-off');
      // Sign-up sets a password; where passwords are off it would make an account nobody can use.
      if (!settings.allowUsernamePassword) throw new LoginFailure('method-unsupported');
      const person = registration(input);
      try {
        await zitadel.addHuman({ ...person, organizationId: deps.signupOrganization });
      } catch (error) {
        if (error instanceof ZitadelError && error.code === 3) throw new LoginFailure('password-policy');
        if (error instanceof ZitadelError && error.status < 500) throw new LoginFailure('register-failed');
        throw error;
      }
      // No sign-in yet: the address may be someone else's. The person
      // confirms it from the email and then signs in like everyone.
      flows.delete(flowIdOf(id));
      return { kind: 'registered', email: person.email };
    },

    async requestReset(loginName: unknown): Promise<void> {
      if (typeof loginName !== 'string' || loginName.trim() === '' || loginName.length > 200) throw new LoginFailure('invalid');
      const name = loginName.trim();
      const settings = await zitadel.loginSettings();
      if (!settings.allowUsernamePassword || settings.hidePasswordReset) throw new LoginFailure('method-unsupported');
      // One email a minute per name: the same answer, no flood of mails.
      const key = name.toLowerCase();
      if (resets.get(key) !== undefined) return;
      resets.set(key, true);
      const userId = await zitadel.findUserByLoginName(name);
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

  return {
    start: steps.start,
    loginName: serial(steps.loginName),
    password: serial(steps.password),
    passkeyOptions: serial(steps.passkeyOptions),
    passkey: serial(steps.passkey),
    totp: serial(steps.totp),
    totpSetup: serial(steps.totpSetup),
    totpVerify: serial(steps.totpVerify),
    passkeySetupOptions: serial(steps.passkeySetupOptions),
    passkeySetup: serial(steps.passkeySetup),
    skip: serial(steps.skip),
    register: serial(steps.register),
    requestReset: steps.requestReset,
    confirmReset: steps.confirmReset,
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

/** Any factor stronger than a password: a password alone must never add a factor next to one. */
function hasStrongFactor(methods: readonly AuthMethod[]): boolean {
  return hasSecondFactor(methods) || methods.includes('passkey');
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
