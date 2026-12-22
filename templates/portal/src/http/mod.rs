//! HTTP: the request frame around the axum router.
//!
//! `crate::server` reads a request off the wire, body and all, and calls
//! [`handle`]. The frame then, for every request:
//!
//! 1. makes the request id and a fresh style nonce, or answers 500 when
//!    the host has no secure randomness (fail closed, never zeros);
//! 2. refuses what the server could not serve ([`Unserved`]), an oversized
//!    body (413) and a path that is malformed or could step outside the
//!    files (400), before any routing;
//! 3. parses the settings, or answers 500;
//! 4. calls the router as a `tower_service::Service`, the raw path
//!    unchanged; inside it, the CSRF middleware ([`csrf`]) runs before
//!    every route and the fallback;
//! 5. writes every error as the envelope, with the request id;
//! 6. sets the security headers, `Lf-Request-Id`, `Lf-Build`, and
//!    `no-store` on errors and the API;
//! 7. writes one log line.

pub mod csrf;
pub mod error;
pub mod etag;
pub mod page;
pub mod query;
pub mod request_id;
pub mod router;
pub mod routes;
pub mod security;
pub mod session;
pub mod static_files;

use std::sync::Arc;

use axum::body::{Body, HttpBody as _};
use axum::extract::MatchedPath;
use axum::http::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderName, HeaderValue, Method, Request, Response, StatusCode};
use axum::response::IntoResponse;
use portal_api::ErrorCode;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use self::error::ApiError;
use self::request_id::RequestId;
use self::security::StyleNonce;
use self::static_files::{CACHE_NO_STORE, decode_path, is_api};
use crate::ambient::NoRandomness;
use crate::assets::Asset;
use crate::kit::Host;
use crate::log::{self, Op, RequestOutcome};
use crate::settings::{BUILD, Settings};
use crate::{Ambient, MAX_BODY_BYTES};

/// The header with the build's id.
pub const BUILD_HEADER: &str = "lf-build";

/// Put on the request by `crate::server` when the body was longer than
/// [`MAX_BODY_BYTES`] and was not read: the frame answers 413.
#[derive(Debug, Clone, Copy)]
pub struct BodyTooLarge;

/// Put on the request by `crate::server` when its body broke off or was not
/// valid HTTP: the frame answers 400.
#[derive(Debug, Clone, Copy)]
pub struct Malformed;

/// Put on an answer whose body is the same memory for every client: a file.
/// `crate::server` does not count it among the answers it holds.
#[derive(Debug, Clone, Copy)]
pub struct SharedBody;

/// Put on every request by `crate::server`: the places for exports, which
/// all requests share. An export takes one before it reads the first
/// message, since each is megabytes in the making.
#[derive(Debug, Clone)]
pub struct Exports(Arc<Semaphore>);

impl Exports {
    /// `count` places.
    pub fn new(count: usize) -> Self {
        Self(Arc::new(Semaphore::new(count)))
    }

    /// A place, or the 503 when all are taken.
    pub fn place(&self) -> Result<ExportPlace, ApiError> {
        let place = Arc::clone(&self.0).try_acquire_owned();
        place
            .map(|permit| ExportPlace(Arc::new(permit)))
            .map_err(|_full| Unserved::Overloaded.error())
    }
}

/// Put on an export's answer, for `crate::server` to keep until the last
/// byte is sent; free again once dropped.
#[derive(Debug, Clone)]
pub struct ExportPlace(
    #[expect(dead_code, reason = "held for its drop alone")] Arc<OwnedSemaphorePermit>,
);

/// Put on the request by `crate::server` when it could not be served. The
/// frame answers it without the router, so the answer has the envelope, the
/// headers and the log line of every other one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unserved {
    /// The body did not arrive in time: 408.
    SlowBody,
    /// As many requests as the server takes at once are running: 503.
    Overloaded,
    /// The handler did not answer in time and was stopped: 504.
    Expired,
    /// The handler panicked: 500.
    Panicked,
}

impl Unserved {
    /// The answer, with the log line's `cause`.
    fn error(self) -> ApiError {
        match self {
            Self::SlowBody => ApiError::new(ErrorCode::Timeout, "timeout")
                .with_status(StatusCode::REQUEST_TIMEOUT)
                .with_cause("server.slow-body"),
            Self::Overloaded => ApiError::new(ErrorCode::Unavailable, "unavailable")
                .with_retry_after_ms(1000)
                .with_cause("server.overloaded"),
            Self::Expired => {
                ApiError::new(ErrorCode::Timeout, "timeout").with_cause("server.expired")
            }
            Self::Panicked => ApiError::internal().with_cause("server.panicked"),
        }
    }
}

/// Handles one request. Never fails: every error becomes a response, and
/// every response carries the frame's headers.
pub async fn handle<H: Host + Ambient>(
    host: Arc<H>,
    assets: &'static [Asset],
    request: Request<Body>,
) -> Response<Body> {
    let started = host.monotonic_ns();
    let inbound_request_id = request_id::inbound(request.headers());
    let (request_id, nonce) = match fresh_ids(&*host) {
        Ok((request_id, nonce)) => (request_id, Some(nonce)),
        Err(NoRandomness) => (RequestId::none(), None),
    };
    let method = request.method().clone();
    let api = is_api(request.uri().path());

    let mut cause = None;
    let mut response = if nonce.is_none() {
        cause = Some("random");
        ApiError::internal().into_response()
    } else if let Some(unserved) = request.extensions().get::<Unserved>() {
        unserved.error().into_response()
    } else if body_too_large(&request) {
        ApiError::too_large().into_response()
    } else if request.extensions().get::<Malformed>().is_some()
        || decode_path(request.uri().path()).is_none()
    {
        ApiError::bad_path().into_response()
    } else {
        let (response, failed) = routed(&host, assets, request, &request_id, nonce.as_ref()).await;
        cause = failed;
        response
    };

    let (code, refused_because, op) = finish(&mut response, &request_id, nonce.as_ref(), api);
    cause = cause.or(refused_because);
    if method == Method::HEAD {
        without_body(&mut response);
    }
    let route = response
        .extensions()
        .get::<MatchedPath>()
        .map_or("fallback", MatchedPath::as_str);
    log::request(
        &*host,
        &RequestOutcome {
            request_id: request_id.as_str(),
            inbound_request_id: inbound_request_id.as_deref(),
            method: &method,
            route,
            status: response.status().as_u16(),
            duration_ms: host.monotonic_ns().saturating_sub(started) / 1_000_000,
            code,
            cause,
            op,
        },
    );
    response
}

/// The router's answer to `request`, which gets the request id, the nonce
/// and the settings; 500 with the cause when the config does not parse.
async fn routed<H: Host + Ambient>(
    host: &Arc<H>,
    assets: &'static [Asset],
    mut request: Request<Body>,
    request_id: &RequestId,
    nonce: Option<&StyleNonce>,
) -> (Response<Body>, Option<&'static str>) {
    match Settings::from_config(host.config()) {
        Err(error) => (ApiError::internal().into_response(), Some(error.cause)),
        Ok(settings) => {
            let extensions = request.extensions_mut();
            extensions.insert(request_id.clone());
            if let Some(nonce) = nonce {
                extensions.insert(nonce.clone());
            }
            extensions.insert(settings);
            let router = router::router(Arc::clone(host), assets);
            (router::call(router, request).await, None)
        }
    }
}

/// The request id and the style nonce, both from secure randomness.
fn fresh_ids<H: Ambient + ?Sized>(host: &H) -> Result<(RequestId, StyleNonce), NoRandomness> {
    Ok((RequestId::new_v7(host)?, StyleNonce::generate(host)?))
}

fn body_too_large(request: &Request<Body>) -> bool {
    request.extensions().get::<BodyTooLarge>().is_some()
        || request
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<usize>().ok())
            .is_some_and(|length| length > MAX_BODY_BYTES)
}

/// The answer to a `HEAD`: that of the `GET`, its length too, without the
/// body.
fn without_body(response: &mut Response<Body>) {
    let body = std::mem::replace(response.body_mut(), Body::empty());
    let bodiless = matches!(
        response.status(),
        StatusCode::NO_CONTENT | StatusCode::NOT_MODIFIED
    );
    if let Some(length) = body.size_hint().exact()
        && !bodiless
    {
        let headers = response.headers_mut();
        headers.entry(CONTENT_LENGTH).or_insert(length.into());
    }
}

/// Writes the error envelope and the frame's headers; returns the error
/// code of an error response, the cause its handler named and the
/// capability op that failed.
fn finish(
    response: &mut Response<Body>,
    request_id: &RequestId,
    nonce: Option<&StyleNonce>,
    api: bool,
) -> (Option<ErrorCode>, Option<&'static str>, Option<Op>) {
    let status = response.status();
    let error = match response.extensions_mut().remove::<ApiError>() {
        Some(error) => Some(error),
        None if status.is_client_error() || status.is_server_error() => {
            Some(ApiError::for_status(status))
        }
        None => None,
    };
    if let Some(error) = &error {
        *response.body_mut() = Body::from(error.envelope(request_id.as_str()));
        let headers = response.headers_mut();
        headers.remove(CONTENT_LENGTH);
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }

    let headers = response.headers_mut();
    security::apply(headers, nonce);
    if let Ok(id) = HeaderValue::from_str(request_id.as_str()) {
        headers.insert(HeaderName::from_static(request_id::RESPONSE_HEADER), id);
    }
    headers.insert(
        HeaderName::from_static(BUILD_HEADER),
        HeaderValue::from_static(BUILD),
    );
    // An error is never cached; an API answer only when its route says so
    // (with an `ETag`).
    if error.is_some() || (api && !headers.contains_key(CACHE_CONTROL)) {
        headers.insert(CACHE_CONTROL, HeaderValue::from_static(CACHE_NO_STORE));
    }
    error.map_or((None, None, None), |error| {
        (Some(error.code()), error.cause(), error.op())
    })
}
