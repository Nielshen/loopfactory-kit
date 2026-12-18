//! The wasmCloud host: the only module that sees the WIT bindings.
//!
//! It turns `wasi:http` requests into `kit::http` ones and back, and
//! implements the kit traits on `wasi:config/store` and `wasmcloud:nats`.
//! `wit-bindgen`'s import futures are `Send`, so the trait methods await
//! them directly and their futures meet the traits' `Send` bound.
//! Credentials, servers and grants are the host's: the component never
//! sees them.

/// The bindings and the export, the only `unsafe` code of the component.
#[expect(
    unsafe_code,
    clippy::same_length_and_capacity,
    clippy::mem_forget,
    reason = "wit-bindgen generated bindings"
)]
mod bindings {
    use super::Component;

    wit_bindgen::generate!({
        world: "app",
        path: "wit",
        generate_all,
    });

    export!(Component with_types_in self);
}

use std::time::Duration;

use bindings::exports::wasi::http::handler::Guest;
use bindings::wasi::config::store;
use bindings::wasi::http::types::{
    ErrorCode, Fields, Method as WasiMethod, Request as WasiRequest, Response as WasiResponse,
};
use bindings::wasmcloud::nats::types::{HeaderEntry, NatsError, NatsMessage};
use bindings::wasmcloud::nats::{core, kv};
use wit_bindgen::StreamResult;

use crate::app::{self, MAX_BODY_BYTES};
use crate::assets::ASSETS;
use crate::kit::http::{Method, Request, Response};
use crate::kit::{Bus, Config, Entry, Host, KitError, Kv, Published, Stored, Stream};

struct Component;

impl Guest for Component {
    async fn handle(request: WasiRequest) -> Result<WasiResponse, ErrorCode> {
        let response = match read_request(request).await {
            Ok(request) => app::handle(&WasmCloud, ASSETS, request).await,
            Err(response) => response,
        };
        Ok(write_response(response))
    }
}

// The handler's future is `Send` on the real host too, as `axum` needs it
// to be (see `crate::kit`). Checked when this compiles; never called.
const _: fn() = || {
    fn send<T: Send>(_: &T) {}
    let future = app::handle(&WasmCloud, ASSETS, Request::new(Method::Get, "/"));
    send(&future);
};

async fn read_request(request: WasiRequest) -> Result<Request, Response> {
    let method = match request.get_method() {
        WasiMethod::Get => Method::Get,
        WasiMethod::Head => Method::Head,
        WasiMethod::Post => Method::Post,
        WasiMethod::Put => Method::Put,
        WasiMethod::Delete => Method::Delete,
        WasiMethod::Connect => Method::Other("CONNECT".into()),
        WasiMethod::Options => Method::Other("OPTIONS".into()),
        WasiMethod::Trace => Method::Other("TRACE".into()),
        WasiMethod::Patch => Method::Other("PATCH".into()),
        WasiMethod::Other(other) => Method::Other(other),
    };
    let path = request.get_path_with_query().unwrap_or_else(|| "/".into());
    let mut req = Request::new(method, &path);
    req.headers = request
        .get_headers()
        .copy_all()
        .into_iter()
        .filter_map(|(name, value)| {
            Some((name.to_ascii_lowercase(), String::from_utf8(value).ok()?))
        })
        .collect();

    let declared = req
        .header("content-length")
        .and_then(|v| v.parse::<usize>().ok());
    if declared.is_some_and(|n| n > MAX_BODY_BYTES) {
        return Err(too_large());
    }
    req.body = read_body(request, MAX_BODY_BYTES)
        .await
        .ok_or_else(too_large)?;
    Ok(req)
}

fn too_large() -> Response {
    Response::error(413, "too-large", "request body too large")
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
        // Nothing to do if the host stopped listening.
        drop(done_tx.write(done).await);
    });
    result
}

fn write_response(response: Response) -> WasiResponse {
    let fields = Fields::new();
    for (name, value) in &response.headers {
        // A header the host refuses is left out.
        drop(fields.append(name, value.as_bytes()));
    }
    let (mut body_tx, body_rx) = bindings::wit_stream::new();
    let (trailers_tx, trailers_rx) = bindings::wit_future::new(|| Ok(None));
    let body = response.body;
    wit_bindgen::spawn_local(async move {
        if !body.is_empty() {
            body_tx.write_all(body).await;
        }
        drop(body_tx);
        drop(trailers_tx.write(Ok(None)).await);
    });
    let (wasi_response, _sent) = WasiResponse::new(fields, Some(body_rx), trailers_rx);
    // A status the host refuses is left at its default.
    wasi_response
        .set_status_code(response.status)
        .unwrap_or_default();
    wasi_response
}

/// The host as the app sees it.
struct WasmCloud;

impl Host for WasmCloud {
    type Config = WasiConfig;
    type Bus = NatsBus;
    type Kv = NatsKv;
    type Stream = NoStream;

    fn config(&self) -> &WasiConfig {
        &WasiConfig
    }

    fn bus(&self) -> &NatsBus {
        &NatsBus
    }

    fn kv(&self, name: &str) -> NatsKv {
        NatsKv {
            bucket: name.to_owned(),
        }
    }

    fn stream(&self, _name: &str) -> NoStream {
        NoStream
    }
}

/// `wasi:config/store`: the workload's config and environment.
struct WasiConfig;

impl Config for WasiConfig {
    fn get(&self, key: &str) -> Result<Option<String>, KitError> {
        store::get(key).map_err(|e| match e {
            store::Error::Upstream(why) | store::Error::Io(why) => KitError::Unavailable(why),
        })
    }
}

/// `wasmcloud:nats/core`, over the workload's own NATS connection.
struct NatsBus;

impl Bus for NatsBus {
    async fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        let message = NatsMessage {
            subject: subject.to_owned(),
            body,
            reply_to: None,
            headers: nats_headers(headers),
        };
        let timeout_ms = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX);
        let reply = core::request(message, timeout_ms)
            .await
            .map_err(kit_error)?;
        Ok(reply.body)
    }
}

/// The headers as NATS header entries; none on the wire when there are
/// none.
fn nats_headers(headers: &[(&str, &str)]) -> Option<Vec<HeaderEntry>> {
    (!headers.is_empty()).then(|| {
        headers
            .iter()
            .map(|(name, value)| HeaderEntry {
                name: (*name).to_owned(),
                value: (*value).to_owned(),
            })
            .collect()
    })
}

/// `wasmcloud:nats/kv`. The bucket must exist and be in the grant; the
/// platform creates the buckets named in `app.toml`.
struct NatsKv {
    bucket: String,
}

impl NatsKv {
    async fn open(&self) -> Result<kv::Bucket, KitError> {
        kv::open(self.bucket.clone()).await.map_err(kit_error)
    }
}

impl Kv for NatsKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        Ok(self.get_revision(key).await?.map(|entry| entry.value))
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        match self.open().await?.get(key.to_owned()).await {
            Ok(entry) => Ok(Some(Entry {
                value: entry.value,
                revision: entry.revision,
            })),
            Err(NatsError::KeyNotFound) => Ok(None),
            Err(e) => Err(kit_error(e)),
        }
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        let bucket = self.open().await?;
        bucket.put(key.to_owned(), value).await.map_err(kit_error)?;
        Ok(())
    }

    /// wasmCloud reports a key that exists as a `jetstream` error, not as
    /// `revision-mismatch`; a re-read tells the two apart.
    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        let bucket = self.open().await?;
        match bucket.create(key.to_owned(), value).await {
            Ok(revision) => Ok(revision),
            Err(NatsError::Jetstream(why)) => match bucket.get(key.to_owned()).await {
                Ok(entry) => Err(KitError::RevisionMismatch(entry.revision)),
                Err(_) => Err(kit_error(NatsError::Jetstream(why))),
            },
            Err(e) => Err(kit_error(e)),
        }
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        let bucket = self.open().await?;
        bucket
            .update(key.to_owned(), value, expected_revision)
            .await
            .map_err(kit_error)
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        let bucket = self.open().await?;
        bucket.delete(key.to_owned()).await.map_err(kit_error)
    }
}

fn kit_error(error: NatsError) -> KitError {
    match error {
        NatsError::Denied(denial) => KitError::Denied(denial.name),
        NatsError::InvalidHeader(why) => KitError::Denied(why),
        NatsError::Timeout(_) => KitError::Timeout,
        NatsError::NoResponders => KitError::NoResponders,
        NatsError::RevisionMismatch(current) => KitError::RevisionMismatch(current),
        other @ (NatsError::Connection(_)
        | NatsError::Disconnected
        | NatsError::MaxPayloadExceeded(_)
        | NatsError::Jetstream(_)
        | NatsError::KeyNotFound
        | NatsError::NoMessages
        | NatsError::LimitExceeded(_)
        | NatsError::NotFound(_)
        | NatsError::UnsupportedByServer(_)
        | NatsError::AlreadySettled
        | NatsError::AckOwnedByHost
        | NatsError::Unexpected(_)) => KitError::Unavailable(format!("{other:?}")),
    }
}

/// No `wasmcloud:nats/jetstream` in the world: every stream call is
/// denied. An app that needs a stream imports it and implements this as
/// `templates/portal/src/host.rs` does.
struct NoStream;

fn no_jetstream() -> KitError {
    KitError::Denied("the world imports no wasmcloud:nats/jetstream".into())
}

#[expect(
    clippy::unused_async_trait_impl,
    reason = "the trait's signatures: an answer without an import has nothing to await"
)]
impl Stream for NoStream {
    async fn publish(
        &self,
        _subject: &str,
        _msg_id: &str,
        _body: Vec<u8>,
    ) -> Result<Published, KitError> {
        Err(no_jetstream())
    }

    async fn get(&self, _seq: u64) -> Result<Option<Stored>, KitError> {
        Err(no_jetstream())
    }
}
