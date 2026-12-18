// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Actor } from "./Actor";
import type { ChannelId } from "./ChannelId";
import type { MessageBody } from "./MessageBody";
import type { MessageId } from "./MessageId";
import type { Seq } from "./Seq";
import type { Timestamp } from "./Timestamp";

/**
 * One message in a channel.
 */
export type Message = { id: MessageId, channel: ChannelId, seq: Seq, author: Actor, at: Timestamp, 
/**
 * The message this one replies to, in a thread.
 */
replyTo?: MessageId, 
/**
 * Replies in its thread.
 */
replies: number, body: MessageBody, };
