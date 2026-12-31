// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Timestamp } from "./Timestamp";

/**
 * One secret that the running release asks for. It says nothing of the
 * value.
 */
export type SecretEntry = { 
/**
 * The secret's name in the app's `app.toml`.
 */
name: string, 
/**
 * Why the app needs it, as its `app.toml` says.
 */
reason: string, 
/**
 * The version the next value replaces; 0 for one never set.
 */
version: number, 
/**
 * Since when this version is set; absent when there is no value now.
 */
setAt?: Timestamp, };
