// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { BallItem } from "./BallItem";
import type { Cursor } from "./Cursor";

/**
 * A page of items: mine first, then others', each by time.
 */
export type OffenPage = { items: Array<BallItem>, 
/**
 * Absent on the last page.
 */
nextCursor?: Cursor, };
