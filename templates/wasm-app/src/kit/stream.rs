//! A NATS stream of the app: append with a message id, read back by
//! sequence. No scan and no consumer: what a request reads again, it
//! keeps in a key-value bucket, which one read answers.

use std::future::Future;

use super::KitError;

/// What the stream answered a publish with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Published {
    /// The message's sequence in the stream. For a duplicate, the sequence
    /// of the message stored first.
    pub seq: u64,
    /// The stream had a message with this id within its duplicate window,
    /// and stored nothing.
    pub duplicate: bool,
}

/// A message as the stream stored it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
    /// The subject it was published on.
    pub subject: String,
    /// Its sequence in the stream.
    pub seq: u64,
    /// The bytes published.
    pub body: Vec<u8>,
}

/// One stream of the app, named under `[capabilities] messaging` in
/// `app.toml`. The platform creates it, with its subjects, its limits and
/// its duplicate window; the app only appends and reads.
pub trait Stream: Send + Sync + 'static {
    /// Appends `body` on `subject` with the message id `msg_id`
    /// (`Nats-Msg-Id`). Within the stream's duplicate window, a second
    /// publish with the same id stores nothing and answers the first one's
    /// sequence, marked `duplicate`: a retry cannot append twice.
    fn publish(
        &self,
        subject: &str,
        msg_id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Published, KitError>> + Send;

    /// The message at `seq`, or `None` if there is none (never stored,
    /// deleted, or aged out by the stream's limits).
    fn get(&self, seq: u64) -> impl Future<Output = Result<Option<Stored>, KitError>> + Send;
}
