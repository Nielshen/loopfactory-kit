// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The workload's state, masked: never the cluster's own message text.
 */
export type WorkloadStatus = { ready: boolean, 
/**
 * A kebab-case reason code, such as `progressing` or `image-pull`.
 */
reason?: string, };
