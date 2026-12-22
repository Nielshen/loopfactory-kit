//! The HTTP server: the only module that sees `hyper` and sockets.
//!
//! It takes connections, reads each request whole and hands it to the
//! request frame ([`crate::http::handle`]). What the platform's Gateway in
//! front does not promise is bounded here, with [`Limits`]:
//!
//! - a request head, a body, an answer nobody reads and a handler each have
//!   a time limit, and connections and running requests a count;
//! - a request takes its place among the running ones once it is there
//!   whole, so a client that sends slowly takes none from the others;
//! - a body above [`MAX_BODY_BYTES`] is not read to its end, and one in
//!   many small chunks takes no more memory than one in a piece;
//! - the answers made for one request each, and not yet read, have a size
//!   together, the large ones apart from the small ones; the files are
//!   shared by all;
//! - only so many exports are made and sent at once ([`Exports`]);
//! - a handler that panics answers 500, and the server lives on;
//! - when `stop` resolves, no new connection is taken, one without a whole
//!   request is closed, and running requests get [`Limits::drain`] to
//!   finish.
//!
//! `GET /healthz` answers here, without the host: it says that this process
//! serves requests, not that NATS is there. Restarting the server would not
//! bring NATS back. The platform's probes ask on a listener of their own
//! ([`serve_health`]), which no client of the console can fill.

#![expect(
    clippy::disallowed_types,
    reason = "the seam: the one module that opens sockets"
)]

use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody, to_bytes};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, HeaderValue, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{Method, Request, Response, StatusCode};
use http_body_util::BodyExt as _;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, watch};
use tokio::time::{Sleep, sleep, timeout};

use crate::assets::Asset;
use crate::http::{BodyTooLarge, ExportPlace, Exports, Malformed, SharedBody, Unserved};
use crate::kit::Host;
use crate::log::{self, Level};
use crate::{Ambient, MAX_BODY_BYTES};

/// Where the platform's probes ask whether the server serves requests.
pub const HEALTH_PATH: &str = "/healthz";

/// The longest request head. Cookies and a long query fit many times over.
const MAX_HEAD_BYTES: usize = 16 * 1024;

/// An answer above it is a large one. Far above `index.html` and what the
/// console reads at its start; a page of long chat messages can be larger.
const LARGE_ANSWER: usize = 64 * 1024;

/// What a probe's connection may take from first to last.
const HEALTH_WITHIN: Duration = Duration::from_secs(5);

/// Probes at once.
const HEALTH_CONNECTIONS: u32 = 64;

/// How long to wait after the system refused a new connection, such as
/// when it is out of file descriptors.
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);

/// What one client, or many, can take from the server.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Connections at once; more wait to be accepted.
    pub connections: u32,
    /// Requests at once; more are answered 503.
    pub requests: u32,
    /// Bytes of the answers of up to 64 KiB no client has read yet, all
    /// together, without the files; an answer above it becomes a 503.
    pub answers: u32,
    /// The same for the larger answers, without the exports. Apart, so that
    /// a few of them do not take the place of all others.
    pub large_answers: u32,
    /// Exports at once, from the first message read to the last byte sent;
    /// more are answered 503.
    pub exports: u32,
    /// From a new connection to the whole head of its first request.
    pub first_head: Duration,
    /// From an answer to the whole head of the next request. Longer than
    /// the minute the Gateway keeps an unused connection, so the Gateway
    /// closes it first and never sends a request into a closing one.
    pub head: Duration,
    /// For a request's whole body.
    pub body: Duration,
    /// For a handler to answer. Above the 8 s its calls may take together
    /// ([`HANDLER_BUDGET`](crate::platform::HANDLER_BUDGET)).
    pub handler: Duration,
    /// How long a client may not read a byte of its answer.
    pub stalled_write: Duration,
    /// For a client to read what waits for it, however steadily it reads.
    pub whole_write: Duration,
    /// For the running requests once the server stops. Below the 30 s
    /// Kubernetes waits before it kills the process.
    pub drain: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            connections: 1024,
            requests: 128,
            answers: 16 * 1024 * 1024,
            large_answers: 16 * 1024 * 1024,
            exports: 2,
            first_head: Duration::from_secs(10),
            head: Duration::from_secs(75),
            body: Duration::from_secs(15),
            handler: Duration::from_secs(12),
            stalled_write: Duration::from_secs(30),
            whole_write: Duration::from_secs(60),
            drain: Duration::from_secs(15),
        }
    }
}

/// How the server ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stopped {
    /// Every running request was answered.
    Drained,
    /// [`Limits::drain`] ran out first; what was open is cut.
    Cut,
}

/// Serves `assets` and the API on `listener` until `stop` resolves, then
/// finishes what runs.
pub async fn serve<H: Host + Ambient>(
    listener: TcpListener,
    host: Arc<H>,
    assets: &'static [Asset],
    limits: Limits,
    stop: impl Future<Output = ()> + Send,
) -> Stopped {
    let app = App {
        host,
        assets,
        limits,
        running: Arc::new(Semaphore::new(permits(limits.requests))),
        answers: Arc::new(Semaphore::new(permits(limits.answers))),
        large_answers: Arc::new(Semaphore::new(permits(limits.large_answers))),
        exports: Exports::new(permits(limits.exports)),
    };
    let connections = Arc::new(Semaphore::new(permits(limits.connections)));
    // Every connection holds a receiver until it ends.
    let (stopping, stopped) = watch::channel(false);
    let mut stop = std::pin::pin!(stop);
    loop {
        let (stream, slot) = tokio::select! {
            biased;
            () = &mut stop => break,
            accepted = accept(&listener, &connections, &*app.host) => accepted,
        };
        tokio::spawn(connection(app.clone(), stream, slot, stopped.clone()));
    }
    drop((listener, stopped));
    let drained = timeout(limits.drain, async {
        stopping.send_replace(true);
        stopping.closed().await;
        // A client that hung up leaves its request running: it may be in the
        // middle of a write.
        drop(app.running.acquire_many(limits.requests).await);
    });
    match drained.await {
        Ok(()) => Stopped::Drained,
        Err(_elapsed) => Stopped::Cut,
    }
}

/// Answers the platform's probes on a listener of their own, for as long as
/// it is polled: neither the console's connections nor its requests can
/// keep a probe from its answer. Not for the Gateway.
pub async fn serve_health<H: Ambient>(listener: TcpListener, host: Arc<H>) -> ! {
    let connections = Arc::new(Semaphore::new(permits(HEALTH_CONNECTIONS)));
    loop {
        let (stream, slot) = accept(&listener, &connections, &*host).await;
        tokio::spawn(async move {
            let service = service_fn(|request: Request<Incoming>| {
                std::future::ready(Ok::<_, Infallible>(probed(&request)))
            });
            let connection = http1::Builder::new()
                .timer(TokioTimer::new())
                .keep_alive(false)
                .max_buf_size(MAX_HEAD_BYTES)
                .serve_connection(TokioIo::new(stream), service);
            drop(timeout(HEALTH_WITHIN, connection).await);
            drop(slot);
        });
    }
}

fn probed(request: &Request<Incoming>) -> Response<Body> {
    if is_probe(request) {
        return healthy();
    }
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::NOT_FOUND;
    response
}

fn is_probe<B>(request: &Request<B>) -> bool {
    request.uri().path() == HEALTH_PATH && matches!(*request.method(), Method::GET | Method::HEAD)
}

fn permits(count: u32) -> usize {
    usize::try_from(count).unwrap_or(Semaphore::MAX_PERMITS)
}

/// The next connection, once there is room for one. A failed accept is
/// logged and tried again: it is about that connection or a lack of file
/// descriptors, never a reason to end the server.
async fn accept<H: Ambient>(
    listener: &TcpListener,
    connections: &Arc<Semaphore>,
    host: &H,
) -> (TcpStream, Option<OwnedSemaphorePermit>) {
    let slot = Arc::clone(connections).acquire_owned().await.ok();
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => return (stream, slot),
            Err(_refused) => {
                log::event(host, Level::Error, "server.accept-failed");
                sleep(ACCEPT_PAUSE).await;
            }
        }
    }
}

/// Serves one connection to its end.
async fn connection<H: Host + Ambient>(
    app: App<H>,
    stream: TcpStream,
    slot: Option<OwnedSemaphorePermit>,
    mut stop: watch::Receiver<bool>,
) {
    // Answers are written whole: waiting to fill a packet only delays them.
    // A socket that refuses the option still works.
    drop(stream.set_nodelay(true));
    let io = TokioIo::new(WriteDeadline::new(stream, app.limits));
    let Limits {
        first_head, head, ..
    } = app.limits;
    let progress = Arc::new(Progress::default());
    let of_requests = Arc::clone(&progress);
    let service = service_fn(move |request| {
        let (app, progress) = (app.clone(), Arc::clone(&of_requests));
        async move { Ok::<_, Infallible>(app.answer(request, &progress).await) }
    });
    let served = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(head)
        .max_buf_size(MAX_HEAD_BYTES)
        .serve_connection(io, service);
    let mut served = std::pin::pin!(served);
    // An error is the client's: it hung up, was too slow or sent no HTTP.
    // Each request that was one has its own log line.
    tokio::select! {
        biased;
        _ended = served.as_mut() => {}
        _stop = stop.changed() => {
            // Without a whole request nobody waits for an answer.
            if progress.whole.load(Ordering::SeqCst) {
                served.as_mut().graceful_shutdown();
                drop(served.await);
            }
        }
        () = progress.nothing_within(first_head) => {}
    }
    drop((slot, stop));
}

/// How far a connection's client has come.
#[derive(Debug, Default)]
struct Progress {
    /// The head of its first request is there.
    begun: AtomicBool,
    /// Its latest request is there whole, answered or not.
    whole: AtomicBool,
}

impl Progress {
    /// Resolves after `limit` if no request has begun by then.
    async fn nothing_within(&self, limit: Duration) {
        sleep(limit).await;
        if self.begun.load(Ordering::SeqCst) {
            std::future::pending::<()>().await;
        }
    }
}

/// What every connection shares.
#[derive(Debug)]
struct App<H> {
    host: Arc<H>,
    assets: &'static [Asset],
    limits: Limits,
    /// A permit per running request.
    running: Arc<Semaphore>,
    /// A permit per byte of the answers that wait for their client.
    answers: Arc<Semaphore>,
    /// The same for the large ones.
    large_answers: Arc<Semaphore>,
    exports: Exports,
}

/// By hand: `H` itself need not be `Clone`.
impl<H> Clone for App<H> {
    fn clone(&self) -> Self {
        Self {
            host: Arc::clone(&self.host),
            assets: self.assets,
            limits: self.limits,
            running: Arc::clone(&self.running),
            answers: Arc::clone(&self.answers),
            large_answers: Arc::clone(&self.large_answers),
            exports: self.exports.clone(),
        }
    }
}

impl<H: Host + Ambient> App<H> {
    async fn answer(&self, request: Request<Incoming>, progress: &Progress) -> Response<Body> {
        progress.begun.store(true, Ordering::SeqCst);
        progress.whole.store(false, Ordering::SeqCst);
        let request = read(request, self.limits.body).await;
        progress.whole.store(true, Ordering::SeqCst);
        if is_probe(&request) {
            return healthy();
        }
        // What an answer in place of the handler's needs of the request.
        let outline = outline(&request);
        let answered = match self.run(request).await {
            Ok(response) => self.hold(response).await,
            Err(why) => Err(why),
        };
        match answered {
            Ok(response) => response,
            Err(why) => self.unserved(outline, why).await,
        }
    }

    /// The handler's answer. On a task of its own: a panic ends the task
    /// and not the server, and a client that hangs up does not stop a write
    /// halfway. The time limit is the task's own: this future is dropped with
    /// the connection, and what the handler holds must be free in time even
    /// then.
    async fn run(&self, mut request: Request<Body>) -> Result<Response<Body>, Unserved> {
        let permit = Arc::clone(&self.running)
            .try_acquire_owned()
            .map_err(|_full| Unserved::Overloaded)?;
        request.extensions_mut().insert(self.exports.clone());
        let (host, assets) = (Arc::clone(&self.host), self.assets);
        let within = self.limits.handler;
        let handler = tokio::spawn(async move {
            let _running = permit;
            timeout(within, crate::http::handle(host, assets, request)).await
        });
        match handler.await {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(_elapsed)) => Err(Unserved::Expired),
            Err(_panicked) => Err(Unserved::Panicked),
        }
    }

    /// Counts an answer's bytes until the last of them is sent. One that
    /// every client gets from the same memory costs nothing, and an export
    /// keeps its place among the exports instead.
    async fn hold(&self, response: Response<Body>) -> Result<Response<Body>, Unserved> {
        if response.extensions().get::<SharedBody>().is_some() {
            return Ok(response);
        }
        let (mut parts, body) = response.into_parts();
        // The routes answer from memory, so nothing waits here.
        let bytes = to_bytes(body, usize::MAX)
            .await
            .map_err(|_broken| Unserved::Panicked)?;
        let room = if let Some(place) = parts.extensions.remove::<ExportPlace>() {
            Room::Export(place)
        } else {
            let size = u32::try_from(bytes.len()).map_err(|_huge| Unserved::Overloaded)?;
            let of_its_size = if bytes.len() > LARGE_ANSWER {
                &self.large_answers
            } else {
                &self.answers
            };
            let room = Arc::clone(of_its_size).try_acquire_many_owned(size);
            Room::Bytes(room.map_err(|_full| Unserved::Overloaded)?)
        };
        let held = Bytes::from_owner(Held { bytes, _room: room });
        Ok(Response::from_parts(parts, Body::from(held)))
    }

    /// The frame's answer to a request that no handler answered.
    async fn unserved(&self, mut request: Request<Body>, why: Unserved) -> Response<Body> {
        request.extensions_mut().insert(why);
        crate::http::handle(Arc::clone(&self.host), self.assets, request).await
    }
}

/// An answer's bytes with what they take from the others.
struct Held {
    bytes: Bytes,
    _room: Room,
}

/// Given back when dropped.
#[expect(dead_code, reason = "held for its drop alone")]
enum Room {
    /// Of [`Limits::answers`] or [`Limits::large_answers`].
    Bytes(OwnedSemaphorePermit),
    /// Of [`Limits::exports`].
    Export(ExportPlace),
}

impl AsRef<[u8]> for Held {
    fn as_ref(&self) -> &[u8] {
        &self.bytes
    }
}

/// `request` without its body and extensions.
fn outline<B>(request: &Request<B>) -> Request<Body> {
    let mut outline = Request::new(Body::empty());
    request.method().clone_into(outline.method_mut());
    request.uri().clone_into(outline.uri_mut());
    request.headers().clone_into(outline.headers_mut());
    outline
}

/// Always the same answer: the process serves requests.
fn healthy() -> Response<Body> {
    let mut response = Response::new(Body::from("ok"));
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

/// The request with its body read, at most [`MAX_BODY_BYTES`] and within
/// `limit`. One that could not be read has an empty body and says why:
/// [`BodyTooLarge`], [`Unserved::SlowBody`] or [`Malformed`].
async fn read(request: Request<Incoming>, limit: Duration) -> Request<Body> {
    let (parts, body) = request.into_parts();
    let mut request = Request::from_parts(parts, Body::empty());
    if declared_length(&request).is_some_and(|length| length > MAX_BODY_BYTES) {
        request.extensions_mut().insert(BodyTooLarge);
        return request;
    }
    let refusal = match timeout(limit, collected(body)).await {
        Ok(Ok(body)) => {
            *request.body_mut() = Body::from(body);
            return request;
        }
        Ok(Err(refusal)) => refusal,
        Err(_elapsed) => Refusal::Slow,
    };
    let extensions = request.extensions_mut();
    match refusal {
        Refusal::TooLarge => drop(extensions.insert(BodyTooLarge)),
        Refusal::Broken => drop(extensions.insert(Malformed)),
        Refusal::Slow => drop(extensions.insert(Unserved::SlowBody)),
    }
    request
}

/// Why a body was not read.
#[derive(Debug, PartialEq, Eq)]
enum Refusal {
    TooLarge,
    Broken,
    Slow,
}

/// A body in one buffer of at most [`MAX_BODY_BYTES`]. Each piece is copied
/// and let go: kept as they come, the pieces of a body in chunks of one
/// byte take forty times its size.
async fn collected<B>(mut body: B) -> Result<Vec<u8>, Refusal>
where
    B: HttpBody<Data = Bytes> + Unpin,
{
    let mut whole = Vec::new();
    while let Some(frame) = body.frame().await {
        // Trailers are of no use here.
        let Ok(piece) = frame.map_err(|_broken| Refusal::Broken)?.into_data() else {
            continue;
        };
        let size = whole.len().saturating_add(piece.len());
        if size > MAX_BODY_BYTES {
            return Err(Refusal::TooLarge);
        }
        if size > whole.capacity() {
            let doubled = whole.capacity().saturating_mul(2);
            let room = doubled.clamp(size, MAX_BODY_BYTES);
            whole.reserve_exact(room.saturating_sub(whole.len()));
        }
        whole.extend_from_slice(&piece);
    }
    Ok(whole)
}

fn declared_length<B>(request: &Request<B>) -> Option<usize> {
    let length = request.headers().get(CONTENT_LENGTH)?;
    length.to_str().ok()?.parse().ok()
}

/// A connection that fails once its client has not read a byte for
/// [`Limits::stalled_write`], or not all of what waits for it for
/// [`Limits::whole_write`]. Without the first, clients that never read
/// would keep their connections, and the server has a limited number;
/// without the second, a client that reads a byte now and then would keep
/// its answer in memory.
#[derive(Debug)]
struct WriteDeadline<S> {
    inner: S,
    limits: Limits,
    /// Runs while a write waits for the client.
    stalled: Option<Pin<Box<Sleep>>>,
    /// Runs from the first write that waits until everything is written.
    whole: Option<Pin<Box<Sleep>>>,
}

impl<S> WriteDeadline<S> {
    fn new(inner: S, limits: Limits) -> Self {
        Self {
            inner,
            limits,
            stalled: None,
            whole: None,
        }
    }

    /// `written` as it is, unless it has been pending for too long.
    fn bound<T>(
        &mut self,
        cx: &mut Context<'_>,
        written: Poll<io::Result<T>>,
    ) -> Poll<io::Result<T>> {
        if written.is_ready() {
            self.stalled = None;
            return written;
        }
        let Limits {
            stalled_write,
            whole_write,
            ..
        } = self.limits;
        let whole = self
            .whole
            .get_or_insert_with(|| Box::pin(sleep(whole_write)));
        let late = whole.as_mut().poll(cx).is_ready();
        let stalled = self
            .stalled
            .get_or_insert_with(|| Box::pin(sleep(stalled_write)));
        if stalled.as_mut().poll(cx).is_ready() || late {
            return Poll::Ready(Err(io::ErrorKind::TimedOut.into()));
        }
        Poll::Pending
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for WriteDeadline<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for WriteDeadline<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.inner).poll_write(cx, buf);
        self.bound(cx, written)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.inner).poll_write_vectored(cx, bufs);
        self.bound(cx, written)
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let flushed = Pin::new(&mut self.inner).poll_flush(cx);
        // hyper flushes once it has nothing left to write.
        if flushed.is_ready() {
            self.whole = None;
        }
        self.bound(cx, flushed)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let shut = Pin::new(&mut self.inner).poll_shutdown(cx);
        self.bound(cx, shut)
    }
}

/// Listens on `address`.
pub async fn listen(address: SocketAddr) -> io::Result<TcpListener> {
    TcpListener::bind(address).await
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use hyper::body::Frame;

    use super::*;

    /// A body in the pieces it was sent in.
    struct Pieces(VecDeque<Bytes>);

    impl HttpBody for Pieces {
        type Data = Bytes;
        type Error = Infallible;

        fn poll_frame(
            mut self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
            Poll::Ready(self.0.pop_front().map(|piece| Ok(Frame::data(piece))))
        }
    }

    fn pieces(size: usize, count: usize) -> Pieces {
        let piece = Bytes::from(vec![b'x'; size]);
        Pieces(std::iter::repeat_n(piece, count).collect())
    }

    #[tokio::test]
    async fn a_body_takes_its_limit_at_most_however_it_is_cut() {
        for size in [1, 7, 1000, 40_000, MAX_BODY_BYTES] {
            let body = collected(pieces(size, MAX_BODY_BYTES / size)).await;
            let body = body.unwrap();
            assert_eq!(body.len(), MAX_BODY_BYTES / size * size);
            assert!(body.capacity() <= MAX_BODY_BYTES, "{size}");
            let over = collected(pieces(size, MAX_BODY_BYTES / size + 1)).await;
            assert_eq!(over, Err(Refusal::TooLarge), "{size}");
        }
        assert_eq!(collected(pieces(1, 0)).await, Ok(Vec::new()));
    }

    #[tokio::test]
    async fn trailers_are_no_part_of_a_body() {
        let trailers = std::future::ready(Some(Ok(axum::http::HeaderMap::new())));
        let body = pieces(3, 2).with_trailers(trailers);
        assert_eq!(collected(body).await, Ok(b"xxxxxx".to_vec()));
    }
}
