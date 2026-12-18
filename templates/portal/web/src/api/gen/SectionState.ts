// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * `stale`: the last answer is older than its refresh interval.
 * `unavailable`: the source did not answer.
 */
export type SectionState = "ok" | "stale" | "unavailable";
