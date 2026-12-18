// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChannelPulse } from "./ChannelPulse";
import type { Cursor } from "./Cursor";
import type { OffenCounts } from "./OffenCounts";
import type { PulseRevs } from "./PulseRevs";
import type { Sections } from "./Sections";

/**
 * Counts and revisions for one organisation and user.
 */
export type Pulse = { 
/**
 * For the next pulse.
 */
cursor: Cursor, 
/**
 * The component's build; a change offers a reload.
 */
build: string, offen: OffenCounts, 
/**
 * The channels the user can read, with their last sequence.
 */
channels: Array<ChannelPulse>, revs: PulseRevs, sections: Sections, 
/**
 * The interval the server asks for now; it may raise it under load.
 */
pollMs: number, };
