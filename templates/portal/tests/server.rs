//! The HTTP server over real sockets: what bounds a client, a handler that
//! panics or hangs, the health check, and the graceful stop. The bytes are
//! written by hand, since a well-behaved client could not send them.

#![expect(
    clippy::disallowed_types,
    reason = "a client of the server, on real sockets"
)]

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use common::{ASSETS, INDEX};
use portal::Ambient;
use portal::ambient::NoRandomness;
use portal::ambient::fake::TestHost;
use portal::assets::{Asset, Encoding, Inflated};
use portal::kit::fake::{FakeConfig, FakeHost, FakeKv, FakeStream};
use portal::kit::{Bus, Host, KitError};
use portal::server::{Limits, Stopped, listen, serve, serve_health};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

/// Far more than any test needs; a hang fails here.
const PATIENCE: Duration = Duration::from_secs(8);
/// A limit that a test waits for.
const SHORT: Duration = Duration::from_millis(150);

/// What a call on the bus does.
#[derive(Debug, Clone, Copy)]
enum Call {
    Panics,
    /// Waits until the test adds a permit to [`SlowHost::go`].
    Waits,
}

/// The test host with a bus that a request can hang on or panic in.
#[derive(Debug)]
struct SlowHost {
    inner: TestHost,
    call: Call,
    waiting: AtomicUsize,
    go: Semaphore,
}

impl SlowHost {
    fn new(call: Call) -> Arc<Self> {
        Arc::new(Self {
            inner: TestHost::new(FakeHost::new()),
            call,
            waiting: AtomicUsize::new(0),
            go: Semaphore::new(0),
        })
    }

    /// Returns once `count` calls wait on the bus.
    async fn until_waiting(&self, count: usize) {
        let reached = async {
            while self.waiting.load(Ordering::SeqCst) < count {
                sleep(Duration::from_millis(2)).await;
            }
        };
        timeout(PATIENCE, reached)
            .await
            .unwrap_or_else(|_| panic!("no call: {:?}", self.inner.lines()));
    }

    fn logged(&self, what: &str) -> usize {
        let lines = self.inner.lines();
        lines.iter().filter(|line| line.contains(what)).count()
    }
}

impl Bus for SlowHost {
    async fn request_with_headers(
        &self,
        _subject: &str,
        _headers: &[(&str, &str)],
        _body: Vec<u8>,
        _timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        match self.call {
            Call::Panics => panic!("a handler's panic, on purpose"),
            Call::Waits => {
                self.waiting.fetch_add(1, Ordering::SeqCst);
                drop(self.go.acquire().await);
                Err(KitError::NoResponders)
            }
        }
    }
}

impl Host for SlowHost {
    type Config = FakeConfig;
    type Bus = Self;
    type Kv = FakeKv;
    type Stream = FakeStream;

    fn config(&self) -> &FakeConfig {
        Host::config(&self.inner)
    }
    fn bus(&self) -> &Self {
        self
    }
    fn kv(&self, name: &str) -> FakeKv {
        Host::kv(&self.inner, name)
    }
    fn stream(&self, name: &str) -> FakeStream {
        Host::stream(&self.inner, name)
    }
}

impl Ambient for SlowHost {
    fn now_unix_ms(&self) -> u64 {
        self.inner.now_unix_ms()
    }
    fn monotonic_ns(&self) -> u64 {
        Ambient::monotonic_ns(&self.inner)
    }
    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
        self.inner.fill_random(buf)
    }
    fn log(&self, line: &str) {
        self.inner.log(line);
    }
    async fn pause(&self, ns: u64) {
        self.inner.pause(ns).await;
    }
}

struct Running {
    host: Arc<SlowHost>,
    address: std::net::SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    server: JoinHandle<Stopped>,
}

impl Running {
    async fn start(call: Call, limits: Limits) -> Self {
        Self::with_assets(call, limits, ASSETS).await
    }

    async fn with_assets(call: Call, limits: Limits, assets: &'static [Asset]) -> Self {
        let listener = listen("127.0.0.1:0".parse().unwrap()).await.unwrap();
        let address = listener.local_addr().unwrap();
        let host = SlowHost::new(call);
        let (stop, stopped) = oneshot::channel();
        let server = tokio::spawn(serve(
            listener,
            Arc::clone(&host),
            assets,
            limits,
            async move {
                drop(stopped.await);
            },
        ));
        Self {
            host,
            address,
            stop: Some(stop),
            server,
        }
    }

    async fn connect(&self) -> TcpStream {
        TcpStream::connect(self.address).await.unwrap()
    }

    /// Sends `bytes` on a connection of its own and reads until the server
    /// closes it.
    async fn exchange(&self, bytes: &str) -> String {
        let mut stream = self.connect().await;
        stream.write_all(bytes.as_bytes()).await.unwrap();
        read_all(&mut stream).await
    }

    fn stop(&mut self) {
        self.stop.take().unwrap().send(()).unwrap();
    }

    async fn stopped(self) -> Stopped {
        timeout(PATIENCE, self.server).await.unwrap().unwrap()
    }
}

/// A request that the server waits for.
const STALLED_BODY: &[u8] =
    b"POST /api/v1/x HTTP/1.1\r\nhost: portal\r\ncontent-length: 9\r\n\r\n{";

/// What arrives until the server closes the connection.
async fn read_all(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    // A reset after the answer is an end too.
    drop(
        timeout(PATIENCE, stream.read_to_end(&mut bytes))
            .await
            .unwrap(),
    );
    String::from_utf8_lossy(&bytes).into_owned()
}

/// A request that asks the server to close the connection after it.
fn get(path: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nhost: portal\r\nconnection: close\r\n\r\n")
}

/// A route that calls a capability without a session.
fn calling() -> String {
    get("/auth/login").replacen("\r\n\r\n", "\r\nsec-fetch-site: same-origin\r\n\r\n", 1)
}

fn assert_status(answer: &str, status: u16) {
    assert!(
        answer.starts_with(&format!("HTTP/1.1 {status} ")),
        "{answer}"
    );
}

fn assert_envelope(answer: &str, status: u16, code: &str) {
    assert_status(answer, status);
    assert!(answer.contains("lf-request-id: "), "{answer}");
    assert!(
        answer.contains(&format!("{{\"error\":{{\"code\":\"{code}\"")),
        "{answer}"
    );
}

#[tokio::test]
async fn it_serves_the_ui_through_the_frame() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    let answer = running.exchange(&get("/")).await;
    assert_status(&answer, 200);
    assert!(answer.contains("content-security-policy: "), "{answer}");
    let console = String::from_utf8_lossy(INDEX);
    assert!(
        answer.ends_with(console.rsplit('>').next().unwrap()),
        "{answer}"
    );
    assert_eq!(running.host.logged("\"status\":200"), 1);
}

#[tokio::test]
async fn one_connection_carries_many_requests() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    let mut stream = running.connect().await;
    let first = "GET /healthz HTTP/1.1\r\nhost: portal\r\n\r\n";
    stream.write_all(first.as_bytes()).await.unwrap();
    stream.write_all(get("/theme.js").as_bytes()).await.unwrap();
    let answers = read_all(&mut stream).await;
    assert_eq!(answers.matches("HTTP/1.1 200 ").count(), 2, "{answers}");
    assert!(answers.ends_with("theme"), "{answers}");
}

#[tokio::test]
async fn the_health_check_needs_no_free_place() {
    let limits = Limits {
        requests: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Waits, limits).await;
    let mut held = running.connect().await;
    held.write_all(calling().as_bytes()).await.unwrap();
    running.host.until_waiting(1).await;
    let lines = running.host.inner.lines().len();

    let answer = running.exchange(&get("/healthz")).await;
    assert_status(&answer, 200);
    assert!(answer.ends_with("\r\n\r\nok"), "{answer}");
    assert!(answer.contains("cache-control: no-store"), "{answer}");
    let bodiless = get("/healthz").replacen("GET", "HEAD", 1);
    let bodiless = running.exchange(&bodiless).await;
    assert_status(&bodiless, 200);
    assert!(bodiless.ends_with("\r\n\r\n"), "{bodiless}");
    // A probe every few seconds would drown the log.
    assert_eq!(running.host.inner.lines().len(), lines);

    // Another method is an ordinary request, and finds no place.
    let post = get("/healthz").replacen("GET", "POST", 1);
    assert_envelope(&running.exchange(&post).await, 503, "unavailable");
}

#[tokio::test]
async fn the_probes_listener_answers_when_the_other_is_full() {
    let limits = Limits {
        connections: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    let _only = running.connect().await;
    sleep(SHORT).await;
    let listener = listen("127.0.0.1:0".parse().unwrap()).await.unwrap();
    let address = listener.local_addr().unwrap();
    let probes = tokio::spawn(serve_health(listener, Arc::clone(&running.host)));
    for (request, status) in [
        (get("/healthz"), 200),
        (get("/healthz").replacen("GET", "HEAD", 1), 200),
        (get("/healthz").replacen("GET", "POST", 1), 404),
        // Nothing of the console is here.
        (get("/"), 404),
        (get("/api/v1/session"), 404),
    ] {
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        assert_status(&read_all(&mut stream).await, status);
    }
    assert_eq!(running.host.inner.lines().len(), 0);
    probes.abort();
}

#[tokio::test]
async fn a_request_over_the_limit_is_answered_503_and_the_place_comes_back() {
    let limits = Limits {
        requests: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Waits, limits).await;
    let mut held = running.connect().await;
    held.write_all(calling().as_bytes()).await.unwrap();
    running.host.until_waiting(1).await;

    let refused = running.exchange(&get("/theme.js")).await;
    assert_envelope(&refused, 503, "unavailable");
    assert!(refused.contains("retry-after: 1"), "{refused}");
    assert_eq!(running.host.logged("server.overloaded"), 1);

    running.host.go.add_permits(1);
    read_all(&mut held).await;
    assert_status(&running.exchange(&get("/theme.js")).await, 200);
}

#[tokio::test]
async fn a_connection_over_the_limit_waits_for_a_place() {
    let limits = Limits {
        connections: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    let first = running.connect().await;
    let mut second = running.connect().await;
    second.write_all(get("/healthz").as_bytes()).await.unwrap();
    let mut byte = [0];
    assert!(timeout(SHORT, second.peek(&mut byte)).await.is_err());
    drop(first);
    assert_status(&read_all(&mut second).await, 200);
}

#[tokio::test]
async fn a_panic_answers_500_and_the_server_lives_on() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    for _ in 0..3 {
        let answer = running.exchange(&calling()).await;
        assert_envelope(&answer, 500, "internal");
        assert!(!answer.contains("on purpose"), "{answer}");
    }
    assert_eq!(running.host.logged("server.panicked"), 3);
    assert_status(&running.exchange(&get("/")).await, 200);
}

#[tokio::test]
async fn a_handler_that_hangs_is_answered_504() {
    let limits = Limits {
        handler: SHORT,
        requests: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Waits, limits).await;
    let answer = running.exchange(&calling()).await;
    assert_envelope(&answer, 504, "timeout");
    // Its place is free again.
    assert_status(&running.exchange(&get("/")).await, 200);
}

#[tokio::test]
async fn a_slow_head_ends_the_connection() {
    let limits = Limits {
        first_head: SHORT,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    for begun in ["", "GET / HTTP/1.1\r\nhost: por"] {
        let answer = running.exchange(begun).await;
        assert!(!answer.contains(" 200 "), "{answer}");
    }
    assert_eq!(running.host.inner.lines().len(), 0);
}

/// Longer than the wait for the first request: the Gateway keeps its
/// connections and sends the next request on them.
#[tokio::test]
async fn after_an_answer_a_connection_may_be_idle_for_longer() {
    let limits = Limits {
        first_head: SHORT,
        head: SHORT * 6,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    let mut stream = running.connect().await;
    let first = "GET /theme.js HTTP/1.1\r\nhost: portal\r\n\r\n";
    stream.write_all(first.as_bytes()).await.unwrap();
    sleep(SHORT * 2).await;
    stream.write_all(first.as_bytes()).await.unwrap();
    // Then the server closes it, or this would run out of patience.
    let answers = read_all(&mut stream).await;
    assert_eq!(answers.matches("HTTP/1.1 200 ").count(), 2, "{answers}");
}

/// A client that sends slowly takes no place from the others: a request
/// has one only once it is there whole.
#[tokio::test]
async fn a_body_that_stalls_takes_no_place() {
    let limits = Limits {
        requests: 1,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    let mut stalled = Vec::new();
    for _ in 0..8 {
        let mut stream = running.connect().await;
        stream.write_all(STALLED_BODY).await.unwrap();
        stalled.push(stream);
    }
    sleep(SHORT).await;
    assert_status(&running.exchange(&get("/theme.js")).await, 200);
    // And each is answered once it is whole.
    for mut stream in stalled {
        stream.write_all(b"12345678").await.unwrap();
        let mut answer = [0; 13];
        stream.read_exact(&mut answer).await.unwrap();
        assert_eq!(&answer, b"HTTP/1.1 403 ");
    }
}

#[tokio::test]
async fn a_slow_body_is_answered_408() {
    let limits = Limits {
        body: SHORT,
        ..Limits::default()
    };
    let running = Running::start(Call::Panics, limits).await;
    let answer = running
        .exchange("POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\ncontent-length: 9\r\n\r\n{")
        .await;
    assert_envelope(&answer, 408, "timeout");
    assert_eq!(running.host.logged("server.slow-body"), 1);
}

#[tokio::test]
async fn a_body_over_the_cap_is_answered_413() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    // Declared: refused before a byte of it is read.
    let declared = "POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\ncontent-length: 65537\r\n\r\n";
    assert_envelope(&running.exchange(declared).await, 413, "invalid");
    // Not declared: refused once it is over.
    let chunk = "x".repeat(65537);
    let chunked = format!(
        "POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\ntransfer-encoding: chunked\r\n\r\n10001\r\n{chunk}\r\n0\r\n\r\n"
    );
    assert_envelope(&running.exchange(&chunked).await, 413, "invalid");
    // At the cap it reaches the routes.
    let body = "x".repeat(65536);
    let at_cap = format!(
        "POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\nsec-fetch-site: same-origin\r\nx-lf-csrf: 1\r\ncontent-type: application/json\r\ncontent-length: 65536\r\n\r\n{body}"
    );
    assert_envelope(&running.exchange(&at_cap).await, 404, "not-found");
}

#[tokio::test]
async fn a_malformed_request_is_answered_400() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    assert_status(&running.exchange("no http at all\r\n\r\n").await, 400);
    let broken = "POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n";
    assert_envelope(&running.exchange(broken).await, 400, "invalid");
    assert_status(&running.exchange(&get("/")).await, 200);
}

#[tokio::test]
async fn a_client_that_hangs_up_does_not_stop_its_request() {
    let mut running = Running::start(Call::Waits, Limits::default()).await;
    let mut stream = running.connect().await;
    stream.write_all(calling().as_bytes()).await.unwrap();
    running.host.until_waiting(1).await;
    drop(stream);
    sleep(SHORT).await;
    running.stop();
    let host = Arc::clone(&running.host);
    host.go.add_permits(1);
    assert_eq!(running.stopped().await, Stopped::Drained);
    assert_eq!(host.logged("\"route\":\"/auth/login\""), 1);
}

#[tokio::test]
async fn a_stop_finishes_what_runs_and_takes_nothing_new() {
    let mut running = Running::start(Call::Waits, Limits::default()).await;
    let idle = running.connect().await;
    let mut stream = running.connect().await;
    stream.write_all(calling().as_bytes()).await.unwrap();
    running.host.until_waiting(1).await;
    running.stop();
    let host = Arc::clone(&running.host);
    let address = running.address;
    let refused = async {
        while TcpStream::connect(address).await.is_ok() {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(PATIENCE, refused).await.unwrap();
    host.go.add_permits(1);
    let answer = read_all(&mut stream).await;
    assert!(answer.starts_with("HTTP/1.1 "), "{answer}");
    assert_eq!(running.stopped().await, Stopped::Drained);
    drop(idle);
}

/// More than the sockets of both sides hold.
static LARGE: [u8; 32 << 20] = [b'x'; 32 << 20];
static LARGE_ASSETS: [Asset; 1] = [Asset {
    path: "/large.txt",
    content_type: "text/plain; charset=utf-8",
    body: &LARGE,
    encoding: Encoding::Identity,
    inflated: Inflated::new(),
}];

#[tokio::test]
async fn a_client_that_reads_nothing_loses_its_connection() {
    let limits = Limits {
        connections: 1,
        stalled_write: SHORT,
        ..Limits::default()
    };
    let running = Running::with_assets(Call::Panics, limits, &LARGE_ASSETS).await;
    let mut stalled = running.connect().await;
    stalled
        .write_all(get("/large.txt").as_bytes())
        .await
        .unwrap();
    // It had the only place, and never reads.
    assert_status(&running.exchange(&get("/healthz")).await, 200);
    // A client that reads gets all of it.
    let whole = running.exchange(&get("/large.txt")).await;
    assert_status(&whole, 200);
    assert!(whole.len() > LARGE.len(), "{} bytes", whole.len());
    drop(stalled);
}

/// Steadily, but far too slowly: each read keeps the connection from
/// stalling, and the answer would stay in memory for hours.
#[tokio::test]
async fn a_client_that_trickles_loses_its_connection() {
    let limits = Limits {
        whole_write: SHORT * 4,
        ..Limits::default()
    };
    let running = Running::with_assets(Call::Panics, limits, &LARGE_ASSETS).await;
    let mut trickling = running.connect().await;
    trickling
        .write_all(get("/large.txt").as_bytes())
        .await
        .unwrap();
    let mut read = 0;
    let ended = async {
        let mut some = vec![0; 64 * 1024];
        while let Ok(bytes @ 1..) = trickling.read(&mut some).await {
            read += bytes;
            sleep(SHORT / 15).await;
        }
    };
    timeout(PATIENCE, ended).await.unwrap();
    assert!(read < LARGE.len(), "{read} bytes");
}

/// The time for an answer begins anew with each: a connection may live and
/// carry many for longer.
#[tokio::test]
async fn the_time_for_an_answer_is_each_answers_own() {
    let limits = Limits {
        whole_write: SHORT * 10,
        ..Limits::default()
    };
    let running = Running::with_assets(Call::Panics, limits, &LARGE_ASSETS).await;
    let mut stream = running.connect().await;
    let request = "GET /large.txt HTTP/1.1\r\nhost: portal\r\n\r\n";
    let head = get("/large.txt").replacen("GET", "HEAD", 1);
    let head = running.exchange(&head).await;
    let head = head.replace("connection: close\r\n", "").len();
    let mut whole = vec![0; head + LARGE.len()];
    for _ in 0..3 {
        stream.write_all(request.as_bytes()).await.unwrap();
        let answer = stream.read_exact(&mut whole);
        timeout(PATIENCE, answer).await.unwrap().unwrap();
        assert!(whole.starts_with(b"HTTP/1.1 200 "));
        assert!(whole.ends_with(b"xxx"));
        sleep(SHORT * 5).await;
    }
}

/// Bytes on the wire, not chunks, count against the limit.
#[tokio::test]
async fn a_body_in_chunks_of_one_byte_is_one_like_any_other() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    let head = "POST /api/v1/x HTTP/1.1\r\nhost: portal\r\nconnection: close\r\ntransfer-encoding: chunked\r\n\r\n";
    for (chunks, status) in [(65_000, 403), (65_537, 413)] {
        let body = "1\r\nx\r\n".repeat(chunks);
        let answer = running.exchange(&format!("{head}{body}0\r\n\r\n")).await;
        assert_status(&answer, status);
    }
}

/// Nobody waits for an answer to half a request.
#[tokio::test]
async fn a_stop_closes_what_is_no_whole_request_at_once() {
    let mut running = Running::start(Call::Panics, Limits::default()).await;
    let mut streams = Vec::new();
    for begun in [b"GET / HTTP/1.1\r\nhost: por".as_slice(), STALLED_BODY, b""] {
        let mut stream = running.connect().await;
        stream.write_all(begun).await.unwrap();
        streams.push(stream);
    }
    sleep(SHORT).await;
    running.stop();
    // Well below the time to drain, and to send a head or a body.
    let stopped = timeout(Duration::from_secs(2), running.stopped()).await;
    assert_eq!(stopped, Ok(Stopped::Drained));
    for mut stream in streams {
        assert_eq!(read_all(&mut stream).await, "");
    }
}

/// `index.html` is made for each request, for its nonce: such answers are
/// counted until they are sent. Files are not: all clients share them.
static LARGE_INDEX: [Asset; 2] = [
    Asset {
        path: "/index.html",
        content_type: "text/html; charset=utf-8",
        body: &LARGE,
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
    Asset {
        path: "/large.txt",
        content_type: "text/plain; charset=utf-8",
        body: &LARGE,
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    },
];

#[tokio::test]
async fn answers_nobody_reads_are_bounded_together() {
    let limits = Limits {
        large_answers: u32::try_from(LARGE.len()).unwrap() * 3 / 2,
        ..Limits::default()
    };
    let running = Running::with_assets(Call::Panics, limits, &LARGE_INDEX).await;
    let mut stalled = running.connect().await;
    stalled.write_all(get("/").as_bytes()).await.unwrap();
    // Its answer is on the way.
    stalled.peek(&mut [0]).await.unwrap();

    let refused = running.exchange(&get("/")).await;
    assert_envelope(&refused, 503, "unavailable");
    assert_status(&running.exchange(&get("/large.txt")).await, 200);
    // The small ones have their own room: this one is made per request too.
    let small = running.exchange(&get("/missing.js")).await;
    assert_envelope(&small, 404, "not-found");
    // Once it is gone, there is room again.
    drop(stalled);
    let again = async {
        while !running
            .exchange(&get("/"))
            .await
            .starts_with("HTTP/1.1 200 ")
        {
            sleep(SHORT).await;
        }
    };
    timeout(PATIENCE, again).await.unwrap();
}

/// The length of the `GET`, on the wire too.
#[tokio::test]
async fn a_head_names_the_length_of_the_get() {
    let running = Running::start(Call::Panics, Limits::default()).await;
    for path in ["/", "/theme.js", "/missing.js", "/healthz"] {
        let whole = running.exchange(&get(path)).await;
        let head = get(path).replacen("GET", "HEAD", 1);
        let head = running.exchange(&head).await;
        let (_, body) = whole.split_once("\r\n\r\n").unwrap();
        let length = format!("content-length: {}\r\n", body.len());
        assert!(head.contains(&length), "{path}: {length} not in {head}");
        assert!(head.ends_with("\r\n\r\n"), "{head}");
    }
}

#[tokio::test]
async fn a_stop_does_not_wait_for_ever() {
    let limits = Limits {
        drain: SHORT,
        ..Limits::default()
    };
    let mut running = Running::start(Call::Waits, limits).await;
    let mut stream = running.connect().await;
    stream.write_all(calling().as_bytes()).await.unwrap();
    running.host.until_waiting(1).await;
    running.stop();
    assert_eq!(running.stopped().await, Stopped::Cut);
}
