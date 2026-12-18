// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * A message's position in its channel: decimal digits, growing by
 * message. A string, because it may pass 2^53.
 */
export type Seq = string;
