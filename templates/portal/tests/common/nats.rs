//! A NATS server in memory, for the tests of `src/nats.rs`: the text
//! protocol, permissions, a user key's signature, TLS, and of `JetStream`
//! what a key-value bucket and a stream answer to the calls the portal
//! makes. It answers with the words and codes of a real `nats-server`;
//! `tests/nats.rs` runs the same checks against one.

#![allow(dead_code, reason = "each test binary uses only part of it")]
#![expect(
    clippy::disallowed_types,
    reason = "a server of its own, for the tests only"
)]

use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, BufReader,
};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;

const NONCE: &str = "a-nonce-of-the-stub";
const TIME: &str = "2026-12-18T09:30:00.25Z";

/// What the stub refuses, holds and has seen.
#[derive(Default)]
pub(crate) struct World {
    /// Publishing on or subscribing to a subject that starts so is refused.
    pub denied: Vec<String>,
    /// Subjects someone subscribes to and never answers on.
    pub silent: Vec<String>,
    /// Buckets and streams that exist.
    pub streams: Vec<String>,
    /// Compare-and-set answers with the code of a write in flight, so often.
    pub in_flight: usize,
    /// `(user JWT, public user key)` that may connect; anyone if `None`.
    pub user: Option<(String, String)>,
    /// Every message sent: subject, headers as text, body.
    pub sent: Vec<(String, String, Vec<u8>)>,
    /// Every subject subscribed to.
    pub subscribed: Vec<String>,
    log: Vec<Record>,
}

/// One stored message; its sequence is its place, from 1.
#[derive(Clone)]
struct Record {
    stream: String,
    subject: String,
    headers: String,
    body: Vec<u8>,
}

/// A running stub.
pub(crate) struct Stub {
    pub address: SocketAddr,
    pub world: Arc<Mutex<World>>,
    tls: Option<TlsAcceptor>,
    server: JoinHandle<()>,
}

impl Drop for Stub {
    fn drop(&mut self) {
        self.server.abort();
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Stub {
    pub(crate) async fn start(world: World, tls: Option<TlsAcceptor>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let world = Arc::new(Mutex::new(world));
        let server = tokio::spawn(accept(listener, Arc::clone(&world), tls.clone()));
        Self {
            address,
            world,
            tls,
            server,
        }
    }

    /// Ends the server and every connection to it.
    pub(crate) async fn stop(&mut self) {
        self.server.abort();
        drop((&mut self.server).await);
    }

    /// Starts it again on the same address, with what it held.
    pub(crate) async fn restart(&mut self) {
        let listener = TcpListener::bind(self.address).await.unwrap();
        self.server = tokio::spawn(accept(listener, Arc::clone(&self.world), self.tls.clone()));
    }
}

async fn accept(listener: TcpListener, world: Arc<Mutex<World>>, tls: Option<TlsAcceptor>) {
    // Dropped with this task, which ends every connection.
    let mut connections = tokio::task::JoinSet::new();
    while let Ok((stream, _)) = listener.accept().await {
        let (world, tls) = (Arc::clone(&world), tls.clone());
        connections.spawn(async move {
            // A connection that breaks is the client's or the test's doing.
            drop(greet(stream, world, tls).await);
        });
    }
}

/// The first line goes out in the clear, then TLS starts: as NATS does it.
async fn greet(
    mut stream: TcpStream,
    world: Arc<Mutex<World>>,
    tls: Option<TlsAcceptor>,
) -> std::io::Result<()> {
    let info = json!({
        "server_id": "stub", "server_name": "stub", "version": "2.12.0", "proto": 1,
        "host": "127.0.0.1", "port": 4222, "headers": true, "max_payload": 1_048_576,
        "jetstream": true, "nonce": NONCE, "auth_required": lock(&world).user.is_some(),
        "tls_required": tls.is_some(),
    });
    stream
        .write_all(format!("INFO {info}\r\n").as_bytes())
        .await?;
    match tls {
        None => Connection::new(stream, world).serve().await,
        Some(tls) => {
            let stream = tls.accept(stream).await?;
            Connection::new(stream, world).serve().await
        }
    }
}

struct Connection<S> {
    stream: BufReader<S>,
    world: Arc<Mutex<World>>,
    /// Subscribed subjects with their ids.
    subscriptions: Vec<(String, String)>,
}

/// What a request gets back: headers (with the `NATS/1.0` line, or empty)
/// and body.
type Reply = (String, Vec<u8>);

impl<S: AsyncRead + AsyncWrite + Unpin> Connection<S> {
    fn new(stream: S, world: Arc<Mutex<World>>) -> Self {
        Self {
            stream: BufReader::new(stream),
            world,
            subscriptions: Vec::new(),
        }
    }

    async fn serve(mut self) -> std::io::Result<()> {
        let mut welcome = true;
        while welcome {
            let mut line = String::new();
            if self.stream.read_line(&mut line).await? == 0 {
                return Ok(());
            }
            let words: Vec<&str> = line.split_whitespace().collect();
            match words.as_slice() {
                ["CONNECT", ..] => {
                    let options = line.strip_prefix("CONNECT ").unwrap();
                    welcome = self.may_connect(&serde_json::from_str(options).unwrap());
                }
                ["PING"] => self.write(b"PONG\r\n").await?,
                ["SUB", subject, ..] if lock(&self.world).refuses(subject) => {
                    let error = format!(
                        "-ERR 'Permissions Violation for Subscription to \"{subject}\"'\r\n"
                    );
                    self.write(error.as_bytes()).await?;
                }
                ["SUB", subject, .., id] => {
                    lock(&self.world).subscribed.push((*subject).to_owned());
                    self.subscriptions
                        .push(((*subject).to_owned(), (*id).to_owned()));
                }
                ["PUB" | "HPUB", subject, rest @ ..] => {
                    let headers = *words.first().unwrap() == "HPUB";
                    self.publish(subject, rest, headers).await?;
                }
                _ => {}
            }
        }
        self.write(b"-ERR 'Authorization Violation'\r\n").await
    }

    async fn write(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.stream.write_all(bytes).await?;
        self.stream.flush().await
    }

    fn may_connect(&self, options: &Value) -> bool {
        lock(&self.world).user.as_ref().is_none_or(|(jwt, key)| {
            let signature = base64url_decode(options["sig"].as_str().unwrap_or_default());
            options["jwt"] == jwt.as_str()
                && nkeys::KeyPair::from_public_key(key)
                    .unwrap()
                    .verify(NONCE.as_bytes(), &signature)
                    .is_ok()
        })
    }

    async fn publish(
        &mut self,
        subject: &str,
        rest: &[&str],
        has_headers: bool,
    ) -> std::io::Result<()> {
        let sizes = if has_headers { 2 } else { 1 };
        let (reply_to, sizes) = rest.split_at(rest.len() - sizes);
        let size = |at: usize| sizes[at].parse::<usize>().unwrap();
        let total = size(sizes.len() - 1);
        let mut payload = vec![0; total + 2];
        self.stream.read_exact(&mut payload).await?;
        payload.truncate(total);
        let body = payload.split_off(if has_headers { size(0) } else { 0 });
        let headers = String::from_utf8(payload).unwrap();

        let answer = lock(&self.world).receive(subject, headers, body);
        match (answer, reply_to) {
            (Answer::Refused, _) => {
                let error =
                    format!("-ERR 'Permissions Violation for Publish to \"{subject}\"'\r\n");
                self.write(error.as_bytes()).await
            }
            (Answer::Reply(reply), [reply_to]) => self.deliver(reply_to, reply).await,
            _ => Ok(()),
        }
    }

    async fn deliver(&mut self, subject: &str, (headers, body): Reply) -> std::io::Result<()> {
        let id = self
            .subscriptions
            .iter()
            .find(|(pattern, _)| {
                pattern
                    .strip_suffix('*')
                    .is_some_and(|prefix| subject.starts_with(prefix))
            })
            .map(|(_, id)| id.clone())
            .unwrap();
        let mut message = if headers.is_empty() {
            format!("MSG {subject} {id} {}\r\n", body.len())
        } else {
            let total = headers.len() + body.len();
            format!("HMSG {subject} {id} {} {total}\r\n{headers}", headers.len())
        }
        .into_bytes();
        message.extend(body);
        message.extend(b"\r\n");
        self.write(&message).await
    }
}

enum Answer {
    Refused,
    /// Taken, with nothing to say.
    Silence,
    Reply(Reply),
}

fn json_reply(value: &Value) -> Answer {
    Answer::Reply((String::new(), value.to_string().into_bytes()))
}

fn status(line: &str) -> Answer {
    Answer::Reply((format!("NATS/1.0 {line}\r\n\r\n"), Vec::new()))
}

fn header<'a>(headers: &'a str, name: &str) -> Option<&'a str> {
    headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.trim())
}

impl World {
    pub(crate) fn with(streams: &[&str]) -> Self {
        Self {
            streams: streams.iter().map(|s| (*s).to_owned()).collect(),
            ..Self::default()
        }
    }

    fn refuses(&self, subject: &str) -> bool {
        self.denied.iter().any(|prefix| subject.starts_with(prefix))
    }

    fn receive(&mut self, subject: &str, headers: String, body: Vec<u8>) -> Answer {
        if self.refuses(subject) {
            return Answer::Refused;
        }
        self.sent
            .push((subject.to_owned(), headers.clone(), body.clone()));
        if self.silent.iter().any(|silent| silent == subject) {
            return Answer::Silence;
        }
        if subject == "svc.echo" {
            return Answer::Reply((String::new(), body));
        }
        if let Some(stream) = subject.strip_prefix("$JS.API.STREAM.INFO.") {
            return json_reply(&self.stream_info(stream));
        }
        if let Some(rest) = subject.strip_prefix("$JS.API.DIRECT.GET.") {
            return self.direct_get(rest, &body);
        }
        let stream = subject.strip_prefix("$KV.").map_or_else(
            || subject.split('.').next().unwrap_or_default().to_owned(),
            |rest| format!("KV_{}", rest.split('.').next().unwrap_or_default()),
        );
        if self.streams.contains(&stream) {
            return self.append(Record {
                stream,
                subject: subject.to_owned(),
                headers,
                body,
            });
        }
        status("503")
    }

    fn stream_info(&self, stream: &str) -> Value {
        if !self.streams.iter().any(|name| name == stream) {
            return json!({ "error": { "code": 404, "err_code": 10059, "description": "stream not found" } });
        }
        json!({
            "config": {
                "name": stream, "retention": "limits", "discard": "new", "storage": "file",
                "num_replicas": 1, "max_msgs_per_subject": 1, "allow_direct": true,
            },
            "created": TIME,
            "state": {
                "messages": 0, "bytes": 0, "first_seq": 0, "first_ts": TIME, "last_seq": 0,
                "last_ts": TIME, "consumer_count": 0,
            },
        })
    }

    /// The last sequence on `subject`, 0 if there is none.
    fn last_on(&self, stream: &str, subject: &str) -> usize {
        self.log
            .iter()
            .rposition(|record| record.stream == stream && record.subject == subject)
            .map_or(0, |at| at + 1)
    }

    fn append(&mut self, record: Record) -> Answer {
        let known = header(&record.headers, "Nats-Msg-Id").and_then(|id| {
            self.log
                .iter()
                .position(|old| header(&old.headers, "Nats-Msg-Id") == Some(id))
        });
        if let Some(at) = known {
            return json_reply(
                &json!({ "stream": record.stream, "seq": at + 1, "duplicate": true }),
            );
        }
        if let Some(expected) = header(&record.headers, "Nats-Expected-Last-Subject-Sequence") {
            if self.in_flight > 0 {
                self.in_flight -= 1;
                return json_reply(
                    &json!({ "error": { "code": 400, "err_code": 10164, "description": "wrong last sequence" } }),
                );
            }
            let last = self.last_on(&record.stream, &record.subject);
            if expected != last.to_string() {
                return json_reply(
                    &json!({ "error": { "code": 400, "err_code": 10071, "description": format!("wrong last sequence: {last}") } }),
                );
            }
        }
        let stream = record.stream.clone();
        self.log.push(record);
        json_reply(&json!({ "stream": stream, "seq": self.log.len() }))
    }

    /// `<stream>.<subject>` for the last message on a subject, `<stream>`
    /// with `{"seq": n}` for one by sequence.
    fn direct_get(&self, rest: &str, body: &[u8]) -> Answer {
        let (stream, seq) = if let Some((stream, subject)) = rest.split_once('.') {
            (stream, self.last_on(stream, subject))
        } else {
            let query: Value = serde_json::from_slice(body).unwrap();
            let seq = usize::try_from(query["seq"].as_u64().unwrap()).unwrap();
            (rest, seq)
        };
        if !self.streams.iter().any(|name| name == stream) {
            return status("503");
        }
        let found = seq
            .checked_sub(1)
            .and_then(|at| self.log.get(at))
            .filter(|record| record.stream == stream);
        let Some(record) = found else {
            return status("404 Message Not Found");
        };
        let operation = header(&record.headers, "KV-Operation")
            .map_or_else(String::new, |op| format!("KV-Operation: {op}\r\n"));
        let headers = format!(
            "NATS/1.0\r\n{operation}Nats-Stream: {stream}\r\nNats-Subject: {}\r\nNats-Sequence: {seq}\r\nNats-Time-Stamp: {TIME}\r\n\r\n",
            record.subject
        );
        Answer::Reply((headers, record.body.clone()))
    }
}

/// Base64 with the URL alphabet and no padding; empty if it is not that.
fn base64url_decode(text: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = Vec::new();
    let mut bits: u32 = 0;
    let mut held = 0;
    for byte in text.bytes() {
        let Some(value) = ALPHABET.iter().position(|b| *b == byte) else {
            return Vec::new();
        };
        bits = (bits << 6 | u32::try_from(value).unwrap()) & 0xffff;
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push(u8::try_from(bits >> held & 0xff).unwrap());
        }
    }
    out
}
