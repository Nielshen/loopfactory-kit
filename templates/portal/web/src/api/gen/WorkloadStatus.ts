// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The workload's state, masked: never the cluster's own message text.
 */
export type WorkloadStatus = { 
/**
 * It answers a request now, or, `asleep`, after a short start.
 */
ready: boolean, 
/**
 * A kebab-case reason code of an open list, such as `asleep`,
 * `progressing` or `image-pull`.
 */
reason?: string, };
