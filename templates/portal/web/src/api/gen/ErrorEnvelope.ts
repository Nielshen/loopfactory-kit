// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ErrorBody } from "./ErrorBody";

/**
 * The body of an error response.
 */
export type ErrorEnvelope = { 
/**
 * The error itself.
 */
error: ErrorBody, };
