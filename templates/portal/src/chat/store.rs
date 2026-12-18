//! The chat store: sends, pages, read cursors and the pulse record, on the
//! kit's [`Kv`] and [`Stream`].
//!
//! Every record two requests may change at once is written with `create`
//! or `update` at the revision read, and on `RevisionMismatch` read again
//! and changed again, at most [`CAS_ATTEMPTS`] times.

use std::collections::BTreeMap;
use std::fmt;

use portal_api::{Actor, ChannelId, Message, MessageBody, MessageId, Timestamp};
use portal_domain::chat::{Admission, MESSAGE_MAX_BYTES, Placed, Send, SendLog, Window, later};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::page::{self, Entry, PageRead, StoredMessage};
use super::{BUCKET, CAS_ATTEMPTS, ChatError, STREAM, cursor_key, page_key, pulse_key, subject};
use crate::kit::{Host, KitError, Kv, Stream};

/// A message to send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    /// The organisation the channel belongs to.
    pub org: String,
    /// The channel.
    pub channel: ChannelId,
    /// The client's message id, the request's `Idempotency-Key`.
    pub id: MessageId,
    /// Who sends it.
    pub author: Actor,
    /// The message it replies to, in a thread.
    pub reply_to: Option<MessageId>,
    /// What it says.
    pub body: MessageBody,
}

/// What became of a send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Sent {
    /// Posted now.
    Posted(Message),
    /// The message id was posted before: the message as it stands, which
    /// is what the first send said, whatever the retry says.
    Replayed(Message),
    /// The message id was posted so long ago that the window, or the
    /// stream, let it go. Nothing was posted.
    AgedOut,
}

/// The organisation's record under `pulse.<org>`: the last position of
/// each channel. Fields this build does not know are kept as they are.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseRecord {
    /// The last position per channel id.
    #[serde(default)]
    pub channels: BTreeMap<String, u64>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// A user's record under `cursor.<user>`: the read cursor per channel and
/// their sends of the last minute. Fields this build does not know are
/// kept as they are.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserRecord {
    #[serde(default)]
    reads: BTreeMap<String, u64>,
    #[serde(default)]
    sent: Vec<SentAt>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// One send in a [`UserRecord`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct SentAt {
    /// Unix milliseconds.
    at: u64,
    /// The client's message id.
    id: String,
}

/// `IdTaken` unless `first`, stored under a message id, and `retry`, sent
/// with it, come from the same sender to the same channel. The text may
/// differ: the first one stands.
fn same_send(first: &StoredMessage, retry: &StoredMessage) -> Result<(), ChatError> {
    if first.channel == retry.channel && first.author.id == retry.author.id {
        Ok(())
    } else {
        Err(ChatError::IdTaken)
    }
}

/// The chat store of one request.
pub struct ChatStore<H: Host> {
    kv: H::Kv,
    stream: H::Stream,
}

impl<H: Host> fmt::Debug for ChatStore<H> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ChatStore")
            .field("bucket", &BUCKET)
            .field("stream", &STREAM)
            .finish()
    }
}

/// A record and the revision it was read at; `None` if the key is absent.
struct Read<T> {
    value: T,
    revision: Option<u64>,
}

impl<H: Host> ChatStore<H> {
    /// The store on `host`'s bucket [`BUCKET`] and stream [`STREAM`].
    pub fn new(host: &H) -> Self {
        Self {
            kv: host.kv(BUCKET),
            stream: host.stream(STREAM),
        }
    }

    /// Sends `draft` at `now_ms` (Unix milliseconds). See the
    /// [module](super) for the steps.
    pub async fn send(&self, draft: Draft, now_ms: u64) -> Result<Sent, ChatError> {
        let subject = subject(&draft.org, draft.channel.as_str())?;
        let page_key = page_key(&draft.org, draft.channel.as_str())?;
        let cursor_key = cursor_key(&draft.org, draft.author.id.as_str())?;
        let pulse_key = pulse_key(&draft.org)?;
        let draft_id = draft.id.clone();
        let stored = StoredMessage {
            id: draft.id,
            channel: draft.channel,
            author: draft.author,
            at: Timestamp(crate::log::rfc3339_ms(now_ms)),
            reply_to: draft.reply_to,
            body: draft.body,
        };
        let body =
            serde_json::to_vec(&stored).map_err(|e| ChatError::Corrupt(format!("message: {e}")))?;
        if body.len() > MESSAGE_MAX_BYTES {
            return Err(ChatError::TooLarge { bytes: body.len() });
        }

        let current = self.read_page(&page_key).await?;
        if let Some(placed) = current.value.find(draft_id.as_str()) {
            same_send(&placed.item.message, &stored)?;
            let replayed = page::message(placed);
            // The pulse may have missed it if the first request died.
            self.raise_pulse(&pulse_key, stored.channel.as_str(), placed.seq)
                .await?;
            return Ok(Sent::Replayed(replayed));
        }
        if current.value.admit(draft_id.as_str()) == Admission::AgedOut {
            return Ok(Sent::AgedOut);
        }
        self.count_send(&cursor_key, draft_id.as_str(), now_ms)
            .await?;

        let published = self
            .stream
            .publish(&subject, draft_id.as_str(), body)
            .await?;
        let message = if published.duplicate {
            let Some(first) = self.stream.get(published.seq).await? else {
                return Ok(Sent::AgedOut);
            };
            let first: StoredMessage = serde_json::from_slice(&first.body)
                .map_err(|e| ChatError::Corrupt(format!("stream message: {e}")))?;
            same_send(&first, &stored)?;
            first
        } else {
            stored
        };
        let channel = message.channel.clone();
        let entry = Entry {
            stream_seq: published.seq,
            replies: 0,
            message,
        };
        let (sent, seq) = self.join(&page_key, current, entry).await?;
        if let Some(seq) = seq {
            self.raise_pulse(&pulse_key, channel.as_str(), seq).await?;
        }
        Ok(sent)
    }

    /// The newest `limit` messages of the organisation's `channel`, or with
    /// `after` the first `limit` after it. One key-value read.
    pub async fn page(
        &self,
        org: &str,
        channel: &ChannelId,
        after: Option<u64>,
        limit: usize,
    ) -> Result<PageRead, ChatError> {
        let window = self
            .read_page(&page_key(org, channel.as_str())?)
            .await?
            .value;
        Ok(PageRead::of(&window, &window.forward(after, limit)))
    }

    /// The `limit` messages of the organisation's `channel` before
    /// `before`. One key-value read.
    pub async fn history(
        &self,
        org: &str,
        channel: &ChannelId,
        before: u64,
        limit: usize,
    ) -> Result<PageRead, ChatError> {
        let window = self
            .read_page(&page_key(org, channel.as_str())?)
            .await?
            .value;
        Ok(PageRead::of(&window, &window.backward(before, limit)))
    }

    /// The organisation's pulse record; empty before the first message.
    /// One key-value read.
    pub async fn pulse(&self, org: &str) -> Result<PulseRecord, ChatError> {
        Ok(self.read(&pulse_key(org)?).await?.value)
    }

    /// The user's read cursor per channel id of the organisation. One
    /// key-value read.
    pub async fn cursors(&self, org: &str, user: &str) -> Result<BTreeMap<String, u64>, ChatError> {
        let record: UserRecord = self.read(&cursor_key(org, user)?).await?.value;
        Ok(record.reads)
    }

    /// Moves the user's read cursor of the organisation's `channel` to
    /// `seq`, never back and never past the channel's last position;
    /// returns the cursor as it stands. Two key-value reads; without a
    /// change, nothing is written.
    pub async fn mark_read(
        &self,
        org: &str,
        user: &str,
        channel: &ChannelId,
        seq: u64,
    ) -> Result<u64, ChatError> {
        let key = cursor_key(org, user)?;
        let last = self
            .read_page(&page_key(org, channel.as_str())?)
            .await?
            .value
            .last();
        let channel = channel.as_str();
        let mut cursor = 0;
        self.change(&key, |record: &mut UserRecord| {
            let current = record.reads.get(channel).copied();
            cursor = later(current, seq.min(last));
            if current == Some(cursor) {
                return Ok(false);
            }
            record.reads.insert(channel.to_string(), cursor);
            Ok(true)
        })
        .await?;
        Ok(cursor)
    }

    /// Records the send of `id` in the user's record under `key`, or
    /// refuses it as `RateLimited`. A retry of an id counted in the last
    /// minute is not counted again.
    async fn count_send(&self, key: &str, id: &str, now_ms: u64) -> Result<(), ChatError> {
        self.change(key, |record: &mut UserRecord| {
            let sends = std::mem::take(&mut record.sent)
                .into_iter()
                .map(|sent| Send {
                    at_ms: sent.at,
                    key: sent.id,
                })
                .collect();
            let mut log = SendLog::new(sends);
            log.record(now_ms, id)
                .map_err(|retry_after_ms| ChatError::RateLimited { retry_after_ms })?;
            record.sent = log
                .sends()
                .iter()
                .map(|send| SentAt {
                    at: send.at_ms,
                    id: send.key.clone(),
                })
                .collect();
            Ok(true)
        })
        .await
    }

    /// Raises the channel's last position in the pulse record to `seq`.
    async fn raise_pulse(&self, key: &str, channel: &str, seq: u64) -> Result<(), ChatError> {
        self.change(key, |record: &mut PulseRecord| {
            let current = record.channels.get(channel).copied();
            let last = later(current, seq);
            if current == Some(last) {
                return Ok(false);
            }
            record.channels.insert(channel.to_string(), last);
            Ok(true)
        })
        .await
    }

    /// Adds `entry` to the window under `key` by compare-and-set, starting
    /// from `current`; with the message's position unless it aged out.
    async fn join(
        &self,
        key: &str,
        mut current: Read<Window<Entry>>,
        entry: Entry,
    ) -> Result<(Sent, Option<u64>), ChatError> {
        let id = entry.message.id.clone();
        for _ in 0..CAS_ATTEMPTS {
            let window = &mut current.value;
            match window.admit(id.as_str()) {
                Admission::Present(seq) => {
                    let Some(placed) = window.find(id.as_str()) else {
                        return Ok((Sent::AgedOut, None));
                    };
                    same_send(&placed.item.message, &entry.message)?;
                    return Ok((Sent::Replayed(page::message(placed)), Some(seq)));
                }
                Admission::AgedOut => return Ok((Sent::AgedOut, None)),
                Admission::Join => {}
            }
            let seq = window.push(entry.clone());
            let posted = page::message(&Placed {
                seq,
                item: entry.clone(),
            });
            if let Some(parent) = &entry.message.reply_to
                && let Some(parent) = window.find_mut(parent.as_str())
            {
                parent.item.replies = parent.item.replies.saturating_add(1);
            }
            page::trim(window);
            let bytes = page::encode(window)?;
            match self.write(key, bytes, current.revision).await {
                Ok(()) => return Ok((Sent::Posted(posted), Some(seq))),
                Err(KitError::RevisionMismatch(_)) => current = self.read_page(key).await?,
                Err(other) => return Err(other.into()),
            }
        }
        Err(ChatError::Contended)
    }

    async fn read_page(&self, key: &str) -> Result<Read<Window<Entry>>, ChatError> {
        Ok(match self.kv.get_revision(key).await? {
            None => Read {
                value: Window::default(),
                revision: None,
            },
            Some(entry) => Read {
                value: page::decode(&entry.value)?,
                revision: Some(entry.revision),
            },
        })
    }

    /// The JSON record under `key`, or its default when absent.
    async fn read<T: DeserializeOwned + Default>(&self, key: &str) -> Result<Read<T>, ChatError> {
        Ok(match self.kv.get_revision(key).await? {
            None => Read {
                value: T::default(),
                revision: None,
            },
            Some(entry) => Read {
                value: serde_json::from_slice(&entry.value)
                    .map_err(|e| ChatError::Corrupt(format!("{key}: {e}")))?,
                revision: Some(entry.revision),
            },
        })
    }

    /// Writes `bytes` under `key` if it is still at `revision`: `create`
    /// when it was absent.
    async fn write(
        &self,
        key: &str,
        bytes: Vec<u8>,
        revision: Option<u64>,
    ) -> Result<(), KitError> {
        match revision {
            None => self.kv.create(key, bytes).await.map(drop),
            Some(revision) => self.kv.update(key, bytes, revision).await.map(drop),
        }
    }

    /// Reads the JSON record under `key`, lets `apply` change it, and
    /// writes it by compare-and-set, again on a lost race. `apply` returns
    /// whether there is anything to write, or an error that ends it.
    async fn change<T, F>(&self, key: &str, mut apply: F) -> Result<(), ChatError>
    where
        T: Serialize + DeserializeOwned + Default,
        F: FnMut(&mut T) -> Result<bool, ChatError>,
    {
        for _ in 0..CAS_ATTEMPTS {
            let Read {
                mut value,
                revision,
            } = self.read::<T>(key).await?;
            if !apply(&mut value)? {
                return Ok(());
            }
            let bytes = serde_json::to_vec(&value)
                .map_err(|e| ChatError::Corrupt(format!("{key}: {e}")))?;
            match self.write(key, bytes, revision).await {
                Ok(()) => return Ok(()),
                Err(KitError::RevisionMismatch(_)) => {}
                Err(other) => return Err(other.into()),
            }
        }
        Err(ChatError::Contended)
    }
}
