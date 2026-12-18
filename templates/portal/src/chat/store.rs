//! The chat store: sends, pages, read cursors and the pulse record, on the
//! kit's [`Kv`] and [`Stream`].
//!
//! Every record two requests may change at once is written with `create`
//! or `update` at the revision read, and on `RevisionMismatch` read again
//! and changed again, at most [`CAS_ATTEMPTS`] times.

use std::collections::BTreeMap;
use std::fmt;
use std::future::Future;

use portal_api::{Actor, ChannelId, Message, MessageBody, MessageId, Timestamp};
use portal_domain::chat::{
    Admission, LoggedSend, MESSAGE_MAX_BYTES, Placed, SendLog, Window, backoff_ns, is_message_id,
    later,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::page::{self, Entry, PageRead, StoredMessage};
use super::pulse::PulseRecord;
use super::{
    BUCKET, CAS_ATTEMPTS, ChatError, STREAM, cursor_key, page_key, pulse_key, stream_id, subject,
};
use crate::ambient::Ambient;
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

/// A user's record under `cursor.<org>.<user>`: the read cursor per
/// channel of the organisation and their sends there in the last minute. Fields this build does not know are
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
    /// The message's [`stream_id`].
    id: String,
}

/// `draft` as the stream keeps it, sent at `now_ms`, and its JSON: at most
/// [`MESSAGE_MAX_BYTES`].
fn encode(draft: Draft, now_ms: u64) -> Result<(StoredMessage, Vec<u8>), ChatError> {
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
    Ok((stored, body))
}

/// The answer to `entry` when `window` holds its id at `seq` already: a
/// replay of the same send, aged out when the window no longer holds it.
fn replayed(
    window: &Window<Entry>,
    entry: &Entry,
    seq: u64,
) -> Result<(Sent, Option<u64>), ChatError> {
    let Some(placed) = window.find(entry.message.id.as_str()) else {
        return Ok((Sent::AgedOut, None));
    };
    same_send(&placed.item.message, &entry.message)?;
    Ok((Sent::Replayed(page::message(placed)), Some(seq)))
}

/// `IdTaken` unless `first`, stored under a message id, and `retry`, sent
/// with it, come from the same sender to the same channel. The text may
/// differ: the first one stands. (The organisation is in the page's key and
/// in the subject, which the caller compares.)
fn same_send(first: &StoredMessage, retry: &StoredMessage) -> Result<(), ChatError> {
    if first.channel == retry.channel && first.author.id == retry.author.id {
        Ok(())
    } else {
        Err(ChatError::IdTaken)
    }
}

/// What the store does between two attempts of a compare-and-set.
pub trait Backoff: Send + Sync {
    /// Waits after the `attempt`-th lost write, counted from 0.
    fn pause(&self, attempt: usize) -> impl Future<Output = ()> + Send;
}

/// No pause: tries again at once. For tests and tools.
#[derive(Debug, Clone, Copy, Default)]
pub struct NoBackoff;

impl Backoff for NoBackoff {
    fn pause(&self, _attempt: usize) -> impl Future<Output = ()> + Send {
        std::future::ready(())
    }
}

/// A pause of [`backoff_ns`] on the host's clock, jittered with its
/// randomness (half the ceiling when it has none).
#[derive(Debug)]
pub struct Jittered<'a, A>(pub &'a A);

impl<A: Ambient> Backoff for Jittered<'_, A> {
    fn pause(&self, attempt: usize) -> impl Future<Output = ()> + Send {
        let mut bytes = [0u8; 2];
        let random = match self.0.fill_random(&mut bytes) {
            Ok(()) => u16::from_le_bytes(bytes),
            Err(_) => u16::MAX / 2,
        };
        self.0.pause(backoff_ns(attempt, random))
    }
}

/// The chat store of one request.
pub struct ChatStore<H: Host, B = NoBackoff> {
    kv: H::Kv,
    pub(super) stream: H::Stream,
    backoff: B,
}

impl<H: Host, B> fmt::Debug for ChatStore<H, B> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ChatStore")
            .field("bucket", &BUCKET)
            .field("stream", &STREAM)
            .finish_non_exhaustive()
    }
}

/// A record and the revision it was read at, which a compare-and-set
/// starts from; `None` if the key is absent.
#[derive(Debug, Clone)]
pub struct Versioned<T> {
    /// The record.
    pub value: T,
    pub(super) revision: Option<u64>,
}

impl<H: Host> ChatStore<H> {
    /// The store on `host`'s bucket [`BUCKET`] and stream [`STREAM`],
    /// trying a lost compare-and-set again at once.
    pub fn new(host: &H) -> Self {
        Self {
            kv: host.kv(BUCKET),
            stream: host.stream(STREAM),
            backoff: NoBackoff,
        }
    }
}

#[expect(
    clippy::multiple_inherent_impl,
    reason = "the chat store's methods sit with their part: the export in export.rs, the pulse record in pulse.rs"
)]
impl<H: Host, B: Backoff> ChatStore<H, B> {
    /// The same store, pausing with `backoff` between two attempts of a
    /// compare-and-set; a request handler passes [`Jittered`] on its host.
    pub fn with_backoff<C: Backoff>(self, backoff: C) -> ChatStore<H, C> {
        ChatStore {
            kv: self.kv,
            stream: self.stream,
            backoff,
        }
    }

    /// Sends `draft` at `now_ms` (Unix milliseconds). See the
    /// [module](super) for the steps.
    pub async fn send(&self, draft: Draft, now_ms: u64) -> Result<Sent, ChatError> {
        if !is_message_id(draft.id.as_str()) {
            return Err(ChatError::Invalid("message id"));
        }
        if draft
            .reply_to
            .as_ref()
            .is_some_and(|parent| !is_message_id(parent.as_str()))
        {
            return Err(ChatError::Invalid("reply"));
        }
        let subject = subject(&draft.org, draft.channel.as_str())?;
        let msg_id = stream_id(&draft.org, draft.channel.as_str(), draft.id.as_str())?;
        let page_key = page_key(&draft.org, draft.channel.as_str())?;
        let cursor_key = cursor_key(&draft.org, draft.author.id.as_str())?;
        let pulse_key = pulse_key(&draft.org)?;
        let draft_id = draft.id.clone();
        let (stored, body) = encode(draft, now_ms)?;

        let current = self.read_page(&page_key).await?;
        if let Some(placed) = current.value.find(draft_id.as_str()) {
            same_send(&placed.item.message, &stored)?;
            let replayed = page::message(placed);
            // The pulse may have missed it if the first request died.
            self.raise_pulse(
                &pulse_key,
                stored.channel.as_str(),
                placed.seq,
                placed.item.stream_seq,
            )
            .await?;
            return Ok(Sent::Replayed(replayed));
        }
        if current.value.admit(draft_id.as_str()) == Admission::AgedOut {
            return Ok(Sent::AgedOut);
        }
        self.count_send(&cursor_key, &msg_id, now_ms).await?;

        let published = self.stream.publish(&subject, &msg_id, body).await?;
        let message = if published.duplicate {
            let Some(first) = self.first_send(published.seq, &subject, &stored).await? else {
                return Ok(Sent::AgedOut);
            };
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
            self.raise_pulse(&pulse_key, channel.as_str(), seq, published.seq)
                .await?;
        }
        Ok(sent)
    }

    /// The message the stream holds at `seq` for a publish it took as a
    /// duplicate: the first send of the id, which must be on `subject` and
    /// the same as `stored`; `None` once it aged out.
    async fn first_send(
        &self,
        seq: u64,
        subject: &str,
        stored: &StoredMessage,
    ) -> Result<Option<StoredMessage>, ChatError> {
        let Some(first) = self.stream.get(seq).await? else {
            return Ok(None);
        };
        if first.subject != subject {
            return Err(ChatError::IdTaken);
        }
        let first: StoredMessage = serde_json::from_slice(&first.body)
            .map_err(|e| ChatError::Corrupt(format!("stream message: {e}")))?;
        same_send(&first, stored)?;
        Ok(Some(first))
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

    /// The organisation's pulse record with its revision, for a write
    /// that starts from it ([`super::pulse`]). One key-value read.
    pub async fn pulse_versioned(&self, org: &str) -> Result<Versioned<PulseRecord>, ChatError> {
        self.read(&pulse_key(org)?).await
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
    /// change, or in a channel without messages, nothing is written. A
    /// cursor that moved raises the user's `reads` in the pulse record, so
    /// that the user's other tabs see their unread counts change.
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
        if last == 0 {
            // No message, nothing to have read: no entry for a channel id
            // that may not even exist.
            return Ok(0);
        }
        let channel = channel.as_str();
        let mut cursor = 0;
        let mut moved = false;
        self.change(&key, |record: &mut UserRecord| {
            let current = record.reads.get(channel).copied();
            cursor = later(current, seq.min(last));
            moved = current != Some(cursor);
            if moved {
                record.reads.insert(channel.to_owned(), cursor);
            }
            Ok(moved)
        })
        .await?;
        if moved {
            self.change(&pulse_key(org)?, |record: &mut PulseRecord| {
                record.read_by(user);
                Ok(true)
            })
            .await?;
        }
        Ok(cursor)
    }

    /// Records the send of `id` in the user's record under `key`, or
    /// refuses it as `RateLimited`. A retry of an id counted in the last
    /// minute is not counted again.
    async fn count_send(&self, key: &str, id: &str, now_ms: u64) -> Result<(), ChatError> {
        self.change(key, |record: &mut UserRecord| {
            let sends = std::mem::take(&mut record.sent)
                .into_iter()
                .map(|sent| LoggedSend {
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

    /// Raises the channel's last position in the pulse record to `seq`,
    /// and the organisation's last stream sequence to `stream_seq`.
    async fn raise_pulse(
        &self,
        key: &str,
        channel: &str,
        seq: u64,
        stream_seq: u64,
    ) -> Result<(), ChatError> {
        self.change(key, |record: &mut PulseRecord| {
            let current = record.channels.get(channel).copied();
            let last = later(current, seq);
            let stream = record.stream.max(stream_seq);
            if current == Some(last) && stream == record.stream {
                return Ok(false);
            }
            record.channels.insert(channel.to_owned(), last);
            record.stream = stream;
            Ok(true)
        })
        .await
    }

    /// Adds `entry` to the window under `key` by compare-and-set, starting
    /// from `current`; with the message's position unless it aged out.
    async fn join(
        &self,
        key: &str,
        mut current: Versioned<Window<Entry>>,
        entry: Entry,
    ) -> Result<(Sent, Option<u64>), ChatError> {
        let id = entry.message.id.clone();
        for attempt in 0..CAS_ATTEMPTS {
            let window = &mut current.value;
            match window.admit(id.as_str()) {
                Admission::Present(seq) => return replayed(window, &entry, seq),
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
                Ok(_) => return Ok((Sent::Posted(posted), Some(seq))),
                Err(KitError::RevisionMismatch(_)) => {
                    self.backoff.pause(attempt).await;
                    current = self.read_page(key).await?;
                }
                Err(other) => return Err(other.into()),
            }
        }
        Err(ChatError::Contended)
    }

    async fn read_page(&self, key: &str) -> Result<Versioned<Window<Entry>>, ChatError> {
        Ok(match self.kv.get_revision(key).await? {
            None => Versioned {
                value: Window::default(),
                revision: None,
            },
            Some(entry) => Versioned {
                value: page::decode(&entry.value)?,
                revision: Some(entry.revision),
            },
        })
    }

    /// The JSON record under `key`, or its default when absent.
    pub(super) async fn read<T: DeserializeOwned + Default>(
        &self,
        key: &str,
    ) -> Result<Versioned<T>, ChatError> {
        Ok(match self.kv.get_revision(key).await? {
            None => Versioned {
                value: T::default(),
                revision: None,
            },
            Some(entry) => Versioned {
                value: serde_json::from_slice(&entry.value)
                    .map_err(|e| ChatError::Corrupt(format!("{key}: {e}")))?,
                revision: Some(entry.revision),
            },
        })
    }

    /// Writes `bytes` under `key` if it is still at `revision`: `create`
    /// when it was absent. Returns the new revision.
    async fn write(
        &self,
        key: &str,
        bytes: Vec<u8>,
        revision: Option<u64>,
    ) -> Result<u64, KitError> {
        match revision {
            None => self.kv.create(key, bytes).await,
            Some(revision) => self.kv.update(key, bytes, revision).await,
        }
    }

    /// Reads the JSON record under `key`, lets `apply` change it, and
    /// writes it by compare-and-set, again on a lost race. `apply` returns
    /// whether there is anything to write, or an error that ends it.
    pub(super) async fn change<T, F>(&self, key: &str, apply: F) -> Result<(), ChatError>
    where
        T: Serialize + DeserializeOwned + Default,
        F: FnMut(&mut T) -> Result<bool, ChatError>,
    {
        self.change_from(key, None, apply).await.map(drop)
    }

    /// [`change`](Self::change), starting from `current` when the caller
    /// has just read it; returns the record as it stands after.
    pub(super) async fn change_from<T, F>(
        &self,
        key: &str,
        mut current: Option<Versioned<T>>,
        mut apply: F,
    ) -> Result<Versioned<T>, ChatError>
    where
        T: Serialize + DeserializeOwned + Default,
        F: FnMut(&mut T) -> Result<bool, ChatError>,
    {
        for attempt in 0..CAS_ATTEMPTS {
            let Versioned {
                mut value,
                revision,
            } = match current.take() {
                Some(read) => read,
                None => self.read::<T>(key).await?,
            };
            if !apply(&mut value)? {
                return Ok(Versioned { value, revision });
            }
            let bytes = serde_json::to_vec(&value)
                .map_err(|e| ChatError::Corrupt(format!("{key}: {e}")))?;
            match self.write(key, bytes, revision).await {
                Ok(written) => {
                    return Ok(Versioned {
                        value,
                        revision: Some(written),
                    });
                }
                Err(KitError::RevisionMismatch(_)) => self.backoff.pause(attempt).await,
                Err(other) => return Err(other.into()),
            }
        }
        Err(ChatError::Contended)
    }
}
