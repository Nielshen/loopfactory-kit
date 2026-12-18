// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Cursor } from "./Cursor";

/**
 * The pulse's query.
 */
export type PulseQuery = { 
/**
 * The `cursor` of the previous pulse; none on the first.
 */
cursor?: Cursor, };
