//! The one error envelope, over HTTP and over NATS:
//! `{"error": {"code", "message", "fields", "requestId"}}`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The closed list of error codes. A client branches on the code and the
/// HTTP status, never on the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    /// No session, or it expired: sign in again.
    Unauthenticated,
    /// Signed in, but the role may not do this.
    Forbidden,
    /// No such route or resource.
    NotFound,
    /// The request is malformed: a path, a method, a body, a field.
    Invalid,
    /// The state changed underneath: a revision or idempotency clash.
    Conflict,
    /// Too many requests; `Retry-After` says when to try again.
    RateLimited,
    /// A dependency did not answer in time.
    Timeout,
    /// A dependency is down or answered nonsense.
    Unavailable,
    /// A fault of the portal itself; the log has the cause.
    Internal,
    /// The platform no longer serves this version: the console is too old.
    Gone,
}

impl ErrorCode {
    /// Every code, in the order of the list above.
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

    /// The code as it appears on the wire.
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

    /// The HTTP status a code is usually answered with. A handler may pick
    /// a more precise one: `invalid` also goes with 405, 413 and 415.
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

    /// The code for an error status that came without one, such as a
    /// rejection axum answers itself.
    pub const fn for_status(status: u16) -> Self {
        match status {
            401 => Self::Unauthenticated,
            403 => Self::Forbidden,
            404 => Self::NotFound,
            409 | 412 => Self::Conflict,
            410 => Self::Gone,
            429 => Self::RateLimited,
            504 => Self::Timeout,
            502 | 503 => Self::Unavailable,
            400..=499 => Self::Invalid,
            _ => Self::Internal,
        }
    }
}

/// The body of an error response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
pub struct ErrorEnvelope {
    /// The error itself.
    pub error: ErrorBody,
}

/// What went wrong, for the client and for support.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    /// What the client branches on.
    pub code: ErrorCode,
    /// For logs and support; the client shows its own sentence per code.
    /// Never host, upstream or database text.
    pub message: String,
    /// For `invalid`: a message per field path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<BTreeMap<String, String>>,
    /// The request's id, as in the `Lf-Request-Id` header and the log.
    pub request_id: String,
}
