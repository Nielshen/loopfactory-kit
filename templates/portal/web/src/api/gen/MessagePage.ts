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
 * The sequence to pass on to go on in the same direction.
 *
 * A page read with `after`, or the newest page, always carries it: the
 * sequence of the newest message the component included, or the
 * `after` it was given when there is nothing new. A client that drops
 * a message of a later build still moves its cursor and its read mark
 * past it. A page read with `before` (history) carries the sequence to
 * pass as `before`, and has none at the start of the channel.
 */
nextCursor?: Seq, };
