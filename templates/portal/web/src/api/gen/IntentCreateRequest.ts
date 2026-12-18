// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The body of `POST /api/v1/intents`.
 */
export type IntentCreateRequest = { 
/**
 * Such as `delivery.promote`.
 */
action: string, 
/**
 * String values only; the capability parses what it needs.
 */
params: { [key in string]: string }, };
