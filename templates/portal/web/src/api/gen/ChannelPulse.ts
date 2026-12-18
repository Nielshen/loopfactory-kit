// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChannelId } from "./ChannelId";
import type { Seq } from "./Seq";

/**
 * One channel in the pulse.
 */
export type ChannelPulse = { id: ChannelId, 
/**
 * Absent while the channel has no message.
 */
lastSeq?: Seq, 
/**
 * Messages after my read cursor.
 */
unread: number, 
/**
 * Something in it waits on me.
 */
waiting: boolean, };
