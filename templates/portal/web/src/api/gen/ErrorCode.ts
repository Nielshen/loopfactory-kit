// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The closed list of error codes. A client branches on the code and the
 * HTTP status, never on the message.
 */
export type ErrorCode = "unauthenticated" | "forbidden" | "not-found" | "invalid" | "conflict" | "rate-limited" | "timeout" | "unavailable" | "internal" | "gone";
