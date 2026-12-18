//! Thin adapters between the app and its host.
//!
//! The app is written against these traits and plain types, never against
//! a vendor's WIT. `crate::host` implements them on wasmCloud
//! (`wasi:config`, `wasmcloud:nats`); `kit::fake` implements them in memory
//! for tests. Another host needs only another implementation.

pub mod fake;
pub mod http;

use std::fmt;
use std::time::Duration;

/// What can go wrong when the app talks to its host. The message is for
/// logs only: it can carry host details and must not reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KitError {
    /// The host refused: the grant does not cover this subject or bucket.
    Denied(String),
    /// Nobody answered in time.
    Timeout,
    /// Nobody listens on the subject.
    NoResponders,
    /// The connection is down or the host failed.
    Unavailable(String),
}

impl fmt::Display for KitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Denied(what) => write!(f, "denied: {what}"),
            Self::Timeout => f.write_str("timeout"),
            Self::NoResponders => f.write_str("no responders"),
            Self::Unavailable(why) => write!(f, "unavailable: {why}"),
        }
    }
}

impl std::error::Error for KitError {}

/// Configuration the platform gives the app, read-only. Values come from
/// the app's deployment; a change reaches the app on its next start.
pub trait Config {
    /// The value of `key`, or `None` if it is not set.
    fn get(&self, key: &str) -> Result<Option<String>, KitError>;
}

/// Request and reply over the message bus, to another app of the same
/// tenant. The subject must be named under `[[call]]` in `app.toml`.
#[allow(async_fn_in_trait)] // components are single-threaded; no Send bound
pub trait Bus {
    async fn request(
        &self,
        subject: &str,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError>;
}

/// One key-value bucket of the app, named under `[capabilities.keyvalue]`
/// in `app.toml`.
#[allow(async_fn_in_trait)]
pub trait Kv {
    /// The value of `key`, or `None` if it does not exist or was deleted.
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError>;
    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError>;
}

/// Everything a request handler may use from its host.
pub trait Host {
    type Config: Config;
    type Bus: Bus;
    type Kv: Kv;

    fn config(&self) -> &Self::Config;
    fn bus(&self) -> &Self::Bus;
    /// The bucket `name`; the host refuses buckets the app was not granted.
    fn kv(&self, name: &str) -> Self::Kv;
}
