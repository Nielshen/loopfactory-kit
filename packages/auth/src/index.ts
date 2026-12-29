/**
 * @loopfactory/auth: people sign in to an app at an OpenID Connect issuer, and
 * the app learns who asks. The code flow with PKCE, `state` and `nonce`, a
 * client that proves itself with a key instead of a secret, sessions in the
 * app's own Postgres, and no request with the user's cookie from a page that is
 * not the app's own.
 */
export { type Auth, type AuthEvent, type AuthOptions, CALLBACK_PATH, createAuth, type Failure, LOGIN_PATH, LOGOUT_PATH, type Session } from "./auth.ts";
export { type AuthConfig, authConfigFromEnv, type Lifetimes, MAX_ABSOLUTE_MINUTES, MAX_IDLE_MINUTES, type Members } from "./config.ts";
export { AuthError } from "./errors.ts";
export { createOwnAuth, type OwnAuth, type OwnAuthConfig, type OwnAuthOptions, type OwnTokenPurpose, type OwnUser, type RegisterResult, type ResetPasswordResult } from "./own.ts";
export type { Fetch } from "./provider.ts";
export type { SqlClient, SqlQueryable } from "./store.ts";
