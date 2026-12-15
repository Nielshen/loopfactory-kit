import { describe, expect, mock, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations } from '../../test/render';
import { LoginFailure, type LoginApi, type LoginOptions, type Step } from './contract';
import { Login } from './login';
import type { WebAuthn } from './webauthn';

// The login screens against a fake server: each screen calls the step it
// shows, a failure says why in the alert, and `done` leaves for Zitadel.

const OPTIONS: LoginOptions = { allowPassword: true, allowRegister: false, passkeys: true, passwordReset: true };
const DONE: Step = { kind: 'done', redirect: 'https://auth.example.test/callback?x=1' };

function fakeApi(overrides: Partial<LoginApi> = {}, options: Partial<LoginOptions> = {}): LoginApi {
  const never = () => Promise.reject(new LoginFailure('invalid'));
  return {
    start: async () => ({ options: { ...OPTIONS, ...options }, step: { kind: 'loginname' }, register: false }),
    loginName: async (loginName) => ({ kind: 'password', loginName, passkey: false }),
    password: async (password) => (password === 'richtig' ? DONE : Promise.reject(new LoginFailure('failed'))),
    passkeyOptions: async () => ({ publicKey: { challenge: 'YQ' } }),
    passkey: async () => DONE,
    totp: async (code) => (code === '123456' ? DONE : Promise.reject(new LoginFailure('failed'))),
    totpSetup: async () => ({ uri: 'otpauth://totp/x?secret=ABCDEFGHIJKL', secret: 'ABCDEFGHIJKL' }),
    totpVerify: async () => DONE,
    passkeySetupOptions: async () => ({ publicKey: { challenge: 'YQ' } }),
    passkeySetup: async () => DONE,
    skip: async () => DONE,
    register: never,
    requestReset: async () => undefined,
    confirmReset: async () => undefined,
    ...overrides,
  };
}

function show(api: LoginApi, query = '?authRequest=V2_1', webauthn?: WebAuthn) {
  const go = mock((_url: string) => undefined);
  render(<Login api={api} params={new URLSearchParams(query)} go={go} {...(webauthn === undefined ? {} : { webauthn })} />);
  return { go, user: userEvent.setup() };
}

describe('Login', () => {
  test('without an auth request the sign-in starts at Zitadel', () => {
    const { go } = show(fakeApi(), '');
    expect(go).toHaveBeenCalledWith('/auth/signin');
  });

  test('login name, then password, then on to Zitadel', async () => {
    const { go, user } = show(fakeApi());
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'anna@example.test');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByRole('heading', { name: 'Passwort' })).toBeDefined();
    expect(screen.getByText('anna@example.test')).toBeDefined();
    await user.type(screen.getByLabelText('Passwort'), 'falsch');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Das hat nicht gepasst');
    expect(go).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('Passwort'));
    await user.type(screen.getByLabelText('Passwort'), 'richtig');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await screen.findByRole('heading', { name: 'Angemeldet' });
    expect(go).toHaveBeenCalledWith(DONE.redirect);
  });

  test('the login hint fills the name, and "Ändern" goes back to it', async () => {
    const api = fakeApi({ start: async () => ({ options: OPTIONS, step: { kind: 'loginname', loginHint: 'ben@example.test' }, register: false }) });
    const { user } = show(api);
    const field = await screen.findByLabelText('E-Mail oder Benutzername');
    expect((field as HTMLInputElement).value).toBe('ben@example.test');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(await screen.findByRole('button', { name: 'Ändern' }));
    expect(((await screen.findByLabelText('E-Mail oder Benutzername')) as HTMLInputElement).value).toBe('ben@example.test');
  });

  test('a TOTP code after the password', async () => {
    const { go, user } = show(fakeApi({ password: async () => ({ kind: 'totp' }) }));
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'ben');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Passwort'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    const code = await screen.findByLabelText('Code');
    expect(code.getAttribute('autocomplete')).toBe('one-time-code');
    await user.type(code, '12a3456');
    expect((code as HTMLInputElement).value).toBe('123456');
    await user.click(screen.getByRole('button', { name: 'Bestätigen' }));
    await screen.findByRole('heading', { name: 'Angemeldet' });
    expect(go).toHaveBeenCalledWith(DONE.redirect);
  });

  test('a forced TOTP setup shows the key and its app link', async () => {
    const { go, user } = show(fakeApi({ password: async () => ({ kind: 'totp-setup', required: true }) }));
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'anna');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Passwort'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    expect(await screen.findByText('ABCD EFGH IJKL')).toBeDefined();
    expect(screen.getByRole('link', { name: 'In Authenticator-App öffnen' }).getAttribute('href')).toBe('otpauth://totp/x?secret=ABCDEFGHIJKL');
    await user.type(screen.getByLabelText('Code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Aktivieren' }));
    await screen.findByRole('heading', { name: 'Angemeldet' });
    expect(go).toHaveBeenCalledWith(DONE.redirect);
  });

  test('a passkey sign-in hands the options to the browser and its answer to the server', async () => {
    const passkey = mock(async (_credential: unknown) => DONE);
    const webauthn: WebAuthn = { get: mock(async () => ({ id: 'cred' })), create: mock(async () => ({})) };
    const api = fakeApi({ loginName: async (loginName) => ({ kind: 'passkey', loginName, password: true }), passkey });
    const { go, user } = show(api, '?authRequest=V2_1', webauthn);
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'cara');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(await screen.findByRole('button', { name: 'Passkey verwenden' }));
    await screen.findByRole('heading', { name: 'Angemeldet' });
    expect(webauthn.get).toHaveBeenCalledWith({ publicKey: { challenge: 'YQ' } });
    expect(passkey).toHaveBeenCalledWith({ id: 'cred' });
    expect(go).toHaveBeenCalledWith(DONE.redirect);
  });

  test('a cancelled passkey is a hint, and the password is the other way', async () => {
    const webauthn: WebAuthn = { get: async () => Promise.reject(new DOMException('no', 'NotAllowedError')), create: async () => ({}) };
    const api = fakeApi({ loginName: async (loginName) => ({ kind: 'passkey', loginName, password: true }) });
    const { user } = show(api, '?authRequest=V2_1', webauthn);
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'cara');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(await screen.findByRole('button', { name: 'Passkey verwenden' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Passkey abgebrochen');
    await user.click(screen.getByRole('button', { name: 'Stattdessen Passwort verwenden' }));
    expect(await screen.findByLabelText('Passwort')).toBeDefined();
  });

  test('after sign-up the person is asked to confirm the address, then to sign in', async () => {
    const api = fakeApi(
      {
        register: async (person) => ({ kind: 'registered', email: person.email }),
        start: async () => ({ options: { ...OPTIONS, allowRegister: true }, step: { kind: 'loginname' }, register: true }),
      },
      { allowRegister: true },
    );
    const { go, user } = show(api);
    await user.type(await screen.findByLabelText('Vorname'), 'Eva');
    await user.type(screen.getByLabelText('Nachname'), 'Muster');
    await user.type(screen.getByLabelText('E-Mail'), 'eva@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'ein langes passwort');
    await user.click(screen.getByRole('button', { name: 'Konto anlegen' }));
    expect(await screen.findByRole('heading', { name: 'Konto angelegt' })).toBeDefined();
    expect(screen.getByText(/eva@example\.test/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    expect(go).toHaveBeenCalledWith('/auth/signin');
  });

  test('a passkey offered after sign-in may wait', async () => {
    const skip = mock(async () => DONE);
    const { go, user } = show(fakeApi({ password: async () => ({ kind: 'passkey-setup' }), skip }));
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'anna');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Passwort'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await user.click(await screen.findByRole('button', { name: 'Später' }));
    expect(skip).toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith(DONE.redirect);
  });

  test('sign-up is not offered when the policy is off', async () => {
    show(fakeApi());
    await screen.findByLabelText('E-Mail oder Benutzername');
    expect(screen.queryByRole('button', { name: 'Konto anlegen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Passwort vergessen?' })).toBeDefined();
  });

  test('password reset: the request answers the same for everyone, the link sets a new password', async () => {
    const requestReset = mock(async (_name: string) => undefined);
    const { user } = show(fakeApi({ requestReset }));
    await user.click(await screen.findByRole('button', { name: 'Passwort vergessen?' }));
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'anna@example.test');
    await user.click(screen.getByRole('button', { name: 'Link senden' }));
    expect(await screen.findByRole('heading', { name: 'Schau in dein Postfach' })).toBeDefined();
    expect(requestReset).toHaveBeenCalledWith('anna@example.test');
  });

  test('the reset link: new password twice, then sign in again', async () => {
    const confirmReset = mock(async (_u: string, _c: string, _p: string) => undefined);
    const { go, user } = show(fakeApi({ confirmReset }), '?reset=1&user=u1&code=R-1');
    await user.type(await screen.findByLabelText('Neues Passwort'), 'ein neues langes passwort');
    await user.type(screen.getByLabelText('Wiederholen'), 'ein anderes');
    expect(screen.getByText('Die beiden Passwörter sind verschieden.')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Passwort setzen' }) as HTMLButtonElement).disabled).toBe(true);
    await user.clear(screen.getByLabelText('Wiederholen'));
    await user.type(screen.getByLabelText('Wiederholen'), 'ein neues langes passwort');
    await user.click(screen.getByRole('button', { name: 'Passwort setzen' }));
    expect(confirmReset).toHaveBeenCalledWith('u1', 'R-1', 'ein neues langes passwort');
    await user.click(await screen.findByRole('button', { name: 'Anmelden' }));
    expect(go).toHaveBeenCalledWith('/auth/signin');
  });

  test('an expired flow offers a fresh start', async () => {
    const { go, user } = show(fakeApi({ password: async () => Promise.reject(new LoginFailure('expired')) }));
    await user.type(await screen.findByLabelText('E-Mail oder Benutzername'), 'anna');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Passwort'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await user.click(await screen.findByRole('button', { name: 'Neu anmelden' }));
    expect(go).toHaveBeenCalledWith('/auth/signin');
  });

  test('a failed callback says so and does not loop back to Zitadel by itself', async () => {
    const { go } = show(fakeApi(), '?failed=1');
    expect(await screen.findByRole('heading', { name: 'Anmeldung fehlgeschlagen' })).toBeDefined();
    expect(go).not.toHaveBeenCalled();
  });

  test('has no accessibility violations on the main screens', async () => {
    const { user } = show(fakeApi());
    await screen.findByLabelText('E-Mail oder Benutzername');
    expect(await a11yViolations()).toEqual([]);
    await user.type(screen.getByLabelText('E-Mail oder Benutzername'), 'anna');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await screen.findByLabelText('Passwort');
    expect(await a11yViolations()).toEqual([]);
  });
});
