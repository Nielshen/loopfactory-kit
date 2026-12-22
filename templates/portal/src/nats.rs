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
//! | the user may not publish on the subject; a subject, key or header that cannot go on the wire; another stream stored the message | `Denied` |
//! | no reply in time, connection up | `Timeout` |
//! | nobody subscribes to the subject of a request | `NoResponders` |
//! | the key is at another revision | `RevisionMismatch` with that revision |
//! | no connection, no such bucket or stream, anything else | `Unavailable` |
//!
//! A server reports a missing permission beside the call, on the connection,
//! and never answers the call itself. So each round trip also listens for a
//! violation of the subject it publishes on (`Nats::permitted`): without
//! that, every wrong grant would look like a timeout. The report names the
//! subject and not the message, which is enough: whoever publishes on the
//! same subject on this connection is refused as well.
//!
//! **Credentials** are read again for every connection, so a rotated creds
//! file counts from the next one on; the server ends the connection when
//! the old user expires. So is the CA file.
//!
//! **Replies** come to [`INBOX_PREFIX`], the app's own.

use std::collections::BTreeMap;
use std::fmt;
use std::pin::Pin;
use std::str::FromStr as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_nats::connection::State;
use async_nats::jetstream::ErrorCode;
use async_nats::jetstream::context::{ContextBuilder, KeyValueErrorKind, PublishErrorKind};
use async_nats::jetstream::kv::{self, EntryErrorKind, Operation, PutErrorKind, UpdateErrorKind};
use async_nats::jetstream::stream::DirectGetErrorKind;
use async_nats::{
    Auth, AuthError, Client, ClientError, ConnectErrorKind, ConnectOptions, Event, HeaderMap,
    HeaderName, HeaderValue, Request, RequestErrorKind, ServerError, jetstream,
};
use nkeys::KeyPair;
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

/// Where replies come to: `<prefix>.<random>.<n>`. The app's own and not the
/// clients' default `_INBOX`, so that no other user of the account whose
/// grant is `_INBOX.>` can listen to them. The app's NATS user needs the
/// permission to subscribe to it: `_INBOX_portal.>` here, and in a copy of
/// the template the copy's crate name.
pub const INBOX_PREFIX: &str = concat!("_INBOX_", env!("CARGO_PKG_NAME"));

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
        let mut options = sign_in(env.credentials.clone())?
            .name(CLIENT_NAME)
            .custom_inbox_prefix(INBOX_PREFIX)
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

    /// Runs `call`, all its round trips, for at most `within`.
    async fn guarded<T>(&self, within: Duration, call: RoundTrips<'_, T>) -> Result<T, KitError> {
        if !self.is_connected() {
            return Err(not_connected());
        }
        let result = timeout(within, call).await;
        match result.unwrap_or(Err(KitError::Timeout)) {
            // The reply is missing because the connection went.
            Err(KitError::Timeout) if !self.is_connected() => Err(not_connected()),
            result => result,
        }
    }

    /// Runs one round trip, and ends it early when the server reports that
    /// the user may not publish on one of `subjects`, on which it sends.
    async fn permitted<T>(
        &self,
        subjects: &[String],
        trip: impl Future<Output = Result<T, KitError>> + Send,
    ) -> Result<T, KitError> {
        // Before the trip sends anything, so no report is missed.
        let violations = self.violations.subscribe();
        tokio::select! {
            biased;
            result = trip => result,
            subject = violation_of(subjects, violations) => {
                Err(KitError::Denied(format!("no permission to publish on {subject}")))
            }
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
        let open = async {
            let opened = self.jetstream.get_key_value(name).await;
            opened.map_err(|error| match error.kind() {
                KeyValueErrorKind::InvalidStoreName => {
                    KitError::Denied(format!("{name:?} is not a bucket name"))
                }
                KeyValueErrorKind::GetBucket | KeyValueErrorKind::JetStream => unavailable(&error),
            })
        };
        let subjects = [format!("$JS.API.STREAM.INFO.KV_{name}")];
        let store = self.permitted(&subjects, open).await?;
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

/// The options to sign in with `credentials`, checked once now. They are
/// read again and sign the server's nonce for each connection.
fn sign_in(credentials: Option<Credentials>) -> Result<ConnectOptions, EnvError> {
    let Some(credentials) = credentials else {
        return Ok(ConnectOptions::new());
    };
    signed(&credentials, &[])?;
    Ok(ConnectOptions::with_auth_callback(move |nonce| {
        std::future::ready(signed(&credentials, &nonce).map_err(AuthError::new))
    }))
}

/// The user's JWT and the signature of `nonce` with its key. An error names
/// the variable, never what a file or a value holds.
fn signed(credentials: &Credentials, nonce: &[u8]) -> Result<Auth, EnvError> {
    let malformed = |name, why| move || EnvError { name, why };
    let (jwt, seed, refused) = match credentials {
        Credentials::File(path) => {
            let refused = malformed("NATS_CREDS", "is not a readable creds file");
            let file = std::fs::read_to_string(path).map_err(|_unreadable| refused())?;
            let jwt = section(&file, "NATS USER JWT").ok_or_else(refused)?;
            let seed = section(&file, "USER NKEY SEED").ok_or_else(refused)?;
            (jwt, seed, refused)
        }
        Credentials::Inline { jwt, seed } => (
            jwt.trim().to_owned(),
            seed.trim().to_owned(),
            malformed("NATS_NKEY_SEED", "is not the seed of a user key"),
        ),
    };
    let signature = KeyPair::from_seed(&seed).and_then(|key| key.sign(nonce));
    let mut auth = Auth::new();
    auth.jwt = Some(jwt);
    auth.signature = Some(signature.map_err(|_not_a_key| refused())?);
    Ok(auth)
}

/// The value between the `BEGIN` and `END` lines of `name` in a creds file.
fn section(creds: &str, name: &str) -> Option<String> {
    let mut lines = creds.lines().map(str::trim);
    lines.find(|line| {
        line.trim_matches('-')
            .strip_prefix("BEGIN ")
            .is_some_and(|begun| begun == name)
    })?;
    let value: String = lines.take_while(|line| !line.starts_with("---")).collect();
    (!value.is_empty()).then_some(value)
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
            // Then no reply ever arrives: every call would be a timeout.
            None if text.contains(INBOX_PREFIX) => events(Level::Error, "nats.inbox-refused"),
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

/// Resolves to the first refused subject that is one of `subjects`.
async fn violation_of(
    subjects: &[String],
    mut violations: broadcast::Receiver<Arc<str>>,
) -> Arc<str> {
    loop {
        match violations.recv().await {
            Ok(refused) if subjects.iter().any(|subject| **subject == *refused) => return refused,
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

/// A key as the client and the server take it: tokens as in a subject, of
/// letters, digits and `-/_=`.
fn check_key(key: &str) -> Result<(), KitError> {
    let valid = key.split('.').all(|token| {
        !token.is_empty()
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-/_=".contains(&b))
    });
    if valid {
        Ok(())
    } else {
        Err(KitError::Denied(format!("{key:?} is not a key")))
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
        let trip = async {
            let replied = self.client.send_request(subject.to_owned(), request).await;
            let reply = replied.map_err(|error| match error.kind() {
                RequestErrorKind::TimedOut => KitError::Timeout,
                RequestErrorKind::NoResponders => KitError::NoResponders,
                RequestErrorKind::InvalidSubject => KitError::Denied(error.to_string()),
                RequestErrorKind::MaxPayloadExceeded | RequestErrorKind::Other => {
                    unavailable(&error)
                }
            })?;
            Ok(reply.payload.into())
        };
        let subjects = [subject.to_owned()];
        self.guarded(timeout, Box::pin(self.permitted(&subjects, trip)))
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
    /// Runs `call` on a key that can be one.
    async fn guarded<T>(&self, key: &str, call: RoundTrips<'_, T>) -> Result<T, KitError> {
        check_key(key)?;
        self.nats.guarded(STORE_WITHIN, call).await
    }

    async fn store(&self) -> Result<kv::Store, KitError> {
        self.nats.store(&self.bucket).await
    }

    /// What `key` holds, a deletion too.
    async fn entry(&self, store: &kv::Store, key: &str) -> Result<Option<kv::Entry>, KitError> {
        let bucket = &self.bucket;
        let subjects = [
            format!("$JS.API.DIRECT.GET.KV_{bucket}.$KV.{bucket}.{key}"),
            // In place of the first for a bucket without direct gets.
            format!("$JS.API.STREAM.MSG.GET.KV_{bucket}"),
        ];
        let trip = async { store.entry(key).await.map_err(|e| entry_error(&e)) };
        self.nats.permitted(&subjects, trip).await
    }

    /// Runs a round trip that writes `key`.
    async fn write<T>(
        &self,
        key: &str,
        trip: impl Future<Output = Result<T, KitError>> + Send,
    ) -> Result<T, KitError> {
        let subjects = [format!("$KV.{}.{key}", self.bucket)];
        self.nats.permitted(&subjects, trip).await
    }

    /// Writes if the key is still at `expected`; `Err(…)` inside says where
    /// it is instead.
    async fn write_at(
        &self,
        store: &kv::Store,
        key: &str,
        value: Vec<u8>,
        expected: u64,
    ) -> Result<Result<u64, Current>, KitError> {
        let update = async {
            match store.update(key, value.into(), expected).await {
                Ok(revision) => Ok(Some(revision)),
                Err(error) if lost_race(&error) => Ok(None),
                Err(error) => Err(update_error(&error)),
            }
        };
        if let Some(revision) = self.write(key, update).await? {
            return Ok(Ok(revision));
        }
        let entry = self.entry(store, key).await?;
        Ok(Err(Current {
            revision: entry.as_ref().map_or(0, |entry| entry.revision),
            absent: entry.is_none_or(|entry| entry.operation != Operation::Put),
        }))
    }
}

fn entry_error(error: &kv::EntryError) -> KitError {
    match error.kind() {
        EntryErrorKind::TimedOut => KitError::Timeout,
        EntryErrorKind::InvalidKey => KitError::Denied(error.to_string()),
        EntryErrorKind::Other => unavailable(error),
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
        UpdateErrorKind::InvalidKey => KitError::Denied(error.to_string()),
        UpdateErrorKind::WrongLastRevision | UpdateErrorKind::Other => unavailable(error),
    }
}

fn put_error(error: &kv::PutError) -> KitError {
    match error.kind() {
        PutErrorKind::InvalidKey => KitError::Denied(error.to_string()),
        PutErrorKind::Publish | PutErrorKind::Ack => unavailable(error),
    }
}

impl Kv for NatsKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        Ok(self.get_revision(key).await?.map(|entry| entry.value))
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        let call = Box::pin(async {
            let store = self.store().await?;
            let entry = self.entry(&store, key).await?;
            Ok(entry
                .filter(|entry| entry.operation == Operation::Put)
                .map(|entry| Entry {
                    value: entry.value.into(),
                    revision: entry.revision,
                }))
        });
        self.guarded(key, call).await
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        let call = Box::pin(async {
            let store = self.store().await?;
            let put = async {
                store
                    .put(key, value.into())
                    .await
                    .map_err(|e| put_error(&e))
            };
            self.write(key, put).await.map(drop)
        });
        self.guarded(key, call).await
    }

    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        let call = Box::pin(async {
            let store = self.store().await?;
            let found = match self.write_at(&store, key, value.clone(), 0).await? {
                Ok(revision) => return Ok(revision),
                Err(found) => found,
            };
            if !found.absent {
                return Err(KitError::RevisionMismatch(found.revision));
            }
            // Deleted: its place is the delete's revision.
            let written = self.write_at(&store, key, value, found.revision).await?;
            written.map_err(|found| KitError::RevisionMismatch(found.revision))
        });
        self.guarded(key, call).await
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        let call = Box::pin(async {
            let store = self.store().await?;
            let written = self.write_at(&store, key, value, expected_revision).await?;
            written.map_err(|found| KitError::RevisionMismatch(found.revision))
        });
        self.guarded(key, call).await
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        let call = Box::pin(async {
            let store = self.store().await?;
            let delete = async { store.delete(key).await.map_err(|e| update_error(&e)) };
            self.write(key, delete).await
        });
        self.guarded(key, call).await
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
        let publish = async {
            let sent = self
                .nats
                .jetstream
                .publish_with_headers(subject.to_owned(), headers, body.into())
                .await
                .map_err(|e| publish_error(&e))?;
            sent.await.map_err(|e| publish_error(&e))
        };
        let subjects = [subject.to_owned()];
        let publish = Box::pin(self.nats.permitted(&subjects, publish));
        let ack = self.nats.guarded(STORE_WITHIN, publish).await?;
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
        let get = async {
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
        };
        let subjects = [format!("$JS.API.DIRECT.GET.{}", self.stream)];
        let get = Box::pin(self.nats.permitted(&subjects, get));
        self.nats.guarded(STORE_WITHIN, get).await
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
    fn a_creds_file_is_read_by_its_sections() {
        let file = "-----BEGIN NATS USER JWT-----\r\na.b.c\r\n------END NATS USER JWT------\r\n\r\n\
                    *** IMPORTANT ***\r\n-----BEGIN USER NKEY SEED-----\nSU123\n------END USER NKEY SEED------\n";
        assert_eq!(section(file, "NATS USER JWT").as_deref(), Some("a.b.c"));
        assert_eq!(section(file, "USER NKEY SEED").as_deref(), Some("SU123"));
        assert_eq!(section(file, "USER"), None);
        assert_eq!(
            section("-----BEGIN USER-----\n-----END USER-----", "USER"),
            None
        );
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
        for key in ["", ".a", "a.", "a..b", "a b", "a.*", ">", "ä", "a\r\n"] {
            assert!(
                matches!(check_key(key), Err(KitError::Denied(_))),
                "{key:?}"
            );
        }
        assert_eq!(check_key("read.org-1.a_b=.c/d"), Ok(()));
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
