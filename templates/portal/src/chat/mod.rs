//! The interim chat: messages in the NATS stream [`STREAM`], what
//! is read again in the key-value bucket [`BUCKET`].
//!
//! | Where | Key or subject | What |
//! |---|---|---|
//! | stream `chat` | `chat.<org>.<channel>.msg` | every message, published with the client's message id, so the stream drops a retry |
//! | bucket `chat-state` | `page.<org>.<channel>` | the channel's newest 200 messages (at most 512 KiB), the last position, and the ids of the last 200 it let go of; written with compare-and-set |
//! | | `cursor.<org>.<user>` | the user's read cursor per channel, and their sends of the last minute |
//! | | `pulse.<org>` | the organisation's last position per channel, its last stream sequence, its Offen revision, the revisions of `delivery` and `insight`, and per user a read counter and the Offen counts: everything the pulse reads ([`pulse`]) |
//! | | `offen.<org>.<user>` | the user's Offen actions: done, ignored, answered, taken back ([`offen`]) |
//! | | `mentions.<org>` | the organisation's mentions (at most 300), and which their holder settled ([`offen`]) |
//!
//! `<org>`, `<channel>` and `<user>` are ids made safe for a subject and a
//! key by [`portal_domain::chat::token`]. Every key and subject names the
//! organisation, so two organisations with a channel of the same id never
//! share it.
//!
//! **No scan on a polled path.** A page of messages is one read of
//! `page.<org>.<channel>`, the pulse one read of `pulse.<org>`, the read
//! cursors one read of `cursor.<org>.<user>`: one key-value get each, after
//! the host opens the bucket. Only a send touches the stream: one publish,
//! and one get when the stream says the message id is a duplicate.
//! `tests/chat_store.rs` counts it.
//!
//! **Positions.** A message's `seq` is its position in its channel, given
//! under the page's compare-and-set (`portal_domain::chat`), not the
//! stream's sequence, so a cursor never passes a message that joins later.
//! A read cursor never moves back, nor past the channel's last position.
//!
//! **A send** ([`ChatStore::send`]): the window answers a retry it holds at
//! once (the id of another sender's message is [`ChatError::IdTaken`]), and
//! refuses one it let go of ([`Sent::AgedOut`]). Otherwise the user's send
//! count goes up (30 a minute per user and organisation, a retried id
//! counted once, by compare-and-set on `cursor.<org>.<user>`), the message
//! is published, joins the window by compare-and-set, and the pulse record
//! takes its position. A send that fails after the publish is safe to retry
//! with the same id: the stream answers the first sequence and the window
//! takes the message then. A send refused as `IdTaken` after its publish
//! has used one of the 30. Between two attempts of a compare-and-set the
//! store pauses ([`Backoff`]; [`Jittered`] on the host's clock).
//!
//! **Message ids.** A message is its organisation, its channel and the
//! client's id: the stream gets [`stream_id`], so the same client id in
//! another channel or organisation is another message. Within one channel
//! an id posts once while the window holds it or remembers it (the last
//! 200 it let go of), or within the stream's duplicate window; after all
//! three it can post again. The platform sets the duplicate window when it
//! creates the stream; it must be at least a minute
//! ([`SEND_WINDOW_MS`](portal_domain::chat::SEND_WINDOW_MS)), or a key the
//! send count lets through as a retry could post again.
//!
//! **Interim.** The engine runs in tenant code and moves behind the
//! platform's `messaging` capability before the first outside tenant; its
//! history is declared discardable.
//!
//! **Layering.** This module uses `crate::kit`, `crate::ambient` (for the
//! pause), the API's chat types, `portal_domain`, `serde` and
//! `serde_json`, never `axum` or the host.

pub mod export;
pub mod offen;
pub mod page;
pub mod pulse;
pub mod store;

use std::fmt;

use portal_domain::chat::token;

pub use self::offen::{Act, Mention, OffenStore};
pub use self::page::PageRead;
pub use self::pulse::PulseRecord;
pub use self::store::{Backoff, ChatStore, Draft, Jittered, NoBackoff, Sent, Versioned};
use crate::kit::KitError;

/// The stream of every message, as `app.toml` names it under
/// `[capabilities] messaging`.
pub const STREAM: &str = "chat";

/// The bucket of pages, cursors and pulse records, as `app.toml` names it
/// under `[capabilities] keyvalue`.
pub const BUCKET: &str = "chat-state";

/// How often a compare-and-set write is tried before the request gives up.
pub const CAS_ATTEMPTS: usize = 8;

/// What can go wrong in the chat store. Messages are for logs only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatError {
    /// An id is empty, or a message id is not 1 to 128 of
    /// `A-Z a-z 0-9 . _ : -`.
    Invalid(&'static str),
    /// The message, encoded, is larger than
    /// [`MESSAGE_MAX_BYTES`](portal_domain::chat::MESSAGE_MAX_BYTES).
    TooLarge {
        /// Its encoded size.
        bytes: usize,
    },
    /// The message id belongs to a message of another sender or another
    /// channel. Nothing was posted.
    IdTaken,
    /// The user sent 30 messages in the last minute.
    RateLimited {
        /// When the next one is allowed.
        retry_after_ms: u64,
    },
    /// A compare-and-set write lost [`CAS_ATTEMPTS`] times in a row.
    Contended,
    /// A stored record does not decode: another build's format, or damage.
    Corrupt(String),
    /// The host failed.
    Host(KitError),
}

impl fmt::Display for ChatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(what) => write!(f, "invalid {what}"),
            Self::TooLarge { bytes } => write!(f, "message too large: {bytes} bytes"),
            Self::RateLimited { retry_after_ms } => {
                write!(f, "rate limited for {retry_after_ms} ms")
            }
            Self::IdTaken => f.write_str("message id taken by another message"),
            Self::Contended => f.write_str("compare-and-set lost too often"),
            Self::Corrupt(why) => write!(f, "corrupt record: {why}"),
            Self::Host(error) => write!(f, "host: {error}"),
        }
    }
}

impl std::error::Error for ChatError {}

impl From<KitError> for ChatError {
    fn from(error: KitError) -> Self {
        Self::Host(error)
    }
}

/// `name` as a token; `Invalid` naming `what` when it is empty.
fn checked(what: &'static str, name: &str) -> Result<String, ChatError> {
    if name.is_empty() {
        return Err(ChatError::Invalid(what));
    }
    Ok(token(name))
}

/// The subject an organisation's channel's messages are published on.
pub fn subject(org: &str, channel: &str) -> Result<String, ChatError> {
    Ok(format!(
        "chat.{}.{}.msg",
        checked("organisation", org)?,
        checked("channel", channel)?
    ))
}

/// The key of an organisation's channel's page.
pub fn page_key(org: &str, channel: &str) -> Result<String, ChatError> {
    Ok(format!(
        "page.{}.{}",
        checked("organisation", org)?,
        checked("channel", channel)?
    ))
}

/// The key of a user's read cursors and send count in an organisation.
pub fn cursor_key(org: &str, user: &str) -> Result<String, ChatError> {
    Ok(format!(
        "cursor.{}.{}",
        checked("organisation", org)?,
        checked("user", user)?
    ))
}

/// The message id an organisation's channel's message is published with:
/// the client's id, scoped, so that the stream, which drops a repeated id
/// stream-wide, never takes one channel's message for another's.
pub fn stream_id(org: &str, channel: &str, id: &str) -> Result<String, ChatError> {
    Ok(format!(
        "{}.{}.{id}",
        checked("organisation", org)?,
        checked("channel", channel)?
    ))
}

/// The key of an organisation's pulse record.
pub fn pulse_key(org: &str) -> Result<String, ChatError> {
    Ok(format!("pulse.{}", checked("organisation", org)?))
}

/// The key of a user's Offen actions in an organisation.
pub fn ledger_key(org: &str, user: &str) -> Result<String, ChatError> {
    Ok(format!(
        "offen.{}.{}",
        checked("organisation", org)?,
        checked("user", user)?
    ))
}

/// The key of an organisation's mentions.
pub fn mentions_key(org: &str) -> Result<String, ChatError> {
    Ok(format!("mentions.{}", checked("organisation", org)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_become_one_safe_token() {
        assert_eq!(subject("o-1", "c-shop").unwrap(), "chat.o-1.c-shop.msg");
        assert_eq!(subject("o-1", "a.b").unwrap(), "chat.o-1.a=2Eb.msg");
        assert_eq!(page_key("o-1", "c-shop").unwrap(), "page.o-1.c-shop");
        assert_eq!(cursor_key("o-1", "user:1").unwrap(), "cursor.o-1.user=3A1");
        assert_eq!(pulse_key("o-1").unwrap(), "pulse.o-1");
        assert_eq!(ledger_key("o-1", "u.1").unwrap(), "offen.o-1.u=2E1");
        assert_eq!(mentions_key("o-1").unwrap(), "mentions.o-1");
        assert_eq!(stream_id("o-1", "c-shop", "m1").unwrap(), "o-1.c-shop.m1");
        assert_eq!(page_key("o-1", ""), Err(ChatError::Invalid("channel")));
        assert_eq!(page_key("", "c"), Err(ChatError::Invalid("organisation")));
        assert_eq!(cursor_key("o-1", ""), Err(ChatError::Invalid("user")));
    }
}
