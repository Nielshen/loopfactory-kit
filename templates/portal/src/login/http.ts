import { LoginFailure, type LoginApi, type LoginError, type SessionInfo, type Step, type WebAuthnJson } from './contract';

const ERRORS: readonly LoginError[] = ['failed', 'expired', 'register-off', 'password-policy', 'register-failed', 'method-unsupported', 'email-unverified', 'invalid', 'unavailable'];

async function post<T>(path: string, body: unknown = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/auth/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new LoginFailure('unavailable');
  }
  const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
  if (!response.ok) {
    const reason = ERRORS.find((e) => e === payload.error) ?? 'unavailable';
    throw new LoginFailure(reason);
  }
  return payload as T;
}

/** The login screens' calls to the console's server (server/app.ts). */
export const httpLoginApi: LoginApi = {
  start: (authRequest) => post('login/start', { authRequest }),
  loginName: (loginName) => post<Step>('login/name', { loginName }),
  password: (password) => post<Step>('login/password', { password }),
  passkeyOptions: () => post<WebAuthnJson>('login/passkey/options'),
  passkey: (credential) => post<Step>('login/passkey', { credential }),
  totp: (code) => post<Step>('login/totp', { code }),
  totpSetup: () => post('login/totp/setup'),
  totpVerify: (code) => post<Step>('login/totp/verify', { code }),
  passkeySetupOptions: () => post<WebAuthnJson>('login/passkey/setup/options'),
  passkeySetup: (credential) => post<Step>('login/passkey/setup', { credential }),
  skip: () => post<Step>('login/skip'),
  register: (person) => post<Step>('login/register', { person }),
  requestReset: async (loginName) => {
    await post('login/reset', { loginName });
  },
  confirmReset: async (userId, code, password) => {
    await post('login/reset/confirm', { userId, code, password });
  },
};

/** Who is signed in; `undefined` when the console runs without its server. */
export async function fetchSession(): Promise<SessionInfo | undefined> {
  try {
    const response = await fetch('/auth/session', { credentials: 'same-origin' });
    if (!response.ok) return undefined;
    return (await response.json()) as SessionInfo;
  } catch {
    return undefined;
  }
}

/** Ends the console session; the browser then ends Zitadel's at the returned address. */
export async function signOut(): Promise<string> {
  const { redirect } = await post<{ redirect: string }>('signout');
  return redirect;
}
