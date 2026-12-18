// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { MessageId } from "./MessageId";
import type { UserId } from "./UserId";

/**
 * The body of `POST …/messages`. The message id is the
 * `Idempotency-Key` header.
 */
export type SendMessageRequest = { 
/**
 * 1 to 4000 characters, not blank.
 */
text: string, 
/**
 * Reply in this message's thread.
 */
replyTo?: MessageId, 
/**
 * The users the text mentions, at most 20 ids; each finds the message
 * in Offen. Absent: none.
 */
mentions?: Array<UserId>, };
