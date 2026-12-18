//! A channel's page as stored under `page.<channel>`, and as the API
//! answers it.
//!
//! The record is the domain's [`Window`] of [`Entry`]s, in JSON:
//!
//! ```json
//! { "v": 1, "last": 812, "droppedThrough": 612, "droppedStreamSeq": 4410,
//!   "items": [ { "seq": 613, "streamSeq": 4411, "replies": 0, "message": { … } } ] }
//! ```
//!
//! `message` is a [`StoredMessage`], the same bytes the stream holds.

use portal_api::{Actor, ChannelId, Message, MessageBody, MessageId, MessagePage, Seq, Timestamp};
use portal_domain::chat::{
    Keyed, Placed, Slice, WINDOW_MAX_BYTES, WINDOW_MESSAGES, Window, WindowParts,
};
use serde::{Deserialize, Serialize};

use super::ChatError;

/// The page record's format.
const FORMAT: u32 = 1;

/// What a page item adds to its message, encoded, at most: its position,
/// its stream sequence, its reply count and the field names.
const ITEM_OVERHEAD: usize = 96;

/// A message as published to the stream, and as a page keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    /// The client's message id, also the stream's `Nats-Msg-Id`.
    pub id: MessageId,
    /// The channel it was sent to.
    pub channel: ChannelId,
    /// Who sent it.
    pub author: Actor,
    /// When the component took it.
    pub at: Timestamp,
    /// The message it replies to, in a thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<MessageId>,
    /// What it says.
    pub body: MessageBody,
}

/// A message in a channel's window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Its sequence in the stream.
    pub stream_seq: u64,
    /// Replies in its thread that joined while it was in the window.
    pub replies: u32,
    /// The message.
    pub message: StoredMessage,
}

impl Keyed for Entry {
    fn key(&self) -> &str {
        self.message.id.as_str()
    }

    fn stream_seq(&self) -> u64 {
        self.stream_seq
    }
}

/// One item of the stored record.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item<M> {
    seq: u64,
    stream_seq: u64,
    #[serde(default)]
    replies: u32,
    message: M,
}

/// The stored record.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record<M> {
    v: u32,
    last: u64,
    #[serde(default)]
    dropped_through: u64,
    #[serde(default)]
    dropped_stream_seq: u64,
    items: Vec<Item<M>>,
}

/// The window stored in `bytes`.
pub fn decode(bytes: &[u8]) -> Result<Window<Entry>, ChatError> {
    let record: Record<StoredMessage> =
        serde_json::from_slice(bytes).map_err(|e| ChatError::Corrupt(format!("page: {e}")))?;
    if record.v != FORMAT {
        return Err(ChatError::Corrupt(format!("page format {}", record.v)));
    }
    let items = record
        .items
        .into_iter()
        .map(|item| Placed {
            seq: item.seq,
            item: Entry {
                stream_seq: item.stream_seq,
                replies: item.replies,
                message: item.message,
            },
        })
        .collect();
    Ok(Window::from_parts(WindowParts {
        items,
        last: record.last,
        dropped_through: record.dropped_through,
        dropped_stream_seq: record.dropped_stream_seq,
    }))
}

/// The bytes to store for `window`.
pub fn encode(window: &Window<Entry>) -> Result<Vec<u8>, ChatError> {
    let record = Record {
        v: FORMAT,
        last: window.last(),
        dropped_through: window.dropped_through(),
        dropped_stream_seq: window.dropped_stream_seq(),
        items: window
            .items()
            .iter()
            .map(|placed| Item {
                seq: placed.seq,
                stream_seq: placed.item.stream_seq,
                replies: placed.item.replies,
                message: &placed.item.message,
            })
            .collect(),
    };
    serde_json::to_vec(&record).map_err(|e| ChatError::Corrupt(format!("page: {e}")))
}

/// Keeps the newest [`WINDOW_MESSAGES`] messages, fewer if they would not
/// fit [`WINDOW_MAX_BYTES`].
pub fn trim(window: &mut Window<Entry>) {
    window.trim(WINDOW_MESSAGES, WINDOW_MAX_BYTES, |entry| {
        serde_json::to_vec(&entry.message).map_or(usize::MAX, |bytes| bytes.len()) + ITEM_OVERHEAD
    });
}

/// A message of the window as the API shows it.
pub fn message(placed: &Placed<Entry>) -> Message {
    let stored = &placed.item.message;
    Message {
        id: stored.id.clone(),
        channel: stored.channel.clone(),
        seq: Seq(placed.seq.to_string()),
        author: stored.author.clone(),
        at: stored.at.clone(),
        reply_to: stored.reply_to.clone(),
        replies: placed.item.replies,
        body: stored.body.clone(),
    }
}

/// A page read from a channel's window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageRead {
    /// The page as the API answers it. Read forward, `next_cursor` is
    /// always there (see [`MessagePage`]).
    pub page: MessagePage,
    /// Messages in the direction read have left the window: after the
    /// cursor, some came and went before this read; before it, the window
    /// holds no older ones although the channel has them.
    pub truncated: bool,
    /// The channel's last position.
    pub last: u64,
}

impl PageRead {
    /// The API's page of a slice of `window`.
    pub fn of(window: &Window<Entry>, slice: &Slice<'_, Entry>) -> Self {
        Self {
            page: MessagePage {
                items: slice.items.iter().map(message).collect(),
                next_cursor: slice.next_cursor.map(|seq| Seq(seq.to_string())),
            },
            truncated: slice.truncated,
            last: window.last(),
        }
    }
}

#[cfg(test)]
mod tests {
    use portal_api::{ActorKind, UserId};

    use super::*;

    fn stored(id: &str, text: &str) -> StoredMessage {
        StoredMessage {
            id: MessageId::from(id),
            channel: ChannelId::from("c-shop"),
            author: Actor {
                id: UserId::from("u-1"),
                kind: ActorKind::Human,
                name: "Niels".into(),
            },
            at: Timestamp::from("2026-12-18T09:30:00.250Z"),
            reply_to: None,
            body: MessageBody::Text {
                text: text.into(),
                mentions: Vec::new(),
            },
        }
    }

    fn entry(id: &str, stream_seq: u64, text: &str) -> Entry {
        Entry {
            stream_seq,
            replies: 0,
            message: stored(id, text),
        }
    }

    #[test]
    fn a_window_round_trips_through_its_record() {
        let mut window = Window::default();
        window.push(entry("m1", 4, "eins"));
        window.push(entry("m2", 9, "zwei"));
        window.trim(1, usize::MAX, |_| 0);
        let bytes = encode(&window).unwrap();
        assert_eq!(decode(&bytes).unwrap(), window);
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.starts_with(r#"{"v":1,"last":2,"droppedThrough":1,"droppedStreamSeq":4,"items":[{"seq":2,"streamSeq":9,"replies":0,"message":{"id":"m2""#), "{text}");
    }

    #[test]
    fn another_format_or_damage_is_corrupt() {
        assert!(matches!(
            decode(br#"{"v":2,"last":0,"items":[]}"#),
            Err(ChatError::Corrupt(_))
        ));
        assert!(matches!(decode(b"{"), Err(ChatError::Corrupt(_))));
    }

    #[test]
    fn the_window_keeps_two_hundred_and_fits_its_byte_cap() {
        let mut window = Window::default();
        for i in 0..250 {
            window.push(entry(&format!("m{i}"), i, "kurz"));
            trim(&mut window);
        }
        assert_eq!(window.items().len(), WINDOW_MESSAGES);
        assert_eq!(window.last(), 250);

        let long = "x".repeat(60 * 1024);
        for i in 0..20 {
            window.push(entry(&format!("l{i}"), 1000 + i, &long));
            trim(&mut window);
        }
        let bytes = encode(&window).unwrap();
        assert!(bytes.len() <= WINDOW_MAX_BYTES, "{}", bytes.len());
        assert!(window.items().len() >= 8);
    }
}
