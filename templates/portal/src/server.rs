//! The HTTP server: the only module that sees `hyper` and sockets.
//!
//! It takes connections, reads each request whole and hands it to the
//! request frame ([`crate::http::handle`]). What the platform's Gateway in
//! front does not promise is bounded here, with [`Limits`]:
//!
//! - a request head, a body, an answer nobody reads and a handler each have
//!   a time limit, and connections and running requests a count;
//! - a body above [`MAX_BODY_BYTES`] is not read to its end;
//! - a handler that panics answers 500, and the server lives on;
//! - when `stop` resolves, no new connection is taken, and running requests
//!   get [`Limits::drain`] to finish.
//!
//! `GET /healthz` answers here, before every limit but the connections'
//! and without the host: it says that this process serves requests, not
//! that NATS is there. Restarting the server would not bring NATS back.

#![expect(
    clippy::disallowed_types,
    reason = "the seam: the one module that opens sockets"
)]

use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, ready};
use std::time::Duration;

use axum::body::Body;
use axum::http::header::{
    CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, HeaderValue, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{Method, Request, Response};
use http_body_util::{BodyExt as _, LengthLimitError, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::server::graceful::{GracefulShutdown, Watcher};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::{Sleep, sleep, timeout};

use crate::assets::Asset;
use crate::http::{BodyTooLarge, Malformed, Unserved};
use crate::kit::Host;
use crate::log::{self, Level};
use crate::{Ambient, MAX_BODY_BYTES};

/// Where the platform's probes ask whether the server serves requests.
pub const HEALTH_PATH: &str = "/healthz";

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
    /// From an idle connection to a request's whole head. Longer than the
    /// minute a proxy keeps an unused connection, so the proxy closes it
    /// first and never sends a request into a closing one.
    pub head: Duration,
    /// For a request's whole body.
    pub body: Duration,
    /// For a handler to answer. Above the 8 s its calls may take together
    /// ([`HANDLER_BUDGET`](crate::platform::HANDLER_BUDGET)).
    pub handler: Duration,
    /// How long a client may not read a byte of its answer.
    pub stalled_write: Duration,
    /// For the running requests once the server stops. Below the 30 s
    /// Kubernetes waits before it kills the process.
    pub drain: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            connections: 1024,
            requests: 128,
            head: Duration::from_secs(75),
            body: Duration::from_secs(15),
            handler: Duration::from_secs(12),
            stalled_write: Duration::from_secs(30),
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
    };
    let connections = Arc::new(Semaphore::new(permits(limits.connections)));
    let graceful = GracefulShutdown::new();
    let mut stop = std::pin::pin!(stop);
    loop {
        let (stream, slot) = tokio::select! {
            biased;
            () = &mut stop => break,
            accepted = accept(&listener, &connections, &*app.host) => accepted,
        };
        tokio::spawn(connection(app.clone(), stream, slot, graceful.watcher()));
    }
    drop(listener);
    let drained = timeout(limits.drain, async {
        graceful.shutdown().await;
        // A client that hung up leaves its request running: it may be in the
        // middle of a write.
        drop(app.running.acquire_many(limits.requests).await);
    });
    match drained.await {
        Ok(()) => Stopped::Drained,
        Err(_elapsed) => Stopped::Cut,
    }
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
    watcher: Watcher,
) {
    // Answers are written whole: waiting to fill a packet only delays them.
    // A socket that refuses the option still works.
    drop(stream.set_nodelay(true));
    let io = TokioIo::new(WriteDeadline::new(stream, app.limits.stalled_write));
    let head = app.limits.head;
    let service = service_fn(move |request| {
        let app = app.clone();
        async move { Ok::<_, Infallible>(app.answer(request).await) }
    });
    let connection = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(head)
        .max_buf_size(MAX_BODY_BYTES)
        .serve_connection(io, service);
    // An error is the client's: it hung up, was too slow or sent no HTTP.
    // Each request that was one has its own log line.
    drop(watcher.watch(connection).await);
    drop(slot);
}

/// What every connection shares.
#[derive(Debug)]
struct App<H> {
    host: Arc<H>,
    assets: &'static [Asset],
    limits: Limits,
    /// A permit per running request.
    running: Arc<Semaphore>,
}

/// By hand: `H` itself need not be `Clone`.
impl<H> Clone for App<H> {
    fn clone(&self) -> Self {
        Self {
            host: Arc::clone(&self.host),
            assets: self.assets,
            limits: self.limits,
            running: Arc::clone(&self.running),
        }
    }
}

impl<H: Host + Ambient> App<H> {
    async fn answer(&self, request: Request<Incoming>) -> Response<Body> {
        if request.uri().path() == HEALTH_PATH
            && matches!(*request.method(), Method::GET | Method::HEAD)
        {
            return healthy();
        }
        let Ok(permit) = Arc::clone(&self.running).try_acquire_owned() else {
            return self.unserved(outline(&request), Unserved::Overloaded).await;
        };
        let request = read(request, self.limits.body).await;
        // What an answer to a failed handler needs of the request.
        let outline = outline(&request);
        // On a task of its own: a panic ends the task and not the server,
        // and a client that hangs up does not stop a write halfway.
        let (host, assets) = (Arc::clone(&self.host), self.assets);
        let mut handler = tokio::spawn(async move {
            let _running = permit;
            crate::http::handle(host, assets, request).await
        });
        match timeout(self.limits.handler, &mut handler).await {
            Ok(Ok(response)) => response,
            Ok(Err(_panicked)) => self.unserved(outline, Unserved::Panicked).await,
            Err(_elapsed) => {
                handler.abort();
                self.unserved(outline, Unserved::Expired).await
            }
        }
    }

    /// The frame's answer to a request that no handler answered.
    async fn unserved(&self, mut request: Request<Body>, why: Unserved) -> Response<Body> {
        request.extensions_mut().insert(why);
        crate::http::handle(Arc::clone(&self.host), self.assets, request).await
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
    match timeout(limit, Limited::new(body, MAX_BODY_BYTES).collect()).await {
        Ok(Ok(body)) => *request.body_mut() = Body::from(body.to_bytes()),
        Ok(Err(error)) if error.is::<LengthLimitError>() => {
            request.extensions_mut().insert(BodyTooLarge);
        }
        Ok(Err(_broken)) => {
            request.extensions_mut().insert(Malformed);
        }
        Err(_elapsed) => {
            request.extensions_mut().insert(Unserved::SlowBody);
        }
    }
    request
}

fn declared_length<B>(request: &Request<B>) -> Option<usize> {
    let length = request.headers().get(CONTENT_LENGTH)?;
    length.to_str().ok()?.parse().ok()
}

/// A connection that fails once its client has not read a byte for `limit`
/// while there was something to send. Without it, clients that never read
/// would keep their connections, and the server has a limited number.
#[derive(Debug)]
struct WriteDeadline<S> {
    inner: S,
    limit: Duration,
    /// Runs while a write waits for the client.
    waiting: Option<Pin<Box<Sleep>>>,
}

impl<S> WriteDeadline<S> {
    fn new(inner: S, limit: Duration) -> Self {
        Self {
            inner,
            limit,
            waiting: None,
        }
    }

    /// `written` as it is, unless it has been pending for too long.
    fn bound<T>(
        &mut self,
        cx: &mut Context<'_>,
        written: Poll<io::Result<T>>,
    ) -> Poll<io::Result<T>> {
        if written.is_ready() {
            self.waiting = None;
            return written;
        }
        let limit = self.limit;
        let waiting = self.waiting.get_or_insert_with(|| Box::pin(sleep(limit)));
        ready!(waiting.as_mut().poll(cx));
        Poll::Ready(Err(io::ErrorKind::TimedOut.into()))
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
