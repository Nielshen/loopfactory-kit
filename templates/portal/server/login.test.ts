import { describe, expect, test } from 'bun:test';
import { LoginFailure, type LoginError } from '../src/login/contract';
import { fakeZitadel, type FakeAccount } from './fake-zitadel';
import { loginFlows, MAX_CODE_FAILURES, MAX_FAILURES, type Flow } from './login';
import { memoryStore } from './store';
import { ZitadelError, type AuthMethod, type LoginSettings } from './zitadel';

// The login flows against a Zitadel in memory: each step moves on only with
// what the person proved, and nothing a password alone may not do happens.

const ANNA: FakeAccount = { id: 'u-anna', loginName: 'anna@example.test', password: 'correct horse battery', methods: ['password'] };
const BEN: FakeAccount = { id: 'u-ben', loginName: 'ben@example.test', password: 'ben password 123', methods: ['password', 'totp'] };
const CARA: FakeAccount = { id: 'u-cara', loginName: 'cara@example.test', methods: ['passkey'] };
const DORA: FakeAccount = { id: 'u-dora', loginName: 'dora@example.test', password: 'dora password 123', methods: ['password', 'second-other'] };

function setup(settings: Partial<LoginSettings> = {}, accounts: FakeAccount[] = [ANNA, BEN, CARA, DORA], offerPasskey = false) {
  const fake = fakeZitadel({ settings, accounts: accounts.map((a) => ({ ...a, methods: [...a.methods] })) });
  const flows = memoryStore<Flow>(60_000);
  const login = loginFlows({ zitadel: fake.api, flows, origin: 'http://localhost:5173', clientId: 'console', offerPasskey });
  return { fake, flows, login };
}

async function started(settings: Partial<LoginSettings> = {}) {
  const s = setup(settings);
  await s.login.start('f1', 'V2_1');
  return s;
}

async function reason(promise: Promise<unknown>): Promise<LoginError | 'resolved'> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    if (error instanceof LoginFailure) return error.reason;
    throw error;
  }
}

describe('sign-in', () => {
  test('a password account signs in and the auth request is finished with the latest session token', async () => {
    const { fake, login } = await started();
    expect(await login.loginName('f1', 'anna@example.test')).toEqual({ kind: 'password', loginName: 'anna@example.test', passkey: false });
    const done = await login.password('f1', 'correct horse battery');
    expect(done).toEqual({ kind: 'done', redirect: 'http://localhost:5173/auth/callback?code=C-V2_1&state=x' });
    expect(fake.finished).toEqual([{ authRequest: 'V2_1', session: { sessionId: 's1', sessionToken: 'token-s1-2' } }]);
    // The flow is used up.
    expect(await reason(login.password('f1', 'correct horse battery'))).toBe('expired');
  });

  test('an unknown login name looks like a known one and fails at the password, without asking Zitadel', async () => {
    const { fake, login } = await started();
    expect(await login.loginName('f1', 'nobody@example.test')).toEqual({ kind: 'password', loginName: 'nobody@example.test', passkey: false });
    expect(await reason(login.password('f1', 'anything'))).toBe('failed');
    expect(fake.called('checkPassword')).toHaveLength(0);
  });

  test('a wrong password fails, and the flow ends after too many', async () => {
    const { login } = await started();
    await login.loginName('f1', 'anna@example.test');
    for (let i = 1; i < MAX_FAILURES; i++) expect(await reason(login.password('f1', 'wrong'))).toBe('failed');
    expect(await reason(login.password('f1', 'wrong'))).toBe('failed');
    expect(await reason(login.password('f1', 'correct horse battery'))).toBe('expired');
  });

  test('an account with TOTP needs its code after the password', async () => {
    const { fake, login } = await started();
    await login.loginName('f1', 'ben@example.test');
    expect(await login.password('f1', 'ben password 123')).toEqual({ kind: 'totp' });
    expect(fake.finished).toHaveLength(0);
    expect(await reason(login.totp('f1', '000000'))).toBe('failed');
    expect(await login.totp('f1', '123456')).toMatchObject({ kind: 'done' });
  });

  test('wrong codes count per account across flows: a new flow does not reset them', async () => {
    const { fake, login } = setup();
    let attempts = 0;
    for (let flow = 0; attempts < MAX_CODE_FAILURES; flow++) {
      await login.start(`f${flow}`, 'V2_1');
      await login.loginName(`f${flow}`, 'ben@example.test');
      await login.password(`f${flow}`, 'ben password 123');
      for (let i = 0; i < MAX_FAILURES - 1 && attempts < MAX_CODE_FAILURES; i++, attempts++) await login.totp(`f${flow}`, '000000').catch(() => undefined);
    }
    const checks = fake.called('checkTotp').length;
    await login.start('last', 'V2_1');
    await login.loginName('last', 'ben@example.test');
    await login.password('last', 'ben password 123');
    expect(await reason(login.totp('last', '123456'))).toBe('failed');
    expect(fake.called('checkTotp')).toHaveLength(checks);
  });

  test('codes sent in parallel from many flows still meet the per-account limit', async () => {
    const { fake, login } = setup();
    const flows = Array.from({ length: 3 * MAX_CODE_FAILURES }, (_, i) => `p${i}`);
    for (const flow of flows) {
      await login.start(flow, 'V2_1');
      await login.loginName(flow, 'ben@example.test');
      await login.password(flow, 'ben password 123');
    }
    await Promise.all(flows.map((flow) => login.totp(flow, '000000').catch(() => undefined)));
    expect(fake.called('checkTotp').length).toBeLessThanOrEqual(MAX_CODE_FAILURES);
  });

  test('a TOTP code is refused before the password', async () => {
    const { login } = await started();
    await login.loginName('f1', 'ben@example.test');
    expect(await reason(login.totp('f1', '123456'))).toBe('expired');
  });

  test('a passkey account signs in with its passkey on the console host', async () => {
    const { fake, login } = await started();
    expect(await login.loginName('f1', 'cara@example.test')).toEqual({ kind: 'passkey', loginName: 'cara@example.test', password: false });
    const options = await login.passkeyOptions('f1');
    expect(options).toEqual({ publicKey: { challenge: 'Y2hhbGxlbmdl', rpId: 'localhost' } });
    expect(await reason(login.passkey('f1', { ok: false }))).toBe('failed');
    expect(await login.passkey('f1', { ok: true })).toMatchObject({ kind: 'done' });
    expect(fake.called('passkeyChallenge')[0]?.args[1]).toBe('localhost');
  });

  test('an account with a second factor these screens lack is told so after the password', async () => {
    const { fake, login } = await started();
    await login.loginName('f1', 'dora@example.test');
    expect(await reason(login.password('f1', 'dora password 123'))).toBe('method-unsupported');
    expect(fake.finished).toHaveLength(0);
  });

  test('a new login name starts over: what was proven for the last one does not carry over', async () => {
    const { fake, login } = await started({ forceMfa: true });
    await login.loginName('f1', 'anna@example.test');
    expect(await login.password('f1', 'correct horse battery')).toEqual({ kind: 'totp-setup', required: true });
    await login.loginName('f1', 'ben@example.test');
    expect(await reason(login.totpSetup('f1'))).toBe('expired');
    expect(await reason(login.skip('f1'))).toBe('expired');
    expect(fake.called('registerTotp')).toHaveLength(0);
  });
});

describe('second factor setup', () => {
  test('a forced second factor is set up after the password, then the sign-in finishes', async () => {
    const { fake, login } = await started({ forceMfa: true });
    await login.loginName('f1', 'anna@example.test');
    expect(await login.password('f1', 'correct horse battery')).toEqual({ kind: 'totp-setup', required: true });
    expect(await reason(login.skip('f1'))).toBe('expired');
    expect(await login.totpSetup('f1')).toEqual({ uri: 'otpauth://totp/Loopfactory:a?secret=ABCDEFGH', secret: 'ABCDEFGH' });
    expect(await reason(login.totpVerify('f1', '000000'))).toBe('failed');
    expect(await login.totpVerify('f1', '123456')).toMatchObject({ kind: 'done' });
    expect(fake.called('registerTotp')[0]?.args).toEqual(['u-anna']);
  });

  test('TOTP setup is refused before the password', async () => {
    const { fake, login } = await started({ forceMfa: true });
    await login.loginName('f1', 'anna@example.test');
    expect(await reason(login.totpSetup('f1'))).toBe('expired');
    expect(fake.called('registerTotp')).toHaveLength(0);
  });

  test('a password alone can never add a TOTP to an account that has a second factor', async () => {
    for (const name of ['ben@example.test', 'dora@example.test']) {
      const { fake, login } = await started();
      await login.loginName('f1', name);
      await login.password('f1', name.startsWith('ben') ? 'ben password 123' : 'dora password 123').catch(() => undefined);
      expect(await reason(login.totpSetup('f1'))).toBe('expired');
      expect(fake.called('registerTotp')).toHaveLength(0);
    }
  });

  test('a passkey is added only by a fully signed-in person', async () => {
    const { fake, login } = await started();
    await login.loginName('f1', 'ben@example.test');
    await login.password('f1', 'ben password 123');
    expect(await reason(login.passkeySetupOptions('f1'))).toBe('expired');
    expect(await reason(login.passkeySetup('f1', { ok: true }))).toBe('expired');
    expect(fake.called('registerPasskey')).toHaveLength(0);
  });

  test('forced MFA without TOTP allowed cannot be met here', async () => {
    const { login } = await started({ forceMfa: true, totpAllowed: false });
    await login.loginName('f1', 'anna@example.test');
    expect(await reason(login.password('f1', 'correct horse battery'))).toBe('method-unsupported');
  });
});

describe("the account's organization", () => {
  test('its forced MFA holds even where the instance does not force it', async () => {
    const fake = fakeZitadel({
      orgSettings: { strict: { forceMfa: true } },
      accounts: [{ id: 'u-eve', loginName: 'eve@example.test', organizationId: 'strict', password: 'eve password 123', methods: ['password'] }],
    });
    const login = loginFlows({ zitadel: fake.api, flows: memoryStore<Flow>(60_000), origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'eve@example.test');
    expect(await login.password('f1', 'eve password 123')).toEqual({ kind: 'totp-setup', required: true });
    expect(fake.finished).toHaveLength(0);
  });

  test("a new login name goes back to the instance's policy", async () => {
    const fake = fakeZitadel({
      orgSettings: { strict: { forceMfa: true } },
      accounts: [
        { id: 'u-eve', loginName: 'eve@example.test', organizationId: 'strict', password: 'eve password 123', methods: ['password'] },
        { id: 'u-anna', loginName: 'anna@example.test', password: 'correct horse battery', methods: ['password'] },
      ],
    });
    const login = loginFlows({ zitadel: fake.api, flows: memoryStore<Flow>(60_000), origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'eve@example.test');
    await login.loginName('f1', 'anna@example.test');
    expect(await login.password('f1', 'correct horse battery')).toMatchObject({ kind: 'done' });
  });
});

describe('a passkey is a strong factor', () => {
  const PIA: FakeAccount = { id: 'u-pia', loginName: 'pia@example.test', password: 'pia password 123', methods: ['password', 'passkey'] };

  test('under forced MFA a password sign-in of a passkey account asks for the passkey, never a new TOTP', async () => {
    const { fake, login } = setup({ forceMfa: true }, [PIA]);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'pia@example.test');
    expect(await login.password('f1', 'pia password 123')).toEqual({ kind: 'passkey', loginName: 'pia@example.test', password: false });
    expect(await reason(login.totpSetup('f1'))).toBe('expired');
    expect(fake.called('registerTotp')).toHaveLength(0);
    await login.passkeyOptions('f1');
    expect(await login.passkey('f1', { ok: true })).toMatchObject({ kind: 'done' });
  });

  test('without forced MFA the password alone still signs in', async () => {
    const { login } = setup({}, [PIA]);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'pia@example.test');
    expect(await login.password('f1', 'pia password 123')).toMatchObject({ kind: 'done' });
  });
});

describe('sign-up', () => {
  const person = { givenName: 'Eva', familyName: 'Muster', email: 'eva@example.test', password: 'a long enough passphrase' };

  test('is refused when the login policy does not allow it, and nobody is created', async () => {
    const { fake, login } = await started({ allowRegister: false });
    expect(await reason(login.register('f1', person))).toBe('register-off');
    expect(fake.called('addHuman')).toHaveLength(0);
  });

  test('creates the person and does not sign them in: the address may be someone else\'s', async () => {
    const { fake, flows, login } = await started({ allowRegister: true });
    expect(await login.register('f1', person)).toEqual({ kind: 'registered', email: 'eva@example.test' });
    expect(fake.called('addHuman')).toHaveLength(1);
    expect(fake.finished).toHaveLength(0);
    expect(flows.get('f1')).toBeUndefined();
  });

  test('an unverified account signs in, but no factor can be added to it', async () => {
    const { fake, login } = setup({ allowRegister: true }, [ANNA], true);
    await login.start('f0', 'V2_1');
    await login.register('f0', person);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'eva@example.test');
    expect(await login.password('f1', 'a long enough passphrase')).toMatchObject({ kind: 'done' });
    expect(fake.called('registerPasskey')).toHaveLength(0);
  });
  test('a weak password, a taken address and bad input each get their reason', async () => {
    const { login } = await started({ allowRegister: true });
    expect(await reason(login.register('f1', { ...person, password: 'short' }))).toBe('password-policy');
    expect(await reason(login.register('f1', { ...person, email: 'anna@example.test' }))).toBe('register-failed');
    expect(await reason(login.register('f1', { ...person, email: 'not an address' }))).toBe('invalid');
    expect(await reason(login.register('f1', { ...person, givenName: '' }))).toBe('invalid');
  });

  test('is refused where passwords are off, as nobody could sign in with the account', async () => {
    const { fake, login } = await started({ allowRegister: true, allowUsernamePassword: false });
    expect(await reason(login.register('f1', person))).toBe('method-unsupported');
    expect(fake.called('addHuman')).toHaveLength(0);
  });

  test('under forced MFA an unverified account is asked to confirm its email first', async () => {
    const { fake, login } = setup({ allowRegister: true, forceMfa: true });
    await login.start('f0', 'V2_1');
    await login.register('f0', person);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'eva@example.test');
    expect(await reason(login.password('f1', 'a long enough passphrase'))).toBe('email-unverified');
    expect(await reason(login.totpSetup('f1'))).toBe('expired');
    expect(fake.called('registerTotp')).toHaveLength(0);
  });
});

describe('passkey offer', () => {
  test('after a password sign-in of a verified account, once per account, and it may wait', async () => {
    const { fake, login } = setup({}, [ANNA], true);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'anna@example.test');
    expect(await login.password('f1', 'correct horse battery')).toEqual({ kind: 'passkey-setup' });
    expect(await login.skip('f1')).toMatchObject({ kind: 'done' });
    await login.start('f2', 'V2_2');
    await login.loginName('f2', 'anna@example.test');
    expect(await login.password('f2', 'correct horse battery')).toMatchObject({ kind: 'done' });
    expect(fake.called('registerPasskey')).toHaveLength(0);
  });

  test('a passkey set up there finishes the sign-in', async () => {
    const { fake, login } = setup({}, [ANNA], true);
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'anna@example.test');
    await login.password('f1', 'correct horse battery');
    expect(await login.passkeySetupOptions('f1')).toEqual({ publicKey: { challenge: 'Y2hhbGxlbmdl', user: { id: 'dXNlcg' } } });
    expect(await login.passkeySetup('f1', { ok: true })).toMatchObject({ kind: 'done' });
    expect(fake.called('registerPasskey')[0]?.args).toEqual(['u-anna', 'localhost']);
  });
});

describe('password reset', () => {
  test('sends a link only to a known account, and answers the same either way', async () => {
    const { fake, login } = setup();
    await login.requestReset('anna@example.test');
    await login.requestReset('nobody@example.test');
    expect(fake.resets).toEqual([{ userId: 'u-anna', template: 'http://localhost:5173/login?reset=1&user={{.UserID}}&code={{.Code}}' }]);
  });

  test('sends at most one link a minute per name', async () => {
    const { fake, login } = setup();
    await login.requestReset('anna@example.test');
    await login.requestReset('ANNA@example.test');
    expect(fake.resets).toHaveLength(1);
  });

  test('is refused where the policy hides it', async () => {
    const { fake, login } = setup({ hidePasswordReset: true });
    expect(await reason(login.requestReset('anna@example.test'))).toBe('method-unsupported');
    expect(fake.resets).toHaveLength(0);
  });

  test('sets the new password with the emailed code', async () => {
    const { fake, login } = setup();
    expect(await reason(login.confirmReset('u-anna', 'wrong', 'a new long passphrase'))).toBe('failed');
    expect(await reason(login.confirmReset('u-anna', 'R-1', 'short'))).toBe('password-policy');
    expect(await reason(login.confirmReset('../admin', 'R-1', 'a new long passphrase'))).toBe('invalid');
    await login.confirmReset('u-anna', 'R-1', 'a new long passphrase');
    expect(fake.accounts.get('u-anna')?.password).toBe('a new long passphrase');
  });
});

describe('start', () => {
  test('an unknown or malformed auth request ends before any flow exists', async () => {
    const { flows, login } = setup();
    expect(await reason(login.start('f1', 'nope'))).toBe('expired');
    expect(await reason(login.start('f1', 'V2_1/../x'))).toBe('invalid');
    expect(flows.get('f1')).toBeUndefined();
  });

  test('an auth request of another client is not finished here', async () => {
    const { flows, login } = setup();
    expect(await reason(login.start('f1', 'V2_other_1'))).toBe('expired');
    expect(flows.get('f1')).toBeUndefined();
  });

  test('sign-up is offered by the policy of the organization it goes into', async () => {
    const fake = fakeZitadel({ settings: { allowRegister: false }, orgSettings: { open: { allowRegister: true } }, prompt: ['PROMPT_CREATE'] });
    const login = loginFlows({ zitadel: fake.api, flows: memoryStore<Flow>(60_000), origin: 'http://localhost:5173', clientId: 'console', signupOrganization: 'open', offerPasskey: false });
    const started = await login.start('f1', 'V2_1');
    expect(started.options.allowRegister).toBe(true);
    expect(started.register).toBe(true);
    expect(await login.register('f1', { givenName: 'E', familyName: 'M', email: 'e@example.test', password: 'a long enough passphrase' })).toEqual({ kind: 'registered', email: 'e@example.test' });
  });

  test('a locked or deactivated account looks like an unknown one', async () => {
    const fake = fakeZitadel();
    const api = { ...fake.api, createSession: async () => Promise.reject(new ZitadelError(400, 9, 'user locked')) };
    const login = loginFlows({ zitadel: api, flows: memoryStore<Flow>(60_000), origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
    await login.start('f1', 'V2_1');
    expect(await login.loginName('f1', 'locked@example.test')).toEqual({ kind: 'password', loginName: 'locked@example.test', passkey: false });
    expect(await reason(login.password('f1', 'x'))).toBe('failed');
  });

  test('a flow nobody started is expired', async () => {
    const { login } = setup();
    expect(await reason(login.loginName(undefined, 'anna@example.test'))).toBe('expired');
    expect(await reason(login.loginName('other', 'anna@example.test'))).toBe('expired');
  });

  test('tells the screens what the policy offers, and a sign-up prompt only when sign-up is allowed', async () => {
    const fake = fakeZitadel({ settings: { allowRegister: true, hidePasswordReset: true }, prompt: ['PROMPT_CREATE'] });
    const login = loginFlows({ zitadel: fake.api, flows: memoryStore<Flow>(60_000), origin: 'https://console.example.test', clientId: 'console', offerPasskey: false });
    expect(await login.start('f1', 'V2_9')).toEqual({
      options: { allowPassword: true, allowRegister: true, passkeys: true, passwordReset: false },
      step: { kind: 'loginname' },
      register: true,
    });
  });
});

describe('steps of one flow never interleave', () => {
  const slow = <A extends unknown[], T>(call: (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
    await Bun.sleep(20);
    return call(...args);
  };

  test('a password proven for one account never counts for the next login name', async () => {
    for (const forceMfa of [true, false]) {
      const fake = fakeZitadel({
        settings: { forceMfa },
        accounts: [
          { id: 'victim', loginName: 'victim', password: 'victim password', methods: ['password'] },
          { id: 'attacker', loginName: 'attacker', password: 'attacker password', methods: ['password'] },
        ],
      });
      const api = { ...fake.api, checkPassword: slow(fake.api.checkPassword), finishAuthRequest: slow(fake.api.finishAuthRequest) };
      const login = loginFlows({ zitadel: api, flows: memoryStore<Flow>(60_000), origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
      await login.start('f1', 'V2_1');
      await login.loginName('f1', 'attacker');
      const proof = login.password('f1', 'attacker password');
      const switched = login.loginName('f1', 'victim');
      await proof.catch(() => undefined);
      // One after the other: with forced MFA the switch starts over at the
      // victim; without, the attacker's own sign-in finished and the flow ended.
      expect(await switched.catch((e: LoginFailure) => e.reason)).toEqual(forceMfa ? { kind: 'password', loginName: 'victim', passkey: false } : 'expired');
      // The victim is now unproven: nothing may be set up on it.
      expect(await reason(login.totpSetup('f1'))).toBe('expired');
      expect(await reason(login.passkeySetupOptions('f1'))).toBe('expired');
      expect(fake.called('registerTotp').concat(fake.called('registerPasskey'))).toEqual([]);
      expect(fake.finished.every((f) => f.session.sessionId === 's1')).toBe(true);
    }
  });

  test('a finish that fails for any reason ends the flow: nothing can be set up afterwards', async () => {
    for (const methods of [['password'], ['password', 'passkey']] as AuthMethod[][]) {
      const fake = fakeZitadel({ accounts: [{ id: 'a', loginName: 'a', password: 'a password 1234', methods }] });
      const api = { ...fake.api, finishAuthRequest: async () => Promise.reject(new ZitadelError(503, 14, 'unavailable')) };
      const flows = memoryStore<Flow>(60_000);
      const login = loginFlows({ zitadel: api, flows, origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
      await login.start('f1', 'V2_1');
      await login.loginName('f1', 'a');
      await login.password('f1', 'a password 1234').catch(() => undefined);
      expect(flows.get('f1')).toBeUndefined();
      expect(await reason(login.totpSetup('f1'))).toBe('expired');
      expect(await reason(login.passkeySetupOptions('f1'))).toBe('expired');
      expect(fake.called('registerTotp').concat(fake.called('registerPasskey'))).toEqual([]);
    }
  });

  test('a flow whose auth request was finished elsewhere ends', async () => {
    const fake = fakeZitadel({ accounts: [{ id: 'a', loginName: 'a', password: 'a password 1234', methods: ['password'] }] });
    const api = { ...fake.api, finishAuthRequest: async () => Promise.reject(new ZitadelError(400, 9, 'done')) };
    const flows = memoryStore<Flow>(60_000);
    const login = loginFlows({ zitadel: api, flows, origin: 'http://localhost:5173', clientId: 'console', offerPasskey: false });
    await login.start('f1', 'V2_1');
    await login.loginName('f1', 'a');
    expect(await reason(login.password('f1', 'a password 1234'))).toBe('expired');
    expect(flows.get('f1')).toBeUndefined();
  });
});
