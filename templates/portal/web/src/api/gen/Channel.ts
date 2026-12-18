// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChannelId } from "./ChannelId";
import type { ChannelKind } from "./ChannelKind";
import type { ProjectId } from "./ProjectId";
import type { Seq } from "./Seq";

/**
 * A channel with its last sequence and my read cursor.
 */
export type Channel = { id: ChannelId, kind: ChannelKind, 
/**
 * Such as `shop` or `plattform`.
 */
name: string, 
/**
 * For a project channel.
 */
project?: ProjectId, 
/**
 * Absent while the channel has no message.
 */
lastSeq?: Seq, 
/**
 * The last sequence I read; absent before my first read.
 */
readSeq?: Seq, unread: number, };
