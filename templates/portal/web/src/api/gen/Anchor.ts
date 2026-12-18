// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChannelId } from "./ChannelId";
import type { MessageId } from "./MessageId";

/**
 * Where something lives in the chat: a channel, and maybe one message.
 * `/chat/<channel>/<message>` opens it.
 */
export type Anchor = { channel: ChannelId, message?: MessageId, };
