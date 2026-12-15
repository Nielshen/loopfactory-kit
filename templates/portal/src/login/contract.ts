/**
 * What the login screens and the console's server say to each other under
 * `/auth/login/`. The server keeps the Zitadel session and its token; the
 * browser only ever learns the next step.
 */

/** What the login screens may offer, from Zitadel's login policy. */
export interface LoginOptions {
  readonly allowPassword: boolean;
  readonly allowRegister: boolean;
  readonly passkeys: boolean;
  readonly passwordReset: boolean;
}

/** The next screen. `done` hands the browser back to Zitadel, which returns it to the app. */
export type Step =
  | { readonly kind: 'loginname'; readonly loginHint?: string }
  | { readonly kind: 'password'; readonly loginName: string; readonly passkey: boolean }
  | { readonly kind: 'passkey'; readonly loginName: string; readonly password: boolean }
  | { readonly kind: 'totp' }
  | { readonly kind: 'totp-setup'; readonly required: boolean }
  | { readonly kind: 'passkey-setup' }
  /** Signed up: the person confirms the address from the email, then signs in. */
  | { readonly kind: 'registered'; readonly email: string }
  | { readonly kind: 'done'; readonly redirect: string };

export interface Started {
  readonly options: LoginOptions;
  readonly step: Step;
  /** The app asked for a sign-up (OIDC `prompt=create`). */
  readonly register: boolean;
}

/** Why a call failed, never more precise than the screens need (no user enumeration). */
export type LoginError =
  /** Login name, password or code did not match. */
  | 'failed'
  /** The sign-in took too long or was finished elsewhere: start again. */
  | 'expired'
  | 'register-off'
  /** Zitadel refused the password: too short or too simple. */
  | 'password-policy'
  /** The address is taken or Zitadel refused the person. */
  | 'register-failed'
  /** The account needs a second factor these screens do not offer yet. */
  | 'method-unsupported'
  /** A new factor needs a verified email address first. */
  | 'email-unverified'
  | 'invalid'
  | 'unavailable';

export interface Registration {
  readonly givenName: string;
  readonly familyName: string;
  readonly email: string;
  readonly password: string;
}

/** The console's server, as the login screens call it. */
export interface LoginApi {
  start(authRequest: string): Promise<Started>;
  loginName(loginName: string): Promise<Step>;
  password(password: string): Promise<Step>;
  passkeyOptions(): Promise<WebAuthnJson>;
  passkey(credential: unknown): Promise<Step>;
  totp(code: string): Promise<Step>;
  totpSetup(): Promise<{ readonly uri: string; readonly secret: string }>;
  totpVerify(code: string): Promise<Step>;
  passkeySetupOptions(): Promise<WebAuthnJson>;
  passkeySetup(credential: unknown): Promise<Step>;
  /** Skips an optional setup (the passkey offer). */
  skip(): Promise<Step>;
  register(person: Registration): Promise<Step>;
  /** Always answers the same, whether the login name exists or not. */
  requestReset(loginName: string): Promise<void>;
  confirmReset(userId: string, code: string, password: string): Promise<void>;
}

/** WebAuthn options as JSON: `{ publicKey: … }` with binary fields in base64url. */
export type WebAuthnJson = Record<string, unknown>;

export class LoginFailure extends Error {
  constructor(readonly reason: LoginError) {
    super(reason);
    this.name = 'LoginFailure';
  }
}

/** `GET /auth/session`: who is signed in to the console, from the ID token. Never a token. */
export type SessionInfo =
  | { readonly signedIn: false }
  | {
      readonly signedIn: true;
      readonly subject: string;
      readonly name: string;
      readonly loginName: string;
      readonly organization: { readonly id: string; readonly name: string };
      /** Zitadel project role keys. */
      readonly roles: readonly string[];
      readonly expiresAt: string;
    };
