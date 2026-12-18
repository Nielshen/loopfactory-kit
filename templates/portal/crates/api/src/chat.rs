//! The chat: channels, messages by sequence, and read cursors.
//!
//! `GET /api/v1/chat/channels`, `GET …/channels/{id}/messages?after=&limit=`
//! (or `?before=` for history), `POST …/channels/{id}/messages` with the
//! client's message id as `Idempotency-Key`, `PUT …/channels/{id}/read`,
//! and the owner's `GET /api/v1/chat/export?after=` (NDJSON of
//! [`ChatExportLine`]).

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::common::{Actor, Link};
use crate::ids::{AlertId, ChannelId, Cursor, MessageId, ProjectId, Seq, Timestamp, UserId};
use crate::projects::{AlertSeverity, AlertState, DeploymentOutcome};
use crate::validate::{self, MAX_LIMIT, TEXT_MAX};

/// What a channel is about. There is no direct-message channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum ChannelKind {
    /// One per project.
    Project,
    /// Organisation-wide, such as `#plattform`.
    General,
}

/// The channels the user can read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ChannelList {
    pub items: Vec<Channel>,
}

/// A channel with its last sequence and my read cursor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: ChannelId,
    pub kind: ChannelKind,
    /// Such as `shop` or `plattform`.
    pub name: String,
    /// For a project channel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    /// Absent while the channel has no message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seq: Option<Seq>,
    /// The last sequence I read; absent before my first read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_seq: Option<Seq>,
    pub unread: u32,
}

/// The query of `GET …/messages`: `after` for new messages, `before` for
/// history, never both; neither gives the newest page.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessagesQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_seq))]
    pub after: Option<Seq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_seq), custom(not_both(self.after.is_some())))]
    pub before: Option<Seq>,
    /// 50 by default, 100 at most.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(range(min = 1, max = MAX_LIMIT))]
    pub limit: Option<u32>,
}

/// `before` is refused when `after` is given.
fn not_both(after: bool) -> impl FnOnce(&Option<Seq>, &()) -> garde::Result {
    move |before, ()| match (after, before) {
        (true, Some(_)) => Err(garde::Error::new("after and before exclude each other")),
        _ => Ok(()),
    }
}

/// A page of messages, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    pub items: Vec<Message>,
    /// The sequence to pass on to go on in the same direction.
    ///
    /// A page read with `after`, or the newest page, always carries it: the
    /// sequence of the newest message the component included, or the
    /// `after` it was given when there is nothing new. A client that drops
    /// a message of a later build still moves its cursor and its read mark
    /// past it. A page read with `before` (history) carries the sequence to
    /// pass as `before`, and has none at the start of the channel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<Seq>,
}

/// One message in a channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: MessageId,
    pub channel: ChannelId,
    pub seq: Seq,
    pub author: Actor,
    pub at: Timestamp,
    /// The message this one replies to, in a thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<MessageId>,
    /// Replies in its thread.
    pub replies: u32,
    pub body: MessageBody,
}

/// What a message says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum MessageBody {
    /// Text a person or an agent wrote.
    Text {
        text: String,
        /// The users it mentions.
        mentions: Vec<UserId>,
    },
    /// A deploy finished or failed: an event card, updated in place.
    Deploy {
        project: ProjectId,
        env: String,
        outcome: DeploymentOutcome,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commit: Option<String>,
    },
    /// An alert card, updated in place when its state changes.
    Alert {
        alert: AlertId,
        severity: AlertSeverity,
        state: AlertState,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        env: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        link: Option<Link>,
    },
}

/// The body of `POST …/messages`. The message id is the
/// `Idempotency-Key` header.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendMessageRequest {
    /// 1 to 4000 characters, not blank.
    #[garde(length(chars, min = 1, max = TEXT_MAX), custom(validate::text))]
    pub text: String,
    /// Reply in this message's thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_message))]
    pub reply_to: Option<MessageId>,
    /// The users the text mentions, at most 20 ids; each finds the message
    /// in Offen. Absent: none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_mentions))]
    pub mentions: Option<Vec<UserId>>,
}

/// The body of `PUT …/read`: the last sequence I read. The later
/// sequence wins.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadCursorRequest {
    #[garde(custom(validate::seq))]
    pub seq: Seq,
}

/// My read cursor after the write.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ReadCursor {
    pub channel: ChannelId,
    pub seq: Seq,
}

/// The query of `GET /api/v1/chat/export`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatExportQuery {
    /// The cursor of the previous page's `next` line; none on the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::cursor))]
    pub after: Option<Cursor>,
}

/// One line of the export, which is newline-delimited JSON: the
/// organisation's messages in the order the stream holds them, then
/// `next` with the cursor of the following page, or `end` after the last.
/// A page without its `next` or `end` line was cut off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(
    not(target_arch = "wasm32"),
    expect(
        clippy::large_enum_variant,
        reason = "a line is built, written and dropped one at a time; a box would only add an allocation"
    )
)]
pub enum ChatExportLine {
    /// A message as it was sent: a thread's position and reply count are
    /// the page's, not the history's, and are not exported.
    Message {
        /// Its sequence in the stream, which orders the export.
        stream_seq: Seq,
        id: MessageId,
        channel: ChannelId,
        author: Actor,
        at: Timestamp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_to: Option<MessageId>,
        body: MessageBody,
    },
    /// A message the stream holds that this build cannot read.
    Unreadable { stream_seq: Seq },
    /// More follows: pass `cursor` as `after`.
    Next { cursor: Cursor },
    /// Nothing follows.
    End,
}
