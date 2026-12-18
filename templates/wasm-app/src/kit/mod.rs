//! Thin adapters between the app and its host.
//!
//! The app is written against these traits and plain types, never against
//! a vendor's WIT. `crate::host` implements a trait once the component's
//! world imports what it needs: in `templates/wasm-app` all of them, on
//! `wasi:config` and `wasmcloud:nats`, but no `Stream`; in
//! `templates/portal` the `Bus`, the `Kv` and the `Stream`, on
//! `wasmcloud:nats`.
//! `kit::fake` implements them in memory for tests. Another host needs only
//! another implementation. This file, `stream.rs` and `fake.rs` are the
//! same in both templates; a test in the kit compares them.
//!
//! **The `Send` shape.** Every trait is `Send + Sync + 'static`, and every
//! async method is written `fn …(&self, …) -> impl Future<Output = …> + Send`.
//! An implementation may still write `async fn`; the compiler then checks
//! that its future is `Send`. The reason is `axum`: it runs a handler only if
//! the handler's future is `Send`, and a handler holds the host across its
//! awaits. A component is single-threaded, so nothing here runs on another
//! thread; the bound only lets the futures pass. `wit-bindgen` 0.60's import
//! futures are `Send`, so `crate::host` awaits them directly, with no
//! `unsafe` and no extra runtime. The fakes keep their state in
//! `Arc<Mutex<…>>` for the same reason.

pub mod fake;
pub mod http;
mod stream;

use std::fmt;
use std::future::Future;
use std::time::Duration;

pub use self::stream::{Published, Stored, Stream};

/// What can go wrong when the app talks to its host. The message is for
/// logs only: it can carry host details and must not reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KitError {
    /// The host refused: the grant does not cover this subject or bucket,
    /// or a header cannot go on the wire.
    Denied(String),
    /// Nobody answered in time.
    Timeout,
    /// Nobody listens on the subject.
    NoResponders,
    /// A conditional write lost: the key is at another revision now, the
    /// one carried here. That is 0 if the key was never written, and the
    /// delete's revision after a delete. Re-read and retry.
    RevisionMismatch(u64),
    /// The connection is down or the host failed.
    Unavailable(String),
}

impl fmt::Display for KitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Denied(what) => write!(f, "denied: {what}"),
            Self::Timeout => f.write_str("timeout"),
            Self::NoResponders => f.write_str("no responders"),
            Self::RevisionMismatch(current) => {
                write!(f, "revision mismatch: the key is at {current}")
            }
            Self::Unavailable(why) => write!(f, "unavailable: {why}"),
        }
    }
}

impl std::error::Error for KitError {}

/// Configuration the platform gives the app, read-only. Values come from
/// the app's deployment; a change reaches the app on its next start.
pub trait Config: Send + Sync + 'static {
    /// The value of `key`, or `None` if it is not set.
    fn get(&self, key: &str) -> Result<Option<String>, KitError>;
}

/// Request and reply over the message bus, to another app of the same
/// tenant or to a platform capability. The subject must be named in
/// `app.toml`: under `[[call]]`, or through `[capabilities] platform`.
pub trait Bus: Send + Sync + 'static {
    /// A request without headers.
    fn request(
        &self,
        subject: &str,
        body: Vec<u8>,
        timeout: Duration,
    ) -> impl Future<Output = Result<Vec<u8>, KitError>> + Send {
        self.request_with_headers(subject, &[], body, timeout)
    }

    /// A request that carries `headers` as `(name, value)` pairs, such as
    /// a request id. A name is printable ASCII without `:`, a value has no
    /// CR or LF; the host refuses anything else as `Denied`, before it
    /// reaches the wire.
    fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        timeout: Duration,
    ) -> impl Future<Output = Result<Vec<u8>, KitError>> + Send;
}

/// A value and the revision it was written at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// The bytes stored.
    pub value: Vec<u8>,
    /// Grows with every write to the bucket; starts at 1.
    pub revision: u64,
}

/// One key-value bucket of the app, named under `[capabilities.keyvalue]`
/// in `app.toml`.
///
/// State that two requests may change at once is written with `create` or
/// `update`, never read, changed and `put`: on `RevisionMismatch`, re-read,
/// re-apply and retry a few times, then answer `409`.
pub trait Kv: Send + Sync + 'static {
    /// The value of `key`, or `None` if it does not exist or was deleted.
    fn get(&self, key: &str) -> impl Future<Output = Result<Option<Vec<u8>>, KitError>> + Send;

    /// The value of `key` with its revision, or `None` if it does not exist
    /// or was deleted.
    fn get_revision(
        &self,
        key: &str,
    ) -> impl Future<Output = Result<Option<Entry>, KitError>> + Send;

    /// Writes `value`, whatever the key holds. Last write wins.
    fn put(&self, key: &str, value: Vec<u8>) -> impl Future<Output = Result<(), KitError>> + Send;

    /// Writes `value` only if `key` does not exist or was deleted; returns
    /// the new revision. `RevisionMismatch` with the current one if it
    /// exists.
    fn create(
        &self,
        key: &str,
        value: Vec<u8>,
    ) -> impl Future<Output = Result<u64, KitError>> + Send;

    /// Writes `value` only if `key` is still at `expected_revision` (0: never
    /// written); returns the new revision. `RevisionMismatch` with the
    /// current one if not.
    fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> impl Future<Output = Result<u64, KitError>> + Send;

    /// Deletes `key`; fine if it does not exist.
    fn delete(&self, key: &str) -> impl Future<Output = Result<(), KitError>> + Send;
}

/// Everything a request handler may use from its host.
pub trait Host: Send + Sync + 'static {
    /// The host's [`Config`].
    type Config: Config;
    /// The host's [`Bus`].
    type Bus: Bus;
    /// A bucket handle of the host's [`Kv`].
    type Kv: Kv;
    /// A stream handle of the host's [`Stream`].
    type Stream: Stream;

    /// The app's configuration.
    fn config(&self) -> &Self::Config;
    /// The bus, limited to the subjects the app was granted.
    fn bus(&self) -> &Self::Bus;
    /// The bucket `name`; the host refuses buckets the app was not granted.
    fn kv(&self, name: &str) -> Self::Kv;
    /// The stream `name`; the host refuses streams the app was not
    /// granted.
    fn stream(&self, name: &str) -> Self::Stream;
}
