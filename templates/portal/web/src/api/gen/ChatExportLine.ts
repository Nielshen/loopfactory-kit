// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Actor } from "./Actor";
import type { ChannelId } from "./ChannelId";
import type { Cursor } from "./Cursor";
import type { MessageBody } from "./MessageBody";
import type { MessageId } from "./MessageId";
import type { Seq } from "./Seq";
import type { Timestamp } from "./Timestamp";

/**
 * One line of the export, which is newline-delimited JSON: the
 * organisation's messages in the order the stream holds them, then
 * `next` with the cursor of the following page, or `end` after the last.
 * A page without its `next` or `end` line was cut off.
 */
export type ChatExportLine = { "type": "message", 
/**
 * Its sequence in the stream, which orders the export.
 */
streamSeq: Seq, id: MessageId, channel: ChannelId, author: Actor, at: Timestamp, replyTo?: MessageId, body: MessageBody, } | { "type": "unreadable", streamSeq: Seq, } | { "type": "next", cursor: Cursor, } | { "type": "end" };
