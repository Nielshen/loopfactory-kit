//! The portal as a wasmCloud 2 component: a `wasi:http` handler that serves
//! the console UI, embedded from `web/dist`, and reserves `/api` for the
//! console's API.
//!
//! | Route | What |
//! |---|---|
//! | `/api`, `/api/*` | reserved for the API: a JSON 404 for now |
//! | `GET`, `HEAD` of a file | the file from `web/dist` |
//! | `GET`, `HEAD` of a path without a file extension | `index.html`, the UI routes itself |
//! | anything else | a JSON 404 or 405 |
//!
//! - `kit`: plain HTTP types, on which the routes are tested natively, and
//!   the kit traits with their fakes, which no route uses yet.
//! - `host` (wasm32 only): the wasmCloud implementation, the only module
//!   that sees WIT bindings.

pub mod assets;
pub mod kit;

#[cfg(target_arch = "wasm32")]
mod host;

use assets::Asset;
use kit::http::{Method, Request, Response};

/// Request bodies above this are refused before they are read.
pub const MAX_BODY_BYTES: usize = 64 * 1024;

/// The content security policy of every response. Scripts, fonts and
/// requests only from the portal's own origin; images also as `data:` URLs,
/// which Vite inlines for small files.
///
/// Styles also inline: Radix UI's modal menus and dialogs lock scrolling
/// with a `<style>` element whose content depends on the scrollbar width,
/// so no hash fits, and a nonce would need the HTML rewritten per response.
/// Scripts stay without `'unsafe-inline'`. A portal that uploads straight
/// to an object store adds the store's origin to `connect-src`.
pub const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; \
     style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; \
     base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/// `Cache-Control` of the content-hashed files Vite writes to `/assets/`.
pub const CACHE_IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// `Cache-Control` of every other file: it may change with each release.
pub const CACHE_REVALIDATE: &str = "no-cache";

/// Handles one request. Never fails: every error becomes a response, and
/// every response carries the security headers.
pub fn handle(assets: &[Asset], mut req: Request) -> Response {
    // Decoded once, here, so the API and the files see the same path.
    let response = match decode_path(&req.path) {
        None => Response::error(400, "path", "bad path"),
        Some(path) => {
            req.path = path;
            if req.path == "/api" || req.path.starts_with("/api/") {
                api(&req)
            } else {
                static_file(assets, &req)
            }
        }
    };
    secured(response)
}

/// Adds the security headers every response carries, including those the
/// host answers itself (a body that is too large).
pub fn secured(response: Response) -> Response {
    response
        .with_header("content-security-policy", CONTENT_SECURITY_POLICY)
        .with_header("x-content-type-options", "nosniff")
        .with_header("referrer-policy", "strict-origin-when-cross-origin")
}

/// The console's API, still to come. Reserved now, so the UI's fallback
/// never answers an API call with `index.html`.
fn api(_req: &Request) -> Response {
    Response::error(404, "not-found", "no such route").with_header("cache-control", "no-store")
}

/// Serves the embedded UI. A path without a file extension that matches no
/// file is a UI route and gets `index.html`, except under `/assets/`, where
/// a missing file stays missing. `req.path` is already percent-decoded,
/// since files are embedded under their real names.
fn static_file(assets: &[Asset], req: &Request) -> Response {
    if !matches!(req.method, Method::Get | Method::Head) {
        return Response::error(405, "method", "method not allowed")
            .with_header("allow", "GET, HEAD");
    }
    let path = if req.path == "/" {
        "/index.html"
    } else {
        req.path.as_str()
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
        return Response::error(404, "not-found", "not found");
    };
    let cache = if asset.path.starts_with("/assets/") {
        CACHE_IMMUTABLE
    } else {
        CACHE_REVALIDATE
    };
    let mut response = Response::new(200)
        .with_header("content-type", asset.content_type)
        .with_header("cache-control", cache);
    if req.method == Method::Get {
        response = response.with_body(asset.body);
    }
    response
}

/// Percent-decodes a request path segment by segment, once. `None` for a
/// malformed escape, a result that is not UTF-8, or a segment that could
/// step outside the files: `.`, `..`, an encoded `/` or `\`, or a control
/// character.
fn decode_path(path: &str) -> Option<String> {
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
