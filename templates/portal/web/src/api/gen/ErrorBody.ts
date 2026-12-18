// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ErrorCode } from "./ErrorCode";

/**
 * What went wrong, for the client and for support.
 */
export type ErrorBody = { 
/**
 * What the client branches on.
 */
code: ErrorCode, 
/**
 * For logs and support; the client shows its own sentence per code.
 * Never host, upstream or database text.
 */
message: string, 
/**
 * For `invalid`: a message per field path.
 */
fields?: { [key in string]: string }, 
/**
 * The request's id, as in the `Lf-Request-Id` header and the log.
 */
requestId: string, };
