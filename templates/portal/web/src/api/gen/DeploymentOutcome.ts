// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * How a deployment ended, or that it still runs.
 */
export type DeploymentOutcome = "succeeded" | "failed" | "progressing" | "rolled-back";
