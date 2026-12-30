//! The error envelope: handlers return an [`ApiError`], and the request
//! frame writes it as `{"error": {"code", "message", "fields", "requestId"}}`,
//! since only the frame knows the request's id.

use std::collections::BTreeMap;

use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use portal_api::{ErrorBody, ErrorCode, ErrorEnvelope};

use crate::log::Op;
use crate::platform::PlatformError;
use crate::platform::wire::{ErrorCode as WireCode, OpSpec};

/// An error a handler answers with. Its message is a constant, so no
/// host, upstream or database text can reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    status: StatusCode,
    code: ErrorCode,
    message: &'static str,
    fields: Option<BTreeMap<String, String>>,
    cause: Option<&'static str>,
    op: Option<Op>,
    retry_after_s: Option<u32>,
}

impl ApiError {
    /// An error with the code's usual status.
    pub fn new(code: ErrorCode, message: &'static str) -> Self {
        Self {
            status: StatusCode::from_u16(code.status())
                .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            code,
            message,
            fields: None,
            cause: None,
            op: None,
            retry_after_s: None,
        }
    }

    /// The same error with a fixed name for the log line's `cause`, such
    /// as `csrf.origin`. Never sent to the client.
    #[must_use]
    pub fn with_cause(mut self, cause: &'static str) -> Self {
        self.cause = Some(cause);
        self
    }

    /// The log line's `cause`, if the handler named one.
    pub fn cause(&self) -> Option<&'static str> {
        self.cause
    }

    /// The same error with the capability op that failed, for the log
    /// line's `op`. Never sent to the client.
    #[must_use]
    pub fn with_op(mut self, spec: &OpSpec) -> Self {
        self.op = Some(Op::of(spec));
        self
    }

    /// The log line's `op`, if a capability call failed.
    pub fn op(&self) -> Option<Op> {
        self.op
    }

    /// When the client may retry, in whole seconds: the `Retry-After`
    /// header.
    pub fn retry_after_s(&self) -> Option<u32> {
        self.retry_after_s
    }

    /// The same error with a more precise status, such as 405 for
    /// `invalid`.
    #[must_use]
    pub fn with_status(mut self, status: StatusCode) -> Self {
        self.status = status;
        self
    }

    /// The same error with a `Retry-After` of `ms`, rounded up to whole
    /// seconds, for `rate-limited`.
    #[must_use]
    pub fn with_retry_after_ms(mut self, ms: u64) -> Self {
        self.retry_after_s = Some(u32::try_from(ms.div_ceil(1000).max(1)).unwrap_or(u32::MAX));
        self
    }

    /// The same error with a message per field path, for `invalid`.
    #[must_use]
    pub fn with_fields(mut self, fields: BTreeMap<String, String>) -> Self {
        self.fields = Some(fields);
        self
    }

    /// No such route or file.
    pub fn not_found() -> Self {
        Self::new(ErrorCode::NotFound, "not found")
    }

    /// A fault of the portal; the log line has the cause.
    pub fn internal() -> Self {
        Self::new(ErrorCode::Internal, "internal error")
    }

    /// A path that is malformed or could step outside the files.
    pub fn bad_path() -> Self {
        Self::new(ErrorCode::Invalid, "bad path")
    }

    /// A body above [`crate::MAX_BODY_BYTES`].
    pub fn too_large() -> Self {
        Self::new(ErrorCode::Invalid, "request body too large")
            .with_status(StatusCode::PAYLOAD_TOO_LARGE)
    }

    /// What an error status without an `ApiError` becomes, such as a
    /// rejection axum answers itself.
    pub fn for_status(status: StatusCode) -> Self {
        let code = ErrorCode::for_status(status.as_u16());
        Self::new(code, message_of(code)).with_status(status)
    }

    /// The code the client branches on.
    pub fn code(&self) -> ErrorCode {
        self.code
    }

    /// The HTTP status.
    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The envelope's JSON for the request `request_id`.
    pub fn envelope(&self, request_id: &str) -> Vec<u8> {
        let envelope = ErrorEnvelope {
            error: ErrorBody {
                code: self.code,
                message: self.message.to_owned(),
                fields: self.fields.clone(),
                request_id: request_id.to_owned(),
            },
        };
        // Plain strings serialise; if that ever failed, a fixed envelope.
        serde_json::to_vec(&envelope).unwrap_or_else(|_| {
            br#"{"error":{"code":"internal","message":"internal error","requestId":""}}"#.to_vec()
        })
    }
}

/// The portal's own message for a code: constant, so nothing a host or a
/// capability wrote reaches a client.
fn message_of(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::Unauthenticated => "not signed in",
        ErrorCode::Forbidden => "forbidden",
        ErrorCode::NotFound => "not found",
        ErrorCode::Invalid => "invalid request",
        ErrorCode::Conflict => "conflict",
        ErrorCode::RateLimited => "too many requests",
        ErrorCode::Timeout => "timeout",
        ErrorCode::Unavailable => "unavailable",
        ErrorCode::Internal => "internal error",
        ErrorCode::Gone => "gone",
    }
}

/// A failed capability call as the browser sees it: the code and status
/// of [`PlatformError::code`] and [`PlatformError::status`], which hold
/// the one mapping, the portal's own message, and a refusal's
/// `retryAfterMs` as `Retry-After`, rounded up to whole seconds. The log
/// line gets the kind of failure as its `cause`; the capability's and the
/// host's text reach neither.
impl From<&PlatformError> for ApiError {
    fn from(error: &PlatformError) -> Self {
        let code = match error.code() {
            WireCode::Unauthenticated => ErrorCode::Unauthenticated,
            WireCode::Forbidden => ErrorCode::Forbidden,
            WireCode::NotFound => ErrorCode::NotFound,
            WireCode::Invalid => ErrorCode::Invalid,
            WireCode::Conflict => ErrorCode::Conflict,
            WireCode::RateLimited => ErrorCode::RateLimited,
            WireCode::Timeout => ErrorCode::Timeout,
            WireCode::Unavailable => ErrorCode::Unavailable,
            WireCode::Internal => ErrorCode::Internal,
            WireCode::Gone => ErrorCode::Gone,
        };
        let status =
            StatusCode::from_u16(error.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut api = Self::new(code, message_of(code))
            .with_status(status)
            .with_cause(platform_cause(error));
        if let PlatformError::Refused {
            retry_after_ms: Some(ms),
            ..
        } = error
        {
            api = api.with_retry_after_ms(u64::from(*ms));
        }
        api
    }
}

/// The log line's `cause` for a failed capability call: the kind only.
fn platform_cause(error: &PlatformError) -> &'static str {
    match error {
        PlatformError::Timeout => "platform.timeout",
        PlatformError::Absent | PlatformError::Unavailable(_) => "platform.unavailable",
        PlatformError::Denied(_) => "platform.denied",
        PlatformError::Malformed(_) => "platform.malformed",
        PlatformError::Refused { .. } => "platform.refused",
    }
}

impl From<PlatformError> for ApiError {
    fn from(error: PlatformError) -> Self {
        Self::from(&error)
    }
}

/// The status now; the body later, from the frame. The error travels in
/// the response's extensions.
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = self.status.into_response();
        if let Some(seconds) = self.retry_after_s {
            response
                .headers_mut()
                .insert(RETRY_AFTER, HeaderValue::from(seconds));
        }
        response.extensions_mut().insert(self);
        response
    }
}
