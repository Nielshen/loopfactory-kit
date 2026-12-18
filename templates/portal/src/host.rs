//! The wasmCloud host: the only module that sees the WIT bindings.
//!
//! It keeps the `wit-bindgen` P3 export, converts the WASI request straight
//! into `axum::http` types, hands it to the request frame
//! ([`crate::http::handle`]), which calls the axum `Router` as a
//! `tower_service::Service`, and converts the answer back. No logic beyond
//! the conversion: anything with a branch sits behind a trait.
//!
//! The kit's `Config`, `Bus` and `Kv` answer "nothing" here until the world
//! imports `wasi:config` and `wasmcloud:nats`; their implementations on
//! those imports come with the first capability client.

mod bindings {
    wit_bindgen::generate!({
        world: "app",
        path: "wit",
        generate_all,
    });
}

use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use bindings::exports::wasi::http::handler::Guest;
use bindings::wasi::clocks::{monotonic_clock, system_clock};
use bindings::wasi::http::types::{
    ErrorCode, Fields, Method as WasiMethod, Request as WasiRequest, Response as WasiResponse,
};
use bindings::wasi::random::random;
use wit_bindgen::StreamResult;

use crate::assets::ASSETS;
use crate::http::{BodyTooLarge, Malformed};
use crate::kit::{Bus, Config, Entry, Host, KitError, Kv};
use crate::{Ambient, MAX_BODY_BYTES};

struct Component;

impl Guest for Component {
    async fn handle(request: WasiRequest) -> Result<WasiResponse, ErrorCode> {
        let request = read_request(request).await;
        let response = crate::http::handle(Arc::new(WasmCloud), ASSETS, request).await;
        Ok(write_response(response).await)
    }
}

bindings::export!(Component with_types_in bindings);

/// The WASI request as an `axum::http` one, with the raw path. A body
/// above the cap is not read: the request carries [`BodyTooLarge`]
/// instead. What `http` refuses (a method, URI or header it cannot parse)
/// becomes an empty request marked [`Malformed`]: the frame answers 400.
async fn read_request(request: WasiRequest) -> axum::http::Request<Body> {
    let method = match request.get_method() {
        WasiMethod::Get => "GET".to_string(),
        WasiMethod::Head => "HEAD".to_string(),
        WasiMethod::Post => "POST".to_string(),
        WasiMethod::Put => "PUT".to_string(),
        WasiMethod::Delete => "DELETE".to_string(),
        WasiMethod::Patch => "PATCH".to_string(),
        WasiMethod::Options => "OPTIONS".to_string(),
        WasiMethod::Connect => "CONNECT".to_string(),
        WasiMethod::Trace => "TRACE".to_string(),
        WasiMethod::Other(other) => other,
    };
    let path = request.get_path_with_query().unwrap_or_else(|| "/".into());
    let mut builder = axum::http::Request::builder()
        .method(method.as_str())
        .uri(path);
    for (name, value) in request.get_headers().copy_all() {
        builder = builder.header(name, value);
    }
    let declared = builder
        .headers_ref()
        .and_then(|headers| headers.get("content-length"))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok());
    let body = if declared.is_some_and(|n| n > MAX_BODY_BYTES) {
        None
    } else {
        read_body(request, MAX_BODY_BYTES).await
    };
    let request = match body {
        Some(body) => builder.body(Body::from(body)),
        None => builder.extension(BodyTooLarge).body(Body::empty()),
    };
    request.unwrap_or_else(|_| {
        let mut request = axum::http::Request::new(Body::empty());
        request.extensions_mut().insert(Malformed);
        request
    })
}

/// Reads the body, at most `limit` bytes; `None` if it is longer. Tells
/// the host how consuming it ended: fine only after a complete read.
async fn read_body(request: WasiRequest, limit: usize) -> Option<Vec<u8>> {
    // The default is written only if the result below never is.
    let (done_tx, done_rx) = bindings::wit_future::new(|| Err(ErrorCode::InternalError(None)));
    let (mut body, _trailers) = WasiRequest::consume_body(request, done_rx);
    let mut buf = Vec::with_capacity(limit.min(8 * 1024) + 1);
    let result = loop {
        if buf.len() > limit {
            break None;
        }
        if buf.len() == buf.capacity() {
            buf.reserve((limit + 1 - buf.len()).min(16 * 1024));
        }
        let (status, read) = body.read(buf).await;
        buf = read;
        match status {
            StreamResult::Complete(_) => {}
            StreamResult::Dropped | StreamResult::Cancelled => break Some(buf),
        }
    };
    let done = match result {
        Some(_) => Ok(()),
        None => Err(ErrorCode::HttpRequestBodySize(None)),
    };
    wit_bindgen::spawn_local(async move {
        let _ = done_tx.write(done).await;
    });
    result
}

async fn write_response(response: axum::http::Response<Body>) -> WasiResponse {
    let (parts, body) = response.into_parts();
    // The frame's bodies are in memory already: collecting does not wait.
    let body = axum::body::to_bytes(body, usize::MAX)
        .await
        .map(|bytes| bytes.to_vec())
        .unwrap_or_default();
    let fields = Fields::new();
    for (name, value) in &parts.headers {
        let _ = fields.append(name.as_str(), value.as_bytes());
    }
    let (mut body_tx, body_rx) = bindings::wit_stream::new();
    let (trailers_tx, trailers_rx) = bindings::wit_future::new(|| Ok(None));
    wit_bindgen::spawn_local(async move {
        if !body.is_empty() {
            body_tx.write_all(body).await;
        }
        drop(body_tx);
        let _ = trailers_tx.write(Ok(None)).await;
    });
    let (wasi_response, _sent) = WasiResponse::new(fields, Some(body_rx), trailers_rx);
    let _ = wasi_response.set_status_code(parts.status.as_u16());
    wasi_response
}

/// The host as the portal sees it.
struct WasmCloud;

impl Ambient for WasmCloud {
    fn now_unix_ms(&self) -> u64 {
        let now = system_clock::now();
        u64::try_from(now.seconds)
            .unwrap_or(0)
            .saturating_mul(1000)
            .saturating_add(u64::from(now.nanoseconds / 1_000_000))
    }

    fn monotonic_ns(&self) -> u64 {
        monotonic_clock::now()
    }

    fn fill_random(&self, buf: &mut [u8]) {
        let mut filled = 0;
        while filled < buf.len() {
            let want = u64::try_from(buf.len() - filled).unwrap_or(u64::MAX);
            let bytes = random::get_random_bytes(want);
            if bytes.is_empty() {
                break;
            }
            for (slot, byte) in buf.iter_mut().skip(filled).zip(bytes) {
                *slot = byte;
                filled += 1;
            }
        }
    }

    fn log(&self, line: &str) {
        let mut stderr = std::io::stderr().lock();
        let _ = stderr.write_all(line.as_bytes());
        let _ = stderr.write_all(b"\n");
    }
}

impl Host for WasmCloud {
    type Config = NoConfig;
    type Bus = NoBus;
    type Kv = NoKv;

    fn config(&self) -> &NoConfig {
        &NoConfig
    }

    fn bus(&self) -> &NoBus {
        &NoBus
    }

    fn kv(&self, _name: &str) -> NoKv {
        NoKv
    }
}

/// No `wasi:config` in the world yet: every key is unset.
struct NoConfig;

impl Config for NoConfig {
    fn get(&self, _key: &str) -> Result<Option<String>, KitError> {
        Ok(None)
    }
}

/// No `wasmcloud:nats` in the world yet: every call is denied.
struct NoBus;

fn not_imported() -> KitError {
    KitError::Denied("the world imports no wasmcloud:nats".into())
}

impl Bus for NoBus {
    async fn request(
        &self,
        _subject: &str,
        _body: Vec<u8>,
        _timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        Err(not_imported())
    }
}

/// No `wasmcloud:nats` key-value in the world yet: every call is denied.
struct NoKv;

impl Kv for NoKv {
    async fn get(&self, _key: &str) -> Result<Option<Vec<u8>>, KitError> {
        Err(not_imported())
    }

    async fn get_revision(&self, _key: &str) -> Result<Option<Entry>, KitError> {
        Err(not_imported())
    }

    async fn put(&self, _key: &str, _value: Vec<u8>) -> Result<(), KitError> {
        Err(not_imported())
    }

    async fn create(&self, _key: &str, _value: Vec<u8>) -> Result<u64, KitError> {
        Err(not_imported())
    }

    async fn update(
        &self,
        _key: &str,
        _value: Vec<u8>,
        _expected_revision: u64,
    ) -> Result<u64, KitError> {
        Err(not_imported())
    }

    async fn delete(&self, _key: &str) -> Result<(), KitError> {
        Err(not_imported())
    }
}
