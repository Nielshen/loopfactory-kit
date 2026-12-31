//! The wire of the console's capability protocol, version 1: the op table,
//! the error codes, the reply envelope and the types every capability
//! shares. The source of truth is the protocol package
//! (`packages/console-protocol/v1/ops.v1.json` and `src/types.ts`);
//! `tests/platform.rs` holds this module to it. The op table is in
//! `ops.rs`; its items are re-exported here, so every path stays
//! `wire::<name>`.
//!
//! The rules, as in the package: field names camelCase, unit enums
//! kebab-case, times RFC 3339 strings in UTC, ids, revisions and cursors
//! strings, no integer above 2^32 - 1, optional fields absent rather than
//! `null`. A reply's unknown fields are ignored, so the platform can add a
//! field within v1; the server's own requests are typed, and their
//! types refuse unknown fields when read back in tests.
//!
//! A reply is parsed in two steps: serde checks the shape, then
//! [`Check`] the few rules serde cannot express and that the server
//! acts on (a URL it redirects to, a handle it puts in a cookie, a `rev`
//! that becomes an `ETag`). The guards of the protocol package check
//! everything; this is the server's own floor, not a copy of them.

use std::collections::BTreeMap;
use std::fmt;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// The wire major, in every subject.
pub const PROTOCOL: &str = "v1";

/// How long a caller waits for one reply: `replyWithinMs`.
pub const REPLY_WITHIN_MS: u64 = 2500;

/// A paged op's `limit` when the request has none. From the one source
/// the browser's API uses too, `portal_domain::page`.
pub const PAGE_DEFAULT_LIMIT: u32 = portal_domain::page::DEFAULT_LIMIT;
/// The largest `limit` a paged op takes.
pub const PAGE_MAX_LIMIT: u32 = portal_domain::page::MAX_LIMIT;

/// The session handle from the cookie; never in a subject, a log or a URL.
pub const HEADER_SESSION: &str = "Lf-Session";
/// The request's id; it comes back in `error.requestId`.
pub const HEADER_REQUEST_ID: &str = "Lf-Request-Id";
/// `1` on a call a person caused: only those extend the session's idle
/// time, so a pulse does not.
pub const HEADER_USER_INITIATED: &str = "Lf-User-Initiated";

mod ops;

pub use self::ops::{
    Capability, DELIVERY_DEPLOYMENTS, DELIVERY_NOTICES, DELIVERY_PROJECT, DELIVERY_PROJECTS,
    IDENTITY_LOGIN_BEGIN, IDENTITY_LOGIN_COMPLETE, IDENTITY_LOGOUT, IDENTITY_SESSION_GET,
    INSIGHT_ALERTS, INSIGHT_HEALTH, INSIGHT_MONITORING, INSIGHT_TASKS, OPS, OpKind, OpSpec,
    OpStatus, SECRETS_LIST, SECRETS_SET,
};

/// The closed list of the protocol's error codes, with the HTTP status a
/// server answers for each. A client branches on the code, never on
/// the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    Unauthenticated,
    Forbidden,
    NotFound,
    Invalid,
    Conflict,
    RateLimited,
    Timeout,
    Unavailable,
    Internal,
    /// This protocol major is retired; the console is too old.
    Gone,
}

impl ErrorCode {
    /// In the order of `ops.v1.json`.
    pub const ALL: [Self; 10] = [
        Self::Unauthenticated,
        Self::Forbidden,
        Self::NotFound,
        Self::Invalid,
        Self::Conflict,
        Self::RateLimited,
        Self::Timeout,
        Self::Unavailable,
        Self::Internal,
        Self::Gone,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unauthenticated => "unauthenticated",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not-found",
            Self::Invalid => "invalid",
            Self::Conflict => "conflict",
            Self::RateLimited => "rate-limited",
            Self::Timeout => "timeout",
            Self::Unavailable => "unavailable",
            Self::Internal => "internal",
            Self::Gone => "gone",
        }
    }

    /// The HTTP status of `ops.v1.json`'s `errors`.
    pub const fn status(self) -> u16 {
        match self {
            Self::Unauthenticated => 401,
            Self::Forbidden => 403,
            Self::NotFound => 404,
            Self::Invalid => 400,
            Self::Conflict => 409,
            Self::RateLimited => 429,
            Self::Timeout => 504,
            Self::Unavailable => 503,
            Self::Internal => 500,
            Self::Gone => 410,
        }
    }
}

/// A capability's refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    pub code: ErrorCode,
    /// For logs and support; never shown and never parsed.
    pub message: String,
    /// For `invalid`: a field path mapped to what is wrong with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<BTreeMap<String, String>>,
    /// The `Lf-Request-Id` of the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// For `rate-limited`: when a retry may come.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u32>,
}

/// A reply as it is on the wire: exactly one of `value`, `notModified` or
/// `error` must be there, which [`parse_reply`] checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope<T> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_modified: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

/// A reply that passed the envelope's rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply<T> {
    /// A value; `rev` exactly on read ops.
    Value { rev: Option<String>, value: T },
    /// A read op's answer when the caller's `ifRev` is still current.
    NotModified { rev: String },
    /// The capability refused.
    Error(ErrorBody),
}

/// What a read op answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Read<T> {
    /// The value at revision `rev`.
    Fresh { rev: String, value: T },
    /// The caller's `ifRev` is still current: the server answers `304`.
    NotModified { rev: String },
}

impl<T> Read<T> {
    /// The revision either way: the `ETag`'s source.
    pub fn rev(&self) -> &str {
        match self {
            Self::Fresh { rev, .. } | Self::NotModified { rev } => rev,
        }
    }
}

/// Why a reply breaks the protocol: the path and the rule. For logs only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem(pub String);

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

fn problem(path: &str, rule: &str) -> Problem {
    Problem(format!("{path}: {rule}"))
}

/// Parses `bytes` as the reply of `spec`: the shape through serde, then
/// the envelope's rules (exactly one of value, `notModified` or error;
/// `rev` exactly on read ops; `notModified` only `true` and only on read
/// ops), then the value's own [`Check`].
pub fn parse_reply<T: DeserializeOwned + Check>(
    spec: &OpSpec,
    bytes: &[u8],
) -> Result<Reply<T>, Problem> {
    let envelope: Envelope<T> =
        serde_json::from_slice(bytes).map_err(|e| problem("", &e.to_string()))?;
    let Envelope {
        rev,
        value,
        not_modified,
        error,
    } = envelope;
    match (value, not_modified, error) {
        (None, None, Some(error)) => match rev {
            Some(_) => Err(problem("rev", "an error carries no rev")),
            None => Ok(Reply::Error(error)),
        },
        (None, Some(not_modified), None) => {
            if !spec.if_rev {
                return Err(problem("notModified", "only read ops answer notModified"));
            }
            if !not_modified {
                return Err(problem("notModified", "expected true"));
            }
            Ok(Reply::NotModified {
                rev: read_rev(rev)?,
            })
        }
        (Some(value), None, None) => {
            let rev = if spec.if_rev {
                Some(read_rev(rev)?)
            } else if rev.is_some() {
                return Err(problem("rev", "only read ops carry a rev"));
            } else {
                None
            };
            value
                .check()
                .map_err(|p| problem(&format!("value.{}", p.0), "refused"))?;
            Ok(Reply::Value { rev, value })
        }
        _ => Err(problem(
            "",
            "expected exactly one of error, notModified or value",
        )),
    }
}

fn read_rev(rev: Option<String>) -> Result<String, Problem> {
    match rev {
        Some(rev) if is_token(&rev, 128) => Ok(rev),
        Some(_) => Err(problem("rev", "expected a token of printable ASCII")),
        None => Err(problem("rev", "required on a read op")),
    }
}

/// The rules of a reply value that serde cannot express and that the
/// server relies on. `Err` names the path of the first offence.
pub trait Check {
    fn check(&self) -> Result<(), Problem>;
}

/// Checks every item of `items`, naming the index in the path.
pub fn check_all<T: Check>(field: &str, items: &[T]) -> Result<(), Problem> {
    for (i, item) in items.iter().enumerate() {
        item.check()
            .map_err(|p| Problem(format!("{field}[{i}].{}", p.0)))?;
    }
    Ok(())
}

/// `Ok` if `ok`, else the problem at `path`.
pub fn require(ok: bool, path: &str) -> Result<(), Problem> {
    if ok {
        Ok(())
    } else {
        Err(Problem(path.to_owned()))
    }
}

/// Printable ASCII without spaces, 1 to `max` characters: ids, revisions,
/// cursors, tokens.
pub fn is_token(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

/// An absolute `https` URL without credentials, printable ASCII only. A
/// floor for what the server links or redirects to; stricter than a
/// URL parser (no upper-case scheme, no international host), which the
/// protocol's fixtures never need.
pub fn is_https(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    s.len() <= 4096 && is_token(s, 4096) && !authority.is_empty() && !authority.contains('@')
}

/// A session handle: 16 to 128 base64url characters. It goes into a
/// cookie and a header, so nothing else may pass.
pub fn is_handle(s: &str) -> bool {
    (16..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A path in the console: one leading `/`, never `//` or `/\`, printable
/// ASCII. Anything else could send the browser to another origin.
pub fn is_return_to(s: &str) -> bool {
    s.len() <= 2048
        && s.starts_with('/')
        && !s.starts_with("//")
        && !s.starts_with("/\\")
        && is_token(s, 2048)
}

/// An RFC 3339 time in UTC, as the protocol writes it.
pub type Timestamp = String;

/// Health as the console shows it; never colour alone, always a word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Health {
    Ok,
    Warn,
    Bad,
    Off,
    Unknown,
}

/// A link the console may show; `url` is absolute `https`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub label: String,
    pub url: String,
}

impl Check for Link {
    fn check(&self) -> Result<(), Problem> {
        require(is_https(&self.url), "url")
    }
}

/// A person or an agent named in a reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActorRef {
    pub id: String,
    pub name: String,
}

/// The body of an op that takes nothing: `{}`.
#[expect(
    clippy::empty_structs_with_brackets,
    reason = "serde writes a unit struct as `null`; the wire wants `{}`"
)]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

/// A read op's request that takes nothing but `ifRev`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
}
