// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { SecretEntry } from "./SecretEntry";

/**
 * The secrets of one app in one environment.
 */
export type SecretList = { items: Array<SecretEntry>, };
