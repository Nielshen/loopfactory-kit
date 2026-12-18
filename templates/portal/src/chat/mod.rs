//! The interim chat: messages in the NATS stream [`STREAM`], what
//! is read again in the key-value bucket [`BUCKET`].
//!
//! | Where | Key or subject | What |
//! |---|---|---|
//! | stream `chat` | `chat.<channel>.msg` | every message, published with the client's message id, so the stream drops a retry |
//! | bucket `chat-state` | `page.<channel>` | the channel's newest 200 messages (at most 512 KiB), written with compare-and-set |
//! | | `cursor.<user>` | the user's read cursor per channel, and their sends of the last minute |
//! | | `pulse.<org>` | the organisation's last position per channel, which the pulse reads |
//!
//! `<channel>`, `<user>` and `<org>` are ids made safe for a subject and a
//! key by [`portal_domain::chat::token`].
//!
//! **No scan on a polled path.** A page of messages is one read of
//! `page.<channel>`, the pulse one read of `pulse.<org>`, the read cursors
//! one read of `cursor.<user>`. Only a send touches the stream: one
//! publish, and one get when the stream says the message id is a
//! duplicate. `tests/chat_store.rs` counts it.
//!
//! **Positions.** A message's `seq` is its position in its channel, given
//! under the page's compare-and-set (`portal_domain::chat`), not the
//! stream's sequence, so a cursor never passes a message that joins later.
//!
//! **A send** ([`ChatStore::send`]): the window answers a retry it holds
//! at once (a message id of another sender or channel is
//! [`ChatError::IdTaken`]); otherwise the user's send count goes up (30 a minute, by
//! compare-and-set on `cursor.<user>`), the message is published, joins the
//! window by compare-and-set, and the pulse record takes its position. A
//! send that fails after the publish is safe to retry with the same id:
//! the stream answers the first sequence and the window takes the message
//! then.
//!
//! **Interim.** The engine runs in tenant code and moves behind the
//! platform's `messaging` capability before the first outside tenant; its
//! history is declared discardable. A message id is a duplicate within the
//! stream's duplicate window and while the window holds the message; the
//! platform sets that window when it creates the stream.
//!
//! **Layering.** This module uses `crate::kit`, the API's chat types,
//! `portal_domain`, `serde` and `serde_json`, never `axum` or the host.

pub mod page;
pub mod store;

use std::fmt;

use portal_domain::chat::token;

pub use self::page::PageRead;
pub use self::store::{ChatStore, Draft, PulseRecord, Sent};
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
    /// An id is empty: it cannot name a key or a subject.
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

/// The subject a channel's messages are published on.
pub fn subject(channel: &str) -> Result<String, ChatError> {
    Ok(format!("chat.{}.msg", checked("channel", channel)?))
}

/// The key of a channel's page.
pub fn page_key(channel: &str) -> Result<String, ChatError> {
    Ok(format!("page.{}", checked("channel", channel)?))
}

/// The key of a user's read cursors and send count.
pub fn cursor_key(user: &str) -> Result<String, ChatError> {
    Ok(format!("cursor.{}", checked("user", user)?))
}

/// The key of an organisation's pulse record.
pub fn pulse_key(org: &str) -> Result<String, ChatError> {
    Ok(format!("pulse.{}", checked("organisation", org)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_become_one_safe_token() {
        assert_eq!(subject("c-shop").unwrap(), "chat.c-shop.msg");
        assert_eq!(subject("a.b").unwrap(), "chat.a=2Eb.msg");
        assert_eq!(page_key("c-shop").unwrap(), "page.c-shop");
        assert_eq!(cursor_key("user:1").unwrap(), "cursor.user=3A1");
        assert_eq!(pulse_key("o-1").unwrap(), "pulse.o-1");
        assert_eq!(page_key(""), Err(ChatError::Invalid("channel")));
        assert_eq!(cursor_key(""), Err(ChatError::Invalid("user")));
    }
}
