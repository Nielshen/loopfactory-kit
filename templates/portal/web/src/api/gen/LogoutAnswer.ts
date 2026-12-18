// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * `POST /auth/logout`: the session has ended. The browser goes to
 * `endSessionUrl` next, when there is one, to end the login provider's
 * session too.
 */
export type LogoutAnswer = { endSessionUrl?: string, };
