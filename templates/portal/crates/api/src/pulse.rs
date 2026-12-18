//! `GET /api/v1/pulse?cursor=`: what changed since the client's cursor,
//! in under 1 kB. The client polls this alone and refetches a resource
//! when its revision moved.

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::ids::{ChannelId, Cursor, Rev, Seq};
use crate::validate;

/// The pulse's query.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PulseQuery {
    /// The `cursor` of the previous pulse; none on the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::cursor))]
    pub cursor: Option<Cursor>,
}

/// Counts and revisions for one organisation and user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Pulse {
    /// For the next pulse.
    pub cursor: Cursor,
    /// The component's build; a change offers a reload.
    pub build: String,
    pub offen: OffenCounts,
    /// The channels the user can read, with their last sequence.
    pub channels: Vec<ChannelPulse>,
    pub revs: PulseRevs,
    pub sections: Sections,
    /// The interval the server asks for now; it may raise it under load.
    pub poll_ms: u32,
}

/// How many items are open, and the projection's revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct OffenCounts {
    /// With me.
    pub mine: u32,
    /// With others.
    pub others: u32,
    pub rev: Rev,
}

/// One channel in the pulse.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ChannelPulse {
    pub id: ChannelId,
    /// Absent while the channel has no message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seq: Option<Seq>,
    /// Messages after my read cursor.
    pub unread: u32,
    /// Something in it waits on me.
    pub waiting: bool,
}

/// The revisions of the resources the pulse watches. A resource whose
/// source is down has none, and its section says why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct PulseRevs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glance: Option<Rev>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Rev>,
}

/// The state of each source the console reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Sections {
    pub chat: SectionState,
    pub delivery: SectionState,
    pub insight: SectionState,
}

/// `stale`: the last answer is older than its refresh interval.
/// `unavailable`: the source did not answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum SectionState {
    Ok,
    Stale,
    Unavailable,
}
