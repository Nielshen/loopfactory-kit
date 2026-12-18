// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Cursor } from "./Cursor";

/**
 * The query of `GET /api/v1/chat/export`.
 */
export type ChatExportQuery = { 
/**
 * The cursor of the previous page's `next` line; none on the first.
 */
after?: Cursor, };
