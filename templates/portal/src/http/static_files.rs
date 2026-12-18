//! The embedded UI, as the router's fallback.
//!
//! A path without a file extension that matches no file is a UI route and
//! gets `index.html`, except under `/assets/`, where a missing file stays
//! missing. `/api` and everything below it is never a file: an API path no
//! route matched is a JSON 404, also when it was percent-encoded.
//!
//! A file stored as gzip goes out as it is, with `Content-Encoding: gzip`,
//! to a client whose `Accept-Encoding` allows gzip, and inflated to any
//! other; either way with `Vary: Accept-Encoding`, so a cache keeps the two
//! apart. `index.html` always goes out inflated, since the nonce is written
//! into it per response.

use std::borrow::Cow;

use axum::body::Body;
use axum::http::header::{
    ACCEPT_ENCODING, ALLOW, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, VARY,
};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};

use super::error::ApiError;
use super::security::{NONCE_PLACEHOLDER, StyleNonce};
use crate::assets::{Asset, Encoding};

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
        return method_not_allowed();
    }
    let Some(asset) = find_asset(assets, &path) else {
        return ApiError::not_found().into_response();
    };

    let index = asset.path == "/index.html";
    let cache = cache_control(asset);
    let gzip = asset.encoding == Encoding::Gzip && !index;
    let send_gzip = gzip && accepts_gzip(request.headers());
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let bytes = if send_gzip {
            Cow::Borrowed(asset.body)
        } else {
            match asset.decoded() {
                Ok(bytes) => bytes,
                Err(_) => return ApiError::internal().into_response(),
            }
        };
        if index {
            with_nonce(bytes, request.extensions().get::<StyleNonce>())
        } else {
            Body::from(bytes)
        }
    };
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(asset.content_type));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(cache));
    if send_gzip {
        headers.insert(CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    if gzip {
        headers.append(VARY, HeaderValue::from_static("accept-encoding"));
    }
    response
}

/// `405` with the methods a file allows.
fn method_not_allowed() -> Response {
    let mut response = ApiError::for_status(StatusCode::METHOD_NOT_ALLOWED).into_response();
    response
        .headers_mut()
        .insert(ALLOW, HeaderValue::from_static("GET, HEAD"));
    response
}

/// The file at `path`, or `index.html` for `/` and for a UI route: a path
/// outside `/assets/` whose last segment has no dot.
fn find_asset<'a>(assets: &'a [Asset], path: &str) -> Option<&'a Asset> {
    let path = if path == "/" { "/index.html" } else { path };
    let last = path.rsplit('/').next().unwrap_or_default();
    assets.iter().find(|a| a.path == path).or_else(|| {
        if last.contains('.') || path.starts_with("/assets/") {
            None
        } else {
            assets.iter().find(|a| a.path == "/index.html")
        }
    })
}

/// The `Cache-Control` of `asset`.
fn cache_control(asset: &Asset) -> &'static str {
    if asset.path == "/index.html" {
        CACHE_NO_STORE
    } else if asset.path.starts_with("/assets/") {
        CACHE_IMMUTABLE
    } else {
        CACHE_REVALIDATE
    }
}

/// `index.html` with the response's nonce in place of the placeholder.
fn with_nonce(html: Cow<'static, [u8]>, nonce: Option<&StyleNonce>) -> Body {
    match (std::str::from_utf8(&html), nonce) {
        (Ok(text), Some(nonce)) if text.contains(NONCE_PLACEHOLDER) => {
            Body::from(text.replace(NONCE_PLACEHOLDER, nonce.as_str()))
        }
        _ => Body::from(html),
    }
}

/// Whether the request's `Accept-Encoding` allows gzip (RFC 9110, section
/// 12.5.3): `gzip` or `x-gzip` with a weight above zero, or, when neither
/// is named, `*` with one. No header, an empty one, or a malformed weight:
/// no. A coding named twice counts as allowed when either names a weight
/// above zero.
pub fn accepts_gzip(headers: &HeaderMap) -> bool {
    let mut gzip = None;
    let mut any = None;
    for value in headers.get_all(ACCEPT_ENCODING) {
        let Ok(value) = value.to_str() else {
            continue;
        };
        for item in value.split(',') {
            let mut parts = item.split(';');
            let coding = parts.next().unwrap_or_default().trim();
            let slot =
                if coding.eq_ignore_ascii_case("gzip") || coding.eq_ignore_ascii_case("x-gzip") {
                    &mut gzip
                } else if coding == "*" {
                    &mut any
                } else {
                    continue;
                };
            let allowed = weight_allows(parts);
            *slot = Some(slot.unwrap_or(false) || allowed);
        }
    }
    gzip.or(any).unwrap_or(false)
}

/// Whether the parameters of a coding allow it: no `q`, or the last one
/// above zero.
fn weight_allows<'a>(parameters: impl Iterator<Item = &'a str>) -> bool {
    let mut allowed = true;
    for parameter in parameters {
        if let Some((name, weight)) = parameter.split_once('=')
            && name.trim().eq_ignore_ascii_case("q")
        {
            allowed = positive_weight(weight.trim());
        }
    }
    allowed
}

/// A `qvalue` above zero: `1` (`1.` with up to three zeros), or `0.` with a
/// non-zero digit among at most three.
fn positive_weight(weight: &str) -> bool {
    let (whole, fraction) = weight.split_once('.').unwrap_or((weight, ""));
    if fraction.len() > 3 || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    match whole {
        "1" => fraction.bytes().all(|b| b == b'0'),
        "0" => fraction.bytes().any(|b| b != b'0'),
        _ => false,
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

pub(crate) fn percent_decode(segment: &str) -> Option<String> {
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
