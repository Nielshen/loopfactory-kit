// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Seq } from "./Seq";

/**
 * The query of `GET …/messages`: `after` for new messages, `before` for
 * history, never both; neither gives the newest page.
 */
export type MessagesQuery = { after?: Seq, before?: Seq, 
/**
 * 50 by default, 100 at most.
 */
limit?: number, };
