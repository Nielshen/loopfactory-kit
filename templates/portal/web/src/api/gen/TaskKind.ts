// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The kinds of owner task `insight` reports, with its names.
 */
export type TaskKind = "secret-rotation-due" | "secret-rotation-overdue" | "secret-exception-recheck";
