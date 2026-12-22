//! What the route tests share: a set of files, a test host, and a way to
//! send a request through the whole frame without a runtime.

#![allow(dead_code, reason = "each test binary uses only part of it")]

pub(crate) mod scenario;

use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Method, Request};
use portal::ambient::fake::TestHost;
use portal::assets::{Asset, Encoding, Inflated};
use portal::kit::fake::{FakeHost, block_on};
use serde_json::Value;

pub(crate) const INDEX: &[u8] =
    b"<!doctype html><meta name=\"lf-style-nonce\" content=\"__LF_STYLE_NONCE__\">console";

pub(crate) static ASSETS: &[Asset] = &FILES;
static FILES: [Asset; 6] = [
    Asset {
        path: "/index.html",
        content_type: "text/html; charset=utf-8",
        body: INDEX,
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/assets/index-abc123.js",
        content_type: "text/javascript; charset=utf-8",
        body: b"js",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/assets/index-def456.css",
        content_type: "text/css; charset=utf-8",
        body: b"css",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/favicon.svg",
        content_type: "image/svg+xml",
        body: b"<svg/>",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/theme.js",
        content_type: "text/javascript; charset=utf-8",
        body: b"theme",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/read me.txt",
        content_type: "text/plain; charset=utf-8",
        body: b"spaced",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
];

/// The id and the nonce of the first request to a fresh test host: the
/// fake's clock, then its "random" bytes 0 to 9 for the id and 10 to 25
/// for the nonce.
pub(crate) const FIRST_REQUEST_ID: &str = "01a2887c-a6ba-7001-8203-040506070809";
pub(crate) const FIRST_NONCE: &str = "0a0b0c0d0e0f10111213141516171819";

#[derive(Debug)]
pub(crate) struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Answer {
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    pub(crate) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub(crate) fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

pub(crate) fn host() -> Arc<TestHost> {
    Arc::new(TestHost::new(FakeHost::new()))
}

pub(crate) fn request(method: Method, path: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .body(Body::empty())
        .unwrap()
}

/// The request as the console's own script sends it: same origin by
/// Fetch Metadata, with the CSRF header and a JSON body type, so the CSRF
/// middleware lets it through to the route.
pub(crate) fn from_own_page(mut request: Request<Body>) -> Request<Body> {
    let headers = request.headers_mut();
    headers.insert("sec-fetch-site", "same-origin".parse().unwrap());
    headers.insert("x-lf-csrf", "1".parse().unwrap());
    headers.insert("content-type", "application/json".parse().unwrap());
    request
}

pub(crate) fn send_to(host: &Arc<TestHost>, request: Request<Body>) -> Answer {
    block_on(async {
        let response = portal::http::handle(Arc::clone(host), ASSETS, request).await;
        let (parts, body) = response.into_parts();
        let body = to_bytes(body, usize::MAX).await.unwrap().to_vec();
        Answer {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body,
        }
    })
}

pub(crate) fn send(request: Request<Body>) -> Answer {
    send_to(&host(), request)
}

pub(crate) fn get(path: &str) -> Answer {
    send(request(Method::GET, path))
}

/// Every error is the envelope, with the request's id.
pub(crate) fn assert_error(answer: &Answer, status: u16, code: &str) {
    assert_eq!(answer.status, status, "{}", answer.text());
    assert_eq!(answer.header("content-type"), Some("application/json"));
    assert_eq!(answer.header("cache-control"), Some("no-store"));
    let body = answer.json();
    assert_eq!(body["error"]["code"], code, "{body}");
    assert_eq!(
        body["error"]["requestId"].as_str(),
        answer.header("lf-request-id"),
        "{body}"
    );
}
