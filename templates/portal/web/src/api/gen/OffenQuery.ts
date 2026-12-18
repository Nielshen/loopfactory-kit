// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Cursor } from "./Cursor";

/**
 * The query of `GET /api/v1/offen`.
 */
export type OffenQuery = { 
/**
 * The `nextCursor` of the previous page.
 */
after?: Cursor, 
/**
 * 50 by default, 100 at most.
 */
limit?: number, };
