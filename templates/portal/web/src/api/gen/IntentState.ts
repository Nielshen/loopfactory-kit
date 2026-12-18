// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * Where an intent stands.
 */
export type IntentState = "pending" | "confirmed" | "expired" | "failed";
