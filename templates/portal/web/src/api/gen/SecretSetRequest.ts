// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * One value for a secret of an app's environment. The answer holds its
 * version and never the value.
 *
 * Reading one from JSON fails with a text that quotes what stood there,
 * so whoever does that drops the text.
 */
export type SecretSetRequest = { 
/**
 * The app: lowercase letters, digits and `-`, a letter first, at most
 * 32 characters.
 */
project: string, env: string, 
/**
 * The secret's name, by the app's rule.
 */
name: string, 
/**
 * The version the value replaces; 0 for one never set. `conflict`
 * when another one is set now.
 */
version: number, 
/**
 * Text of at most 32 KiB.
 */
value: string, };
