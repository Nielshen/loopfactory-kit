// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Message } from "./Message";
import type { Seq } from "./Seq";

/**
 * A page of messages, oldest first.
 */
export type MessagePage = { items: Array<Message>, 
/**
 * The sequence to pass as `after` (or `before`, for history) to go on
 * in the same direction; absent when there is nothing more yet.
 */
nextCursor?: Seq, };
