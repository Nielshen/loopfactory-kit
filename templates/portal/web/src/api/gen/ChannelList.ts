// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Channel } from "./Channel";

/**
 * The channels the user can read.
 */
export type ChannelList = { items: Array<Channel>, };
