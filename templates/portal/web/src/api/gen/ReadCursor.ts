// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChannelId } from "./ChannelId";
import type { Seq } from "./Seq";

/**
 * My read cursor after the write.
 */
export type ReadCursor = { channel: ChannelId, seq: Seq, };
