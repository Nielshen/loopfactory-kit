//! The wasmCloud host: the only module that sees the WIT bindings.
//!
//! It keeps the `wit-bindgen` P3 export, converts the WASI request straight
//! into `axum::http` types, hands it to the request frame
//! ([`crate::http::handle`]), which calls the axum `Router` as a
//! `tower_service::Service`, and converts the answer back. No logic beyond
//! the conversion: anything with a branch sits behind a trait.
//!
//! The kit's `Bus` is `wasmcloud:nats/core` request and reply, which the
//! platform clients (`crate::platform`) call the capabilities over; its
//! `Kv` is `wasmcloud:nats/kv` and its `Stream` `wasmcloud:nats/jetstream`,
//! which the chat (`crate::chat`) stores in. `Config` answers "nothing"
//! until the world imports `wasi:config`.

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
use bindings::wasmcloud::nats::types::{HeaderEntry, NatsError, NatsMessage};
use bindings::wasmcloud::nats::{core, jetstream, kv};
use wit_bindgen::StreamResult;

use crate::ambient::NoRandomness;
use crate::assets::ASSETS;
use crate::http::{BodyTooLarge, Malformed};
use crate::kit::{Bus, Config, Entry, Host, KitError, Kv, Published, Stored, Stream};
use crate::{Ambient, MAX_BODY_BYTES};

struct Component;

impl Guest for Component {
    async fn handle(request: WasiRequest) -> Result<WasiResponse, ErrorCode> {
        let request = read_request(request).await;
        let response = crate::http::handle(Arc::new(WasmCloud), ASSETS, request).await;
        Ok(write_response(response).await)
    }
}

/// The WASI request as an `axum::http` one, with the raw path. A body
/// above the cap is not read: the request carries [`BodyTooLarge`]
/// instead. What `http` refuses (a method, URI or header it cannot parse)
/// becomes an empty request marked [`Malformed`]: the frame answers 400.
async fn read_request(request: WasiRequest) -> axum::http::Request<Body> {
    let method = match request.get_method() {
        WasiMethod::Get => "GET".to_owned(),
        WasiMethod::Head => "HEAD".to_owned(),
        WasiMethod::Post => "POST".to_owned(),
        WasiMethod::Put => "PUT".to_owned(),
        WasiMethod::Delete => "DELETE".to_owned(),
        WasiMethod::Patch => "PATCH".to_owned(),
        WasiMethod::Options => "OPTIONS".to_owned(),
        WasiMethod::Connect => "CONNECT".to_owned(),
        WasiMethod::Trace => "TRACE".to_owned(),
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
            // Exact: `reserve` may double, and one read would then pull in
            // up to twice the cap before the check above refuses it.
            buf.reserve_exact((limit + 1 - buf.len()).min(16 * 1024));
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

async fn write_response(response: axum::http::Response<Body>) -> WasiResponse {
    let (parts, body) = response.into_parts();
    // The frame's bodies are in memory already: collecting does not wait.
    let body = axum::body::to_bytes(body, usize::MAX)
        .await
        .map_or_else(|_| Vec::new(), |bytes| bytes.to_vec());
    let fields = Fields::new();
    for (name, value) in &parts.headers {
        // A header the host refuses is left out.
        drop(fields.append(name.as_str(), value.as_bytes()));
    }
    let (mut body_tx, body_rx) = bindings::wit_stream::new();
    let (trailers_tx, trailers_rx) = bindings::wit_future::new(|| Ok(None));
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
        .set_status_code(parts.status.as_u16())
        .unwrap_or_default();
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

    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
        crate::ambient::fill_from(buf, random::get_random_bytes)
    }

    fn log(&self, line: &str) {
        let mut stderr = std::io::stderr().lock();
        // A log line that cannot be written is lost; there is nowhere else
        // to report it.
        drop(stderr.write_all(line.as_bytes()));
        drop(stderr.write_all(b"\n"));
    }

    async fn pause(&self, ns: u64) {
        monotonic_clock::wait_for(ns).await;
    }
}

impl Host for WasmCloud {
    type Config = NoConfig;
    type Bus = NatsBus;
    type Kv = NatsKv;
    type Stream = NatsStream;

    fn config(&self) -> &NoConfig {
        &NoConfig
    }

    fn bus(&self) -> &NatsBus {
        &NatsBus
    }

    fn kv(&self, name: &str) -> NatsKv {
        NatsKv {
            bucket: name.to_owned(),
        }
    }

    fn stream(&self, name: &str) -> NatsStream {
        NatsStream {
            stream: name.to_owned(),
        }
    }
}

/// No `wasi:config` in the world yet: every key is unset.
struct NoConfig;

impl Config for NoConfig {
    fn get(&self, _key: &str) -> Result<Option<String>, KitError> {
        Ok(None)
    }
}

/// `wasmcloud:nats/core`, over the workload's own NATS connection. The
/// host substitutes its own reply inbox and checks the subject against
/// the grant.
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

/// The kit's error for a NATS error. The text is for logs only.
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

/// `wasmcloud:nats/jetstream`. The stream must exist, cover the subject
/// and be in the grant, with the subject in `subject-allow`; `get` is a
/// direct get, so the stream needs `allow_direct`. The platform creates
/// the streams named in `app.toml`.
struct NatsStream {
    stream: String,
}

/// The header a NATS stream deduplicates on.
const MSG_ID_HEADER: &str = "Nats-Msg-Id";

impl Stream for NatsStream {
    async fn publish(
        &self,
        subject: &str,
        msg_id: &str,
        body: Vec<u8>,
    ) -> Result<Published, KitError> {
        let message = NatsMessage {
            subject: subject.to_owned(),
            body,
            reply_to: None,
            headers: nats_headers(&[(MSG_ID_HEADER, msg_id)]),
        };
        let ack = jetstream::publish(message).await.map_err(kit_error)?;
        if ack.stream_name != self.stream {
            return Err(KitError::Denied(format!(
                "{subject} is stored by {}, not {}",
                ack.stream_name, self.stream
            )));
        }
        Ok(Published {
            seq: ack.sequence,
            duplicate: ack.duplicate,
        })
    }

    async fn get(&self, seq: u64) -> Result<Option<Stored>, KitError> {
        match jetstream::get_by_sequence(self.stream.clone(), seq).await {
            Ok(message) => Ok(Some(Stored {
                subject: message.subject,
                seq: message.sequence,
                body: message.data,
            })),
            Err(NatsError::NotFound(_)) => Ok(None),
            Err(e) => Err(kit_error(e)),
        }
    }
}
