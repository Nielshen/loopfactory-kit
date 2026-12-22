//! The kit's [`Bus`], [`Kv`] and [`Stream`] on one NATS connection: the
//! only module that sees `async-nats`.
//!
//! The connection is made and kept in the background. The server starts
//! without NATS, and comes back when NATS does; until then every call fails
//! at once as `Unavailable`.
//!
//! **What an error means** is the kit's contract ([`KitError`]):
//!
//! | NATS | [`KitError`] |
//! |---|---|
//! | the user may not publish on the subject; a subject or header that cannot go on the wire; another stream stored the message | `Denied` |
//! | no reply in time, connection up | `Timeout` |
//! | nobody subscribes to the subject of a request | `NoResponders` |
//! | the key is at another revision | `RevisionMismatch` with that revision |
//! | no connection, no such bucket or stream, anything else | `Unavailable` |
//!
//! A server reports a missing permission beside the call, on the connection,
//! and never answers the call itself. So each call also listens for a
//! violation of its own subject (`Concern`): without that, every wrong
//! grant would look like a timeout.

use std::collections::BTreeMap;
use std::fmt;
use std::pin::Pin;
use std::str::FromStr as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_nats::connection::State;
use async_nats::jetstream::ErrorCode;
use async_nats::jetstream::context::{ContextBuilder, KeyValueErrorKind, PublishErrorKind};
use async_nats::jetstream::kv::{self, EntryErrorKind, Operation, UpdateErrorKind};
use async_nats::jetstream::stream::DirectGetErrorKind;
use async_nats::{
    Client, ClientError, ConnectErrorKind, ConnectOptions, Event, HeaderMap, HeaderName,
    HeaderValue, Request, RequestErrorKind, ServerError, jetstream,
};
use tokio::sync::broadcast;
use tokio::time::timeout;

use crate::env::{Credentials, EnvError, NatsEnv};
use crate::kit::{Bus, Entry, KitError, Kv, Published, Stored, Stream};
use crate::log::Level;

/// How long one key-value or stream call may take, all its round trips
/// together. A [`Bus`] call brings its own timeout.
pub const STORE_WITHIN: Duration = Duration::from_millis(2500);

/// The name the server shows for this connection.
const CLIENT_NAME: &str = "portal";

/// The header a NATS stream deduplicates on.
const MSG_ID_HEADER: &str = "Nats-Msg-Id";

/// Reported violations a slow call may lag behind before it misses one.
const VIOLATIONS: usize = 64;

/// Where the connection's events go: a level and a fixed name.
pub type EventSink = Arc<dyn Fn(Level, &'static str) + Send + Sync>;

/// The round trips of one call. Boxed: the client's futures are tens of
/// kilobytes, and a handler holds several calls one after the other.
type RoundTrips<'a, T> = Pin<Box<dyn Future<Output = Result<T, KitError>> + Send + 'a>>;

/// One NATS connection and what the calls on it share.
#[derive(Clone)]
pub struct Nats {
    client: Client,
    jetstream: jetstream::Context,
    /// The subjects the server refused a publish on, as it reports them.
    violations: broadcast::Sender<Arc<str>>,
    /// The buckets opened so far: opening one asks the server about it.
    buckets: Arc<Mutex<BTreeMap<String, kv::Store>>>,
}

impl fmt::Debug for Nats {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Nats").finish_non_exhaustive()
    }
}

impl Nats {
    /// Checks what the environment points to and starts connecting. Returns
    /// before the connection stands. An error is one that trying again does
    /// not cure.
    pub async fn connect(env: &NatsEnv, events: EventSink) -> Result<Self, EnvError> {
        let (violations, _) = broadcast::channel(VIOLATIONS);
        let reported = violations.clone();
        let mut options = credentials(env.credentials.as_ref())
            .await?
            .name(CLIENT_NAME)
            .retry_on_initial_connect()
            .reconnect_delay_callback(pause_before)
            .event_callback(move |event| {
                on_event(&event, &reported, &events);
                std::future::ready(())
            });
        if let Some(ca) = &env.ca {
            // Read here once, or a wrong path would only show as a
            // connection that never comes up.
            let readable = std::fs::read(ca).is_ok_and(|pem| {
                pem.windows(CERTIFICATE.len())
                    .any(|window| window == CERTIFICATE)
            });
            if !readable {
                return Err(EnvError {
                    name: "NATS_CA",
                    why: "is not a readable file with a PEM certificate",
                });
            }
            options = options.require_tls(true).add_root_certificates(ca.clone());
        }
        let client = options
            .connect(env.servers.as_slice())
            .await
            .map_err(|_refused| EnvError {
                name: "NATS_URL",
                why: "is not something to connect to with these settings",
            })?;
        // `STORE_WITHIN` bounds a whole call; the client's own timeouts are
        // only there so that nothing it holds waits for ever.
        let jetstream = ContextBuilder::new()
            .timeout(STORE_WITHIN * 2)
            .ack_timeout(STORE_WITHIN * 2)
            .build(client.clone());
        Ok(Self {
            client,
            jetstream,
            violations,
            buckets: Arc::default(),
        })
    }

    /// Whether the connection stands now.
    pub fn is_connected(&self) -> bool {
        self.client.connection_state() == State::Connected
    }

    /// The bucket `name`, which must exist.
    pub fn bucket(&self, name: &str) -> NatsKv {
        NatsKv {
            nats: self.clone(),
            bucket: name.to_owned(),
        }
    }

    /// The stream `name`, which must exist and allow direct gets.
    pub fn stream(&self, name: &str) -> NatsStream {
        NatsStream {
            nats: self.clone(),
            stream: name.to_owned(),
        }
    }

    /// Runs `call` for at most `within`, and ends it early when the server
    /// reports that what it does is not permitted.
    async fn guarded<T>(
        &self,
        concern: Concern<'_>,
        within: Duration,
        call: RoundTrips<'_, T>,
    ) -> Result<T, KitError> {
        if !self.is_connected() {
            return Err(not_connected());
        }
        // Before the call sends anything, so no report is missed.
        let violations = self.violations.subscribe();
        let result = tokio::select! {
            biased;
            result = timeout(within, call) => result.unwrap_or(Err(KitError::Timeout)),
            subject = violation_of(concern, violations) => {
                Err(KitError::Denied(format!("no permission to publish on {subject}")))
            }
        };
        match result {
            // The reply is missing because the connection went.
            Err(KitError::Timeout) if !self.is_connected() => Err(not_connected()),
            result => result,
        }
    }

    /// The open bucket `name`.
    async fn store(&self, name: &str) -> Result<kv::Store, KitError> {
        let known = self
            .buckets
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .cloned();
        if let Some(store) = known {
            return Ok(store);
        }
        let store =
            self.jetstream
                .get_key_value(name)
                .await
                .map_err(|error| match error.kind() {
                    KeyValueErrorKind::InvalidStoreName => {
                        KitError::Denied(format!("{name:?} is not a bucket name"))
                    }
                    KeyValueErrorKind::GetBucket | KeyValueErrorKind::JetStream => {
                        unavailable(&error)
                    }
                })?;
        self.buckets
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.to_owned(), store.clone());
        Ok(store)
    }
}

const CERTIFICATE: &[u8] = b"-----BEGIN CERTIFICATE-----";

fn not_connected() -> KitError {
    KitError::Unavailable("not connected to NATS".to_owned())
}

fn unavailable(error: &impl fmt::Display) -> KitError {
    KitError::Unavailable(error.to_string())
}

async fn credentials(credentials: Option<&Credentials>) -> Result<ConnectOptions, EnvError> {
    match credentials {
        None => Ok(ConnectOptions::new()),
        Some(Credentials::File(path)) => {
            ConnectOptions::with_credentials_file(path)
                .await
                .map_err(|_unreadable| EnvError {
                    name: "NATS_CREDS",
                    why: "is not a readable creds file",
                })
        }
        Some(Credentials::Inline { jwt, seed }) => {
            ConnectOptions::with_credentials(&creds_file(jwt, seed)).map_err(|_malformed| {
                EnvError {
                    name: "NATS_NKEY_SEED",
                    why: "is not the seed of a user key",
                }
            })
        }
    }
}

/// The two values in the format of a creds file.
fn creds_file(jwt: &str, seed: &str) -> String {
    format!(
        "-----BEGIN NATS USER JWT-----\n{}\n------END NATS USER JWT------\n\n\
         -----BEGIN USER NKEY SEED-----\n{}\n------END USER NKEY SEED------\n",
        jwt.trim(),
        seed.trim()
    )
}

/// Passes a refused publish on to the calls and every other event to the
/// log, by a fixed name: the server's text can hold subjects and addresses.
fn on_event(event: &Event, violations: &broadcast::Sender<Arc<str>>, events: &EventSink) {
    match event {
        Event::Connected => events(Level::Info, "nats.connected"),
        Event::Disconnected => events(Level::Error, "nats.disconnected"),
        Event::LameDuckMode => events(Level::Info, "nats.server-stops"),
        Event::ServerError(ServerError::AuthorizationViolation) => {
            events(Level::Error, "nats.credentials-refused");
        }
        Event::ServerError(ServerError::Other(text)) => match refused_publish(text) {
            // Fails when no call is waiting: then nobody needs to know.
            Some(subject) => drop(violations.send(subject.into())),
            None => events(Level::Error, "nats.server-error"),
        },
        Event::ClientError(ClientError::Other(text)) => events(Level::Error, failed_attempt(text)),
        Event::ClientError(_) => events(Level::Error, "nats.client-error"),
        Event::ServerError(ServerError::SlowConsumer(_)) | Event::SlowConsumer(_) => {
            events(Level::Error, "nats.slow-consumer");
        }
        Event::Draining | Event::Closed => events(Level::Info, "nats.closed"),
    }
}

/// Why an attempt to connect failed, as far as the client tells. The text
/// starts with the kind of the error. A certificate from another CA than
/// `NATS_CA` is not told from a server that is not there.
fn failed_attempt(text: &str) -> &'static str {
    let is = |kind: ConnectErrorKind| text.starts_with(&kind.to_string());
    if is(ConnectErrorKind::Tls) {
        "nats.tls-failed"
    } else if is(ConnectErrorKind::AuthorizationViolation) || is(ConnectErrorKind::Authentication) {
        "nats.credentials-refused"
    } else {
        "nats.not-reached"
    }
}

/// The pause before the next attempt to connect: from 100 ms, doubled up to
/// 4 s. Each attempt is a log line, and NATS restarts take seconds.
fn pause_before(attempt: usize) -> Duration {
    let doublings = u32::try_from(attempt.saturating_sub(1))
        .unwrap_or(u32::MAX)
        .min(6);
    (Duration::from_millis(100) * 2_u32.pow(doublings)).min(Duration::from_secs(4))
}

/// The subject in `Permissions Violation for Publish to "<subject>"`.
fn refused_publish(text: &str) -> Option<&str> {
    let (what, rest) = text.split_once('"')?;
    let (subject, _) = rest.split_once('"')?;
    what.to_ascii_lowercase()
        .contains("permissions violation for publish")
        .then_some(subject)
}

/// Which refused subjects are about a call. A call on a bucket or a stream
/// sends on several.
#[derive(Debug, Clone, Copy)]
enum Concern<'a> {
    /// Exactly this subject.
    Subject(&'a str),
    /// Anything of this bucket.
    Bucket(&'a str),
    /// The API requests that name this stream.
    Stream(&'a str),
}

impl Concern<'_> {
    fn covers(self, refused: &str) -> bool {
        let api_names = |stream: &str| {
            refused.starts_with("$JS.API.") && refused.split('.').any(|token| token == stream)
        };
        match self {
            Self::Subject(subject) => refused == subject,
            Self::Bucket(bucket) => {
                refused
                    .strip_prefix("$KV.")
                    .and_then(|rest| rest.strip_prefix(bucket))
                    .is_some_and(|rest| rest.starts_with('.'))
                    || api_names(&format!("KV_{bucket}"))
            }
            Self::Stream(stream) => api_names(stream),
        }
    }
}

/// Resolves to the first refused subject that `concern` covers.
async fn violation_of(
    concern: Concern<'_>,
    mut violations: broadcast::Receiver<Arc<str>>,
) -> Arc<str> {
    loop {
        match violations.recv().await {
            Ok(subject) if concern.covers(&subject) => return subject,
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => std::future::pending().await,
        }
    }
}

/// The headers as NATS takes them, or `Denied` for one that cannot go on
/// the wire. The rule is the kit's, checked here: the client lets an empty
/// name pass.
fn header_map(headers: &[(&str, &str)]) -> Result<HeaderMap, KitError> {
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let refused = || KitError::Denied(format!("invalid header {name:?}"));
        let printable = |b: u8| (0x21..=0x7e).contains(&b) && b != b':';
        if name.is_empty() || !name.bytes().all(printable) {
            return Err(refused());
        }
        let key = HeaderName::from_str(name).map_err(|_invalid| refused())?;
        let value = HeaderValue::from_str(value).map_err(|_invalid| refused())?;
        map.append(key, value);
    }
    Ok(map)
}

/// A subject a message can go to: no wildcard, no empty token, no blank.
fn check_subject(subject: &str) -> Result<(), KitError> {
    let valid = subject.split('.').all(|token| {
        !matches!(token, "" | "*" | ">")
            && !token
                .bytes()
                .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    });
    if valid {
        Ok(())
    } else {
        Err(KitError::Denied(format!("{subject:?} is not a subject")))
    }
}

impl Bus for Nats {
    async fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        check_subject(subject)?;
        let mut request = Request::new().payload(body.into()).timeout(Some(timeout));
        if !headers.is_empty() {
            request = request.headers(header_map(headers)?);
        }
        self.guarded(
            Concern::Subject(subject),
            timeout,
            Box::pin(async {
                let reply = self
                    .client
                    .send_request(subject.to_owned(), request)
                    .await
                    .map_err(|error| match error.kind() {
                        RequestErrorKind::TimedOut => KitError::Timeout,
                        RequestErrorKind::NoResponders => KitError::NoResponders,
                        RequestErrorKind::InvalidSubject => KitError::Denied(error.to_string()),
                        RequestErrorKind::MaxPayloadExceeded | RequestErrorKind::Other => {
                            unavailable(&error)
                        }
                    })?;
                Ok(reply.payload.into())
            }),
        )
        .await
    }
}

/// A key-value bucket.
#[derive(Debug, Clone)]
pub struct NatsKv {
    nats: Nats,
    bucket: String,
}

/// Where a conditional write found the key.
struct Current {
    revision: u64,
    /// Never written, or deleted since.
    absent: bool,
}

impl NatsKv {
    async fn guarded<T>(&self, call: RoundTrips<'_, T>) -> Result<T, KitError> {
        let concern = Concern::Bucket(&self.bucket);
        self.nats.guarded(concern, STORE_WITHIN, call).await
    }

    /// Writes if the key is still at `expected`; `Err(Ok(…))` says where it
    /// is instead.
    async fn write_at(
        store: &kv::Store,
        key: &str,
        value: Vec<u8>,
        expected: u64,
    ) -> Result<Result<u64, Current>, KitError> {
        match store.update(key, value.into(), expected).await {
            Ok(revision) => Ok(Ok(revision)),
            Err(error) if lost_race(&error) => {
                let entry = store.entry(key).await.map_err(|e| entry_error(&e))?;
                Ok(Err(Current {
                    revision: entry.as_ref().map_or(0, |entry| entry.revision),
                    absent: entry.is_none_or(|entry| entry.operation != Operation::Put),
                }))
            }
            Err(error) => Err(update_error(&error)),
        }
    }
}

fn entry_error(error: &kv::EntryError) -> KitError {
    match error.kind() {
        EntryErrorKind::TimedOut => KitError::Timeout,
        EntryErrorKind::InvalidKey | EntryErrorKind::Other => unavailable(error),
    }
}

/// Whether another write came first. A replicated bucket also refuses a
/// write while another one on the key is still being agreed on, with a code
/// of its own that the client does not tell from other failures.
fn lost_race(error: &kv::UpdateError) -> bool {
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        if let Some(refused) = cause.downcast_ref::<jetstream::Error>() {
            return matches!(
                refused.error_code(),
                ErrorCode::STREAM_WRONG_LAST_SEQUENCE
                    | ErrorCode::STREAM_WRONG_LAST_SEQUENCE_CONSTANT
            );
        }
        source = cause.source();
    }
    error.kind() == UpdateErrorKind::WrongLastRevision
}

fn update_error(error: &kv::UpdateError) -> KitError {
    match error.kind() {
        UpdateErrorKind::TimedOut => KitError::Timeout,
        UpdateErrorKind::InvalidKey
        | UpdateErrorKind::WrongLastRevision
        | UpdateErrorKind::Other => unavailable(error),
    }
}

impl Kv for NatsKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        Ok(self.get_revision(key).await?.map(|entry| entry.value))
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        self.guarded(Box::pin(async {
            let store = self.nats.store(&self.bucket).await?;
            let entry = store.entry(key).await.map_err(|e| entry_error(&e))?;
            Ok(entry
                .filter(|entry| entry.operation == Operation::Put)
                .map(|entry| Entry {
                    value: entry.value.into(),
                    revision: entry.revision,
                }))
        }))
        .await
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        self.guarded(Box::pin(async {
            let store = self.nats.store(&self.bucket).await?;
            let written = store.put(key, value.into()).await;
            written.map(drop).map_err(|e| unavailable(&e))
        }))
        .await
    }

    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        self.guarded(Box::pin(async {
            let store = self.nats.store(&self.bucket).await?;
            let found = match Self::write_at(&store, key, value.clone(), 0).await? {
                Ok(revision) => return Ok(revision),
                Err(found) => found,
            };
            if !found.absent {
                return Err(KitError::RevisionMismatch(found.revision));
            }
            // Deleted: its place is the delete's revision.
            let written = Self::write_at(&store, key, value, found.revision).await?;
            written.map_err(|found| KitError::RevisionMismatch(found.revision))
        }))
        .await
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        self.guarded(Box::pin(async {
            let store = self.nats.store(&self.bucket).await?;
            let written = Self::write_at(&store, key, value, expected_revision).await?;
            written.map_err(|found| KitError::RevisionMismatch(found.revision))
        }))
        .await
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        self.guarded(Box::pin(async {
            let store = self.nats.store(&self.bucket).await?;
            store.delete(key).await.map_err(|e| update_error(&e))
        }))
        .await
    }
}

/// A `JetStream` stream. `get` is a direct get, so the stream needs
/// `allow_direct`.
#[derive(Debug, Clone)]
pub struct NatsStream {
    nats: Nats,
    stream: String,
}

impl Stream for NatsStream {
    async fn publish(
        &self,
        subject: &str,
        msg_id: &str,
        body: Vec<u8>,
    ) -> Result<Published, KitError> {
        check_subject(subject)?;
        let headers = header_map(&[(MSG_ID_HEADER, msg_id)])?;
        let publish = Box::pin(async {
            let sent = self
                .nats
                .jetstream
                .publish_with_headers(subject.to_owned(), headers, body.into())
                .await
                .map_err(|e| publish_error(&e))?;
            sent.await.map_err(|e| publish_error(&e))
        });
        let concern = Concern::Subject(subject);
        let ack = self.nats.guarded(concern, STORE_WITHIN, publish).await?;
        if ack.stream != self.stream {
            return Err(KitError::Denied(format!(
                "{subject} is stored by {}, not {}",
                ack.stream, self.stream
            )));
        }
        Ok(Published {
            seq: ack.sequence,
            duplicate: ack.duplicate,
        })
    }

    async fn get(&self, seq: u64) -> Result<Option<Stored>, KitError> {
        let get = Box::pin(async {
            let stream = self
                .nats
                .jetstream
                .get_stream_no_info(&self.stream)
                .await
                .map_err(|e| KitError::Denied(e.to_string()))?;
            match stream.direct_get(seq).await {
                Ok(message) => Ok(Some(Stored {
                    subject: message.subject.to_string(),
                    seq: message.sequence,
                    body: message.payload.into(),
                })),
                Err(error) => match error.kind() {
                    DirectGetErrorKind::NotFound => Ok(None),
                    DirectGetErrorKind::TimedOut => Err(KitError::Timeout),
                    DirectGetErrorKind::InvalidSubject
                    | DirectGetErrorKind::Request
                    | DirectGetErrorKind::ErrorResponse(..)
                    | DirectGetErrorKind::Other => Err(unavailable(&error)),
                },
            }
        });
        let concern = Concern::Stream(&self.stream);
        self.nats.guarded(concern, STORE_WITHIN, get).await
    }
}

fn publish_error(error: &jetstream::context::PublishError) -> KitError {
    match error.kind() {
        PublishErrorKind::TimedOut => KitError::Timeout,
        PublishErrorKind::StreamNotFound
        | PublishErrorKind::WrongLastMessageId
        | PublishErrorKind::WrongLastSequence
        | PublishErrorKind::BrokenPipe
        | PublishErrorKind::MaxAckPending
        | PublishErrorKind::MaxPayloadExceeded
        | PublishErrorKind::Other => unavailable(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_publish_is_told_from_other_server_errors() {
        for (text, subject) in [
            (
                "Permissions Violation for Publish to \"$KV.chat-state.a.b\"",
                Some("$KV.chat-state.a.b"),
            ),
            (
                "permissions violation for publish to \"lf.cap.x\" using queue",
                Some("lf.cap.x"),
            ),
            (
                "Permissions Violation for Subscription to \"_INBOX.x\"",
                None,
            ),
            ("Maximum Payload Violation", None),
            ("\"", None),
        ] {
            assert_eq!(refused_publish(text), subject, "{text}");
        }
    }

    #[test]
    fn attempts_to_connect_slow_down_to_one_in_four_seconds() {
        let pauses = [0, 1, 2, 3, 6, 7, 1000, usize::MAX].map(|n| pause_before(n).as_millis());
        assert_eq!(pauses, [100, 100, 200, 400, 3200, 4000, 4000, 4000]);
    }

    #[test]
    fn a_violation_reaches_the_calls_it_is_about_and_no_other() {
        let bucket = Concern::Bucket("chat");
        for refused in [
            "$KV.chat.a",
            "$JS.API.STREAM.INFO.KV_chat",
            "$JS.API.DIRECT.GET.KV_chat.$KV.chat.a",
        ] {
            assert!(bucket.covers(refused), "{refused}");
        }
        for refused in [
            "$KV.chat-state.a",
            "$JS.API.STREAM.INFO.KV_chat-state",
            "$JS.API.STREAM.INFO.chat",
            "chat.a",
        ] {
            assert!(!bucket.covers(refused), "{refused}");
        }
        let stream = Concern::Stream("chat");
        assert!(stream.covers("$JS.API.DIRECT.GET.chat"));
        assert!(!stream.covers("$JS.API.DIRECT.GET.KV_chat"));
        assert!(!stream.covers("chat.a"));
        assert!(Concern::Subject("chat.a").covers("chat.a"));
        assert!(!Concern::Subject("chat.a").covers("chat.a.b"));
    }

    #[test]
    fn what_cannot_go_on_the_wire_is_denied() {
        for subject in ["", "a..b", ".a", "a.", "a.*", "a.>", "a b", "a\r\nPUB x"] {
            assert!(
                matches!(check_subject(subject), Err(KitError::Denied(_))),
                "{subject:?}"
            );
        }
        assert_eq!(check_subject("lf.cap.identity.v1.session.get"), Ok(()));
        for header in [
            ("", "v"),
            ("a:b", "v"),
            ("a b", "v"),
            ("ä", "v"),
            ("a", "v\r\nb: c"),
            ("a", "v\n"),
        ] {
            assert!(
                matches!(header_map(&[header]), Err(KitError::Denied(_))),
                "{header:?}"
            );
        }
    }
}
