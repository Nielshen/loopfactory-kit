// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Rev } from "./Rev";

/**
 * How many items are open, and the projection's revision.
 */
export type OffenCounts = { 
/**
 * With me.
 */
mine: number, 
/**
 * With others.
 */
others: number, rev: Rev, };
