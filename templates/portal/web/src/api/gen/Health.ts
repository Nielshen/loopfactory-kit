// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * Health as the console shows it; never colour alone, always with a word.
 */
export type Health = "ok" | "warn" | "bad" | "off" | "unknown";
