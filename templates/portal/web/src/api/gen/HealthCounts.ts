// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * Projects by health.
 */
export type HealthCounts = { ok: number, warn: number, bad: number, off: number, unknown: number, };
