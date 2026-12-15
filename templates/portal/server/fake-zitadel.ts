/**
 * A Zitadel in memory for the tests: accounts with a password, TOTP or a
 * passkey, sessions whose token changes on every check, and a record of
 * every call. Codes: TOTP `123456`, reset `R-1`, passkey assertion `{ ok: true }`.
 */
import { ZitadelError, type AuthMethod, type LoginSettings, type NewPerson, type SessionTokens, type Zitadel } from './zitadel';

export interface FakeAccount {
  readonly id: string;
  readonly loginName: string;
  readonly organizationId?: string;
  /** Verified unless false. */
  emailVerified?: boolean;
  password?: string;
  methods: AuthMethod[];
}

export function fakeZitadel(
  options: { settings?: Partial<LoginSettings>; orgSettings?: Record<string, Partial<LoginSettings>>; accounts?: FakeAccount[]; prompt?: string[]; clientId?: string } = {},
) {
  const settings: LoginSettings = {
    allowUsernamePassword: true,
    allowRegister: false,
    forceMfa: false,
    passkeysAllowed: true,
    hidePasswordReset: false,
    totpAllowed: true,
    ...options.settings,
  };
  const accounts = new Map((options.accounts ?? []).map((a) => [a.id, a]));
  const sessions = new Map<string, { userId: string; version: number }>();
  const calls: { name: string; args: unknown[] }[] = [];
  const finished: { authRequest: string; session: SessionTokens }[] = [];
  const resets: { userId: string; template: string }[] = [];
  let counter = 0;
  const refused = () => new ZitadelError(400, 3, 'refused');
  const missing = () => new ZitadelError(404, 5, 'not found');
  const bump = (sessionId: string): SessionTokens => {
    const s = sessions.get(sessionId);
    if (s === undefined) throw missing();
    s.version += 1;
    return { sessionId, sessionToken: `token-${sessionId}-${s.version}` };
  };
  const account = (userId: string) => {
    const found = accounts.get(userId);
    if (found === undefined) throw missing();
    return found;
  };
  const userOf = (sessionId: string) => account(sessions.get(sessionId)?.userId ?? '');
  const log = (name: string, ...args: unknown[]) => calls.push({ name, args });
  const open = (userId: string): SessionTokens => {
    const sessionId = `s${++counter}`;
    sessions.set(sessionId, { userId, version: 0 });
    return bump(sessionId);
  };

  const api: Zitadel = {
    async loginSettings(organizationId) {
      log('loginSettings', organizationId);
      return organizationId !== undefined && options.orgSettings?.[organizationId] !== undefined ? { ...settings, ...options.orgSettings[organizationId] } : settings;
    },
    async authRequest(id) {
      log('authRequest', id);
      if (!id.startsWith('V2_')) throw missing();
      return { id, clientId: id.startsWith('V2_other') ? 'another-app' : (options.clientId ?? 'console'), prompt: options.prompt ?? [] };
    },
    async finishAuthRequest(authRequest, session) {
      log('finishAuthRequest', authRequest, session);
      finished.push({ authRequest, session });
      return `http://localhost:5173/auth/callback?code=C-${authRequest}&state=x`;
    },
    async createSession(loginName) {
      log('createSession', loginName);
      const found = [...accounts.values()].find((a) => a.loginName === loginName);
      if (found === undefined) throw missing();
      return { ...open(found.id), userId: found.id, organizationId: found.organizationId ?? 'org-default' };
    },
    async emailVerified(userId) {
      return account(userId).emailVerified !== false;
    },
    async checkPassword(sessionId, password) {
      log('checkPassword', sessionId);
      if (userOf(sessionId).password !== password) throw refused();
      return bump(sessionId);
    },
    async checkTotp(sessionId, code) {
      log('checkTotp', sessionId, code);
      if (!userOf(sessionId).methods.includes('totp') || code !== '123456') throw refused();
      return bump(sessionId);
    },
    async passkeyChallenge(sessionId, domain) {
      log('passkeyChallenge', sessionId, domain);
      return { ...bump(sessionId), options: { publicKey: { challenge: 'Y2hhbGxlbmdl', rpId: domain } } };
    },
    async checkPasskey(sessionId, assertion) {
      log('checkPasskey', sessionId);
      if (!userOf(sessionId).methods.includes('passkey') || (assertion as { ok?: boolean }).ok !== true) throw refused();
      return bump(sessionId);
    },
    async authMethods(userId) {
      return account(userId).methods;
    },
    async registerTotp(userId) {
      log('registerTotp', userId);
      account(userId);
      return { uri: 'otpauth://totp/Loopfactory:a?secret=ABCDEFGH', secret: 'ABCDEFGH' };
    },
    async verifyTotp(userId, code) {
      log('verifyTotp', userId, code);
      if (code !== '123456') throw refused();
      account(userId).methods.push('totp');
    },
    async registerPasskey(userId, domain) {
      log('registerPasskey', userId, domain);
      account(userId);
      return { passkeyId: 'pk1', options: { publicKey: { challenge: 'Y2hhbGxlbmdl', user: { id: 'dXNlcg' } } } };
    },
    async verifyPasskey(userId, passkeyId, credential, name) {
      log('verifyPasskey', userId, passkeyId, name);
      if ((credential as { ok?: boolean }).ok !== true) throw refused();
      account(userId).methods.push('passkey');
    },
    async findUserByLoginName(loginName) {
      log('findUserByLoginName', loginName);
      return [...accounts.values()].find((a) => a.loginName === loginName)?.id;
    },
    async sendPasswordReset(userId, template) {
      log('sendPasswordReset', userId);
      resets.push({ userId, template });
    },
    async setPassword(userId, code, password) {
      log('setPassword', userId);
      if (code !== 'R-1') throw new ZitadelError(400, 9, 'wrong code');
      if (password.length < 12) throw new ZitadelError(400, 3, 'too short');
      account(userId).password = password;
    },
    async addHuman(person: NewPerson) {
      log('addHuman', person.email);
      if ([...accounts.values()].some((a) => a.loginName === person.email)) throw new ZitadelError(409, 6, 'exists');
      if (person.password.length < 12) throw new ZitadelError(400, 3, 'too short');
      const id = `u${++counter}`;
      accounts.set(id, { id, loginName: person.email, password: person.password, methods: ['password'], emailVerified: false });
      return id;
    },
  };
  return { api, calls, finished, resets, accounts, called: (name: string) => calls.filter((c) => c.name === name) };
}
