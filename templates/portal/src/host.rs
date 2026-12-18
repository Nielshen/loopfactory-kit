//! The wasmCloud host: the only module that sees the WIT bindings.
//!
//! It turns `wasi:http` requests into `kit::http` ones and back. The API's
//! capabilities (config, NATS) get their implementations here when the
//! world imports them.

mod bindings {
    wit_bindgen::generate!({
        world: "app",
        path: "wit",
        generate_all,
    });
}

use bindings::exports::wasi::http::handler::Guest;
use bindings::wasi::http::types::{
    ErrorCode, Fields, Method as WasiMethod, Request as WasiRequest, Response as WasiResponse,
};
use wit_bindgen::StreamResult;

use crate::assets::ASSETS;
use crate::kit::http::{Method, Request, Response};
use crate::{MAX_BODY_BYTES, handle, secured};

struct Component;

impl Guest for Component {
    async fn handle(request: WasiRequest) -> Result<WasiResponse, ErrorCode> {
        let response = match read_request(request).await {
            Ok(request) => handle(ASSETS, request),
            Err(response) => secured(response),
        };
        Ok(write_response(response))
    }
}

bindings::export!(Component with_types_in bindings);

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
        let _ = done_tx.write(done).await;
    });
    result
}

fn write_response(response: Response) -> WasiResponse {
    let fields = Fields::new();
    for (name, value) in &response.headers {
        let _ = fields.append(name, value.as_bytes());
    }
    let (mut body_tx, body_rx) = bindings::wit_stream::new();
    let (trailers_tx, trailers_rx) = bindings::wit_future::new(|| Ok(None));
    let body = response.body;
    wit_bindgen::spawn_local(async move {
        if !body.is_empty() {
            body_tx.write_all(body).await;
        }
        drop(body_tx);
        let _ = trailers_tx.write(Ok(None)).await;
    });
    let (wasi_response, _sent) = WasiResponse::new(fields, Some(body_rx), trailers_rx);
    let _ = wasi_response.set_status_code(response.status);
    wasi_response
}
