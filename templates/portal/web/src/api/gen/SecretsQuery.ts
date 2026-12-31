// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The query of `GET /api/v1/secrets`: one app in one environment.
 */
export type SecretsQuery = { project: string, env: string, };
