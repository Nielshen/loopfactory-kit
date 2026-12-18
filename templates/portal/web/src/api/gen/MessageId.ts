// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * A chat message: the client's id for it, a UUID v7, which the stream
 * keeps, so a retried send cannot post twice.
 */
export type MessageId = string;
