//! The embedded UI, as the router's fallback.
//!
//! A path without a file extension that matches no file is a UI route and
//! gets `index.html`, except under `/assets/`, where a missing file stays
//! missing. `/api` and everything below it is never a file: an API path no
//! route matched is a JSON 404, also when it was percent-encoded.

use axum::body::Body;
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderValue, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};

use super::error::ApiError;
use super::security::{NONCE_PLACEHOLDER, StyleNonce};
use crate::assets::Asset;

/// `Cache-Control` of the content-hashed files Vite writes to `/assets/`.
pub const CACHE_IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// `Cache-Control` of every other file: it may change with each release.
pub const CACHE_REVALIDATE: &str = "no-cache";
/// `Cache-Control` of `index.html`, which carries a nonce per response,
/// and of every API answer without an `ETag`.
pub const CACHE_NO_STORE: &str = "no-store";

/// Serves the file the request's path names, or `index.html` for a UI
/// route.
pub fn serve(assets: &[Asset], request: &Request<Body>) -> Response {
    let Some(path) = decode_path(request.uri().path()) else {
        return ApiError::bad_path().into_response();
    };
    if is_api(&path) {
        return ApiError::not_found().into_response();
    }
    let method = request.method();
    if method != Method::GET && method != Method::HEAD {
        let mut response = ApiError::for_status(StatusCode::METHOD_NOT_ALLOWED).into_response();
        response
            .headers_mut()
            .insert(ALLOW, HeaderValue::from_static("GET, HEAD"));
        return response;
    }
    let path = if path == "/" {
        "/index.html"
    } else {
        path.as_str()
    };
    let last = path.rsplit('/').next().unwrap_or_default();
    let asset = assets.iter().find(|a| a.path == path).or_else(|| {
        if last.contains('.') || path.starts_with("/assets/") {
            None
        } else {
            assets.iter().find(|a| a.path == "/index.html")
        }
    });
    let Some(asset) = asset else {
        return ApiError::not_found().into_response();
    };

    let (cache, body) = if asset.path == "/index.html" {
        let nonce = request.extensions().get::<StyleNonce>();
        (CACHE_NO_STORE, with_nonce(asset.body, nonce))
    } else if asset.path.starts_with("/assets/") {
        (CACHE_IMMUTABLE, Body::from(asset.body))
    } else {
        (CACHE_REVALIDATE, Body::from(asset.body))
    };
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        body
    };
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(asset.content_type));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

/// `index.html` with the response's nonce in place of the placeholder.
fn with_nonce(html: &'static [u8], nonce: Option<&StyleNonce>) -> Body {
    match (std::str::from_utf8(html), nonce) {
        (Ok(text), Some(nonce)) if text.contains(NONCE_PLACEHOLDER) => {
            Body::from(text.replace(NONCE_PLACEHOLDER, nonce.as_str()))
        }
        _ => Body::from(html),
    }
}

/// `/api` or a path below it.
pub fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

/// Percent-decodes a request path segment by segment, once. `None` for a
/// path that does not start with `/`, a malformed escape, a result that is
/// not UTF-8, or a segment that could step outside the files: `.`, `..`, an
/// encoded `/` or `\`, or a control character.
///
/// The request frame calls it to refuse such paths before routing, and
/// hands axum the raw path, so nothing is decoded twice.
pub fn decode_path(path: &str) -> Option<String> {
    if !path.starts_with('/') {
        return None;
    }
    let mut decoded = String::with_capacity(path.len());
    for segment in path.split('/').skip(1) {
        let segment = percent_decode(segment)?;
        if segment == "."
            || segment == ".."
            || segment.contains(['/', '\\'])
            || segment.chars().any(char::is_control)
        {
            return None;
        }
        decoded.push('/');
        decoded.push_str(&segment);
    }
    Some(decoded)
}

fn percent_decode(segment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(segment.len());
    let mut rest = segment.bytes();
    while let Some(b) = rest.next() {
        if b == b'%' {
            let high = hex_digit(rest.next()?)?;
            let low = hex_digit(rest.next()?)?;
            bytes.push((high << 4) | low);
        } else {
            bytes.push(b);
        }
    }
    String::from_utf8(bytes).ok()
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
