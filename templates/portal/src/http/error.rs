//! The error envelope: handlers return an [`ApiError`], and the request
//! frame writes it as `{"error": {"code", "message", "fields", "requestId"}}`,
//! since only the frame knows the request's id.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use portal_api::{ErrorBody, ErrorCode, ErrorEnvelope};

/// An error a handler answers with. Its message is a constant, so no
/// host, upstream or database text can reach a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    status: StatusCode,
    code: ErrorCode,
    message: &'static str,
    fields: Option<BTreeMap<String, String>>,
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
        }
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
        let message = match code {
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
        };
        Self::new(code, message).with_status(status)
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

/// The status now; the body later, from the frame. The error travels in
/// the response's extensions.
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = self.status.into_response();
        response.extensions_mut().insert(self);
        response
    }
}
