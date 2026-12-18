//! The error envelope: handlers return an [`ApiError`], and the request
//! frame writes it as `{"error": {"code", "message", "fields", "requestId"}}`,
//! since only the frame knows the request's id.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use portal_api::{ErrorBody, ErrorCode, ErrorEnvelope};

use crate::platform::PlatformError;
use crate::platform::wire::ErrorCode as WireCode;

/// An error a handler answers with. Its message is a constant, so no
/// host, upstream or database text can reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    status: StatusCode,
    code: ErrorCode,
    message: &'static str,
    fields: Option<BTreeMap<String, String>>,
    cause: Option<&'static str>,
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

    /// The same error with a more precise status, such as 405 for
    /// `invalid`.
    #[must_use]
    pub fn with_status(mut self, status: StatusCode) -> Self {
        self.status = status;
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
                message: self.message.to_string(),
                fields: self.fields.clone(),
                request_id: request_id.to_string(),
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
/// the one mapping, and the portal's own message. The capability's
/// message stays in the log.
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
        Self::new(code, message_of(code)).with_status(status)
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
        response.extensions_mut().insert(self);
        response
    }
}
