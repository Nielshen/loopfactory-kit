//! The platform capabilities `identity`, `delivery`, `insight` and
//! `secrets`, as clients on the kit's [`Bus`].
//!
//! A handler builds one [`Platform`] per request from the host, the
//! [`Caller`] and a [`Budget`], and calls it through the traits
//! [`Identity`], [`Delivery`], [`Insight`] and [`Secrets`]; tests and
//! later handlers can put fakes behind the same traits. Handlers never
//! build a subject or parse a reply themselves.
//!
//! **Timeouts nest.** Each call waits at most [`REPLY_WITHIN`] (2.5 s, the
//! protocol's `replyWithinMs`) and never past the handler's [`Budget`]
//! ([`HANDLER_BUDGET`], 8 s), which stays under the browser's 10 s
//! timeout, which stays under the host's response timeout (15 to 30 s).
//! Calls that do not depend on each other are joined and share the
//! budget. A call with less than [`MIN_CALL`] left is not sent: it fails
//! as a timeout at once. There is no retry here: the browser retries.
//!
//! **One error mapping.** Every failure is a [`PlatformError`], and
//! [`PlatformError::code`] and [`PlatformError::status`] are the only
//! place that decides what the browser sees (the guide's table):
//!
//! | From the bus | Status, code |
//! |---|---|
//! | timeout, or the budget spent | `504`, `timeout` |
//! | no responders | `503`, `unavailable`: [`PlatformError::Absent`], nobody got the call |
//! | disconnected, connection error | `503`, `unavailable` |
//! | denied by the grant, or a header the host refuses | `500`, `internal`: `app.toml` or the grant is wrong |
//! | a reply that breaks the protocol | `502`, `unavailable` |
//! | the capability's error envelope | its code's status of `ops.v1.json`; the message stays in the log |
//!
//! **Layering.** This module uses `crate::kit`, `serde` and `serde_json`
//! only, never `axum`, the API types or the host, so it can move into its
//! own crate unchanged once the kit is one (`tests/platform.rs` checks
//! it).
//!
//! **Docs.** Only the wire types go without doc comments: [`wire`] and
//! each capability's request and answer types, each with its own
//! `#[expect(missing_docs)]`. `packages/console-protocol` documents them.

pub mod delivery;
pub mod identity;
pub mod insight;
pub mod secrets;
#[expect(
    missing_docs,
    reason = "the capability protocol's wire types and op specs: packages/console-protocol (ops.v1.json, the scenario fixtures) documents each field, variant and op; a comment here says what the protocol does not"
)]
pub mod wire;

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;

pub use self::delivery::Delivery;
pub use self::identity::Identity;
pub use self::insight::Insight;
pub use self::secrets::Secrets;
use self::wire::{
    Capability, Check, ErrorCode, HEADER_REQUEST_ID, HEADER_SESSION, HEADER_USER_INITIATED, OpSpec,
    Read, Reply, is_handle, parse_reply,
};
use crate::kit::{Bus, Host, KitError};

/// The capabilities this server calls, in the order `app.toml` names
/// them under `[capabilities] platform`; a test holds the two equal.
/// `secrets` is not among them: a portal asks for it only when `app.toml`
/// adds the word (`crate::settings::asks_for`).
pub const CAPABILITIES: [Capability; 3] = [
    Capability::Identity,
    Capability::Delivery,
    Capability::Insight,
];

/// How long one call waits for its reply.
pub const REPLY_WITHIN: Duration = Duration::from_millis(wire::REPLY_WITHIN_MS);

/// How long all the calls of one request may take together.
pub const HANDLER_BUDGET: Duration = Duration::from_secs(8);

/// A call with less time than this left is not sent.
pub const MIN_CALL: Duration = Duration::from_millis(100);

/// A monotonic clock, for the budget. The server's `Ambient` is one.
pub trait Clock: Send + Sync + 'static {
    /// A monotonic instant in nanoseconds.
    fn monotonic_ns(&self) -> u64;
}

/// The time one request has left for its calls: a deadline on the
/// monotonic clock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Budget {
    deadline_ns: u64,
}

fn nanos(duration: Duration) -> u64 {
    u64::try_from(duration.as_nanos()).unwrap_or(u64::MAX)
}

impl Budget {
    /// `total` from `now_ns` on.
    pub fn starting(now_ns: u64, total: Duration) -> Self {
        Self {
            deadline_ns: now_ns.saturating_add(nanos(total)),
        }
    }

    /// The handler's budget, [`HANDLER_BUDGET`], from `now_ns` on.
    pub fn handler(now_ns: u64) -> Self {
        Self::starting(now_ns, HANDLER_BUDGET)
    }

    /// What is left at `now_ns`; zero once it is spent.
    pub fn remaining(self, now_ns: u64) -> Duration {
        Duration::from_nanos(self.deadline_ns.saturating_sub(now_ns))
    }

    /// The timeout of a call sent at `now_ns`: [`REPLY_WITHIN`], or what is
    /// left if that is less; `None` when less than [`MIN_CALL`] is left.
    pub fn call_timeout(self, now_ns: u64) -> Option<Duration> {
        let left = self.remaining(now_ns);
        (left >= MIN_CALL).then(|| left.min(REPLY_WITHIN))
    }
}

/// Who calls, for the headers of every call.
#[derive(Clone, PartialEq, Eq)]
pub struct Caller {
    /// The session handle from the cookie, if there is one.
    pub session: Option<String>,
    /// The request's id, sent as `Lf-Request-Id`.
    pub request_id: String,
    /// A person caused this request: sent as `Lf-User-Initiated: 1`.
    pub user_initiated: bool,
}

/// The handle never reaches a log, not even through `{:?}`.
impl fmt::Debug for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Caller")
            .field("session", &self.session.as_ref().map(|_| "…"))
            .field("request_id", &self.request_id)
            .field("user_initiated", &self.user_initiated)
            .finish()
    }
}

/// Why a call failed. The strings are for the log line only: they can
/// carry host or capability details and never reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlatformError {
    /// No reply within the call's timeout, or the handler's budget is
    /// spent.
    Timeout,
    /// Nobody serves the subject: no capability got the call.
    Absent,
    /// The connection is down, or no clear answer came.
    Unavailable(String),
    /// The host refused the subject or a header: `app.toml`, the grant
    /// or the server is wrong.
    Denied(String),
    /// A reply that breaks the protocol.
    Malformed(String),
    /// The capability's error envelope.
    Refused {
        /// The envelope's code.
        code: ErrorCode,
        /// The envelope's message: for the log, never for the browser.
        message: String,
        /// When to try again, if the capability said.
        retry_after_ms: Option<u32>,
    },
}

impl PlatformError {
    /// The error code the browser gets.
    pub fn code(&self) -> ErrorCode {
        match self {
            Self::Timeout => ErrorCode::Timeout,
            Self::Absent | Self::Unavailable(_) | Self::Malformed(_) => ErrorCode::Unavailable,
            Self::Denied(_) => ErrorCode::Internal,
            Self::Refused { code, .. } => *code,
        }
    }

    /// The HTTP status the browser gets.
    pub fn status(&self) -> u16 {
        match self {
            Self::Malformed(_) => 502,
            Self::Timeout
            | Self::Absent
            | Self::Unavailable(_)
            | Self::Denied(_)
            | Self::Refused { .. } => self.code().status(),
        }
    }

    fn unauthenticated(why: &str) -> Self {
        Self::Refused {
            code: ErrorCode::Unauthenticated,
            message: why.to_owned(),
            retry_after_ms: None,
        }
    }
}

impl fmt::Display for PlatformError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Timeout => f.write_str("timeout"),
            Self::Absent => f.write_str("unavailable: no responders"),
            Self::Unavailable(why) => write!(f, "unavailable: {why}"),
            Self::Denied(why) => write!(f, "denied: {why}"),
            Self::Malformed(why) => write!(f, "malformed reply: {why}"),
            Self::Refused { code, message, .. } => {
                write!(f, "refused: {}: {message}", code.as_str())
            }
        }
    }
}

impl std::error::Error for PlatformError {}

impl From<KitError> for PlatformError {
    fn from(error: KitError) -> Self {
        match error {
            KitError::Timeout => Self::Timeout,
            KitError::NoResponders => Self::Absent,
            KitError::Unavailable(why) => Self::Unavailable(why),
            KitError::Denied(why) => Self::Denied(why),
            KitError::RevisionMismatch(_) => {
                Self::Unavailable("a revision mismatch on a request".into())
            }
        }
    }
}

/// The capability clients of one request, on the host's bus.
#[derive(Debug)]
pub struct Platform<H> {
    host: Arc<H>,
    caller: Caller,
    budget: Budget,
}

impl<H: Host + Clock> Platform<H> {
    /// The clients for one request of `caller`, within `budget`.
    pub fn new(host: Arc<H>, caller: Caller, budget: Budget) -> Self {
        Self {
            host,
            caller,
            budget,
        }
    }

    /// Sends one call and parses its reply; a refusal is an `Err`.
    async fn call<Req, V>(&self, spec: &OpSpec, request: &Req) -> Result<Reply<V>, PlatformError>
    where
        Req: Serialize + Sync,
        V: DeserializeOwned + Check,
    {
        let mut headers = vec![(HEADER_REQUEST_ID, self.caller.request_id.as_str())];
        if spec.session {
            // A handle that could not be one is never sent: it is a
            // forged cookie, not a fault of the platform.
            match self.caller.session.as_deref() {
                Some(handle) if is_handle(handle) => headers.push((HEADER_SESSION, handle)),
                Some(_) => return Err(PlatformError::unauthenticated("not a session handle")),
                None => return Err(PlatformError::unauthenticated("no session")),
            }
        }
        if self.caller.user_initiated {
            headers.push((HEADER_USER_INITIATED, "1"));
        }
        let timeout = self
            .budget
            .call_timeout(self.host.monotonic_ns())
            .ok_or(PlatformError::Timeout)?;
        let body = serde_json::to_vec(request)
            .map_err(|e| PlatformError::Denied(format!("request not serialisable: {e}")))?;
        let reply = self
            .host
            .bus()
            .request_with_headers(&spec.subject(), &headers, body, timeout)
            .await?;
        match parse_reply::<V>(spec, &reply) {
            Ok(Reply::Error(error)) => Err(PlatformError::Refused {
                code: error.code,
                message: error.message,
                retry_after_ms: error.retry_after_ms,
            }),
            Ok(reply) => Ok(reply),
            Err(problem) => Err(PlatformError::Malformed(format!(
                "{}: {problem}",
                spec.id()
            ))),
        }
    }

    /// A read op: a value at a revision, or not modified.
    async fn read<Req, V>(&self, spec: &OpSpec, request: &Req) -> Result<Read<V>, PlatformError>
    where
        Req: Serialize + Sync,
        V: DeserializeOwned + Check,
    {
        match self.call(spec, request).await? {
            Reply::Value {
                rev: Some(rev),
                value,
            } => Ok(Read::Fresh { rev, value }),
            Reply::NotModified { rev } => Ok(Read::NotModified { rev }),
            // `parse_reply` gives a read op's value its rev, and turns an
            // error into `Err` above.
            Reply::Value { rev: None, .. } | Reply::Error(_) => {
                Err(PlatformError::Malformed(format!("{}: no rev", spec.id())))
            }
        }
    }

    /// An op that is not a read: its value.
    async fn act<Req, V>(&self, spec: &OpSpec, request: &Req) -> Result<V, PlatformError>
    where
        Req: Serialize + Sync,
        V: DeserializeOwned + Check,
    {
        match self.call(spec, request).await? {
            Reply::Value { value, .. } => Ok(value),
            // `parse_reply` refuses `notModified` on an op that is not a
            // read, and turns an error into `Err` above.
            Reply::NotModified { .. } | Reply::Error(_) => Err(PlatformError::Malformed(format!(
                "{}: not a value",
                spec.id()
            ))),
        }
    }
}
