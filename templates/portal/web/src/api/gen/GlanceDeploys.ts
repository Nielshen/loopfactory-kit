// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * Deploys since midnight in the organisation's time zone.
 */
export type GlanceDeploys = { today: number, failed: number, };
