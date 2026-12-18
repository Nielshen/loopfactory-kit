// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The body of `POST /api/v1/intents`.
 */
export type IntentCreateRequest = { 
/**
 * A kebab-case action, such as `promote`; the component passes it to
 * the capability that owns it.
 */
action: string, 
/**
 * camelCase names. Text values only: a subset of the protocol, which
 * also takes numbers and booleans, so the shape needs no untagged
 * union; the capability parses what it needs.
 */
params: { [key in string]: string }, };
