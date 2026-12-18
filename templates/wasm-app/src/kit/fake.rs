//! In-memory hosts for tests: no runtime, no NATS, no cluster.
//!
//! The fakes record their calls and fail on demand: a bus subject answers
//! with any `KitError`, [`FakeHost::fail_next_kv`] makes the next
//! key-value call fail, and [`FakeHost::fail_next_stream`] the next stream
//! call. Their state sits behind `Mutex` (shared through
//! `Arc` where handles share it), so they are `Send + Sync` as the traits
//! ask. A lock poisoned by a panicking test is recovered, never unwrapped.

use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::pin::pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use super::{Bus, Config, Entry, Host, KitError, Kv, Published, Stored, Stream};

type Reply = Box<dyn Fn(&[u8]) -> Result<Vec<u8>, KitError> + Send + Sync>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Fixed configuration.
#[derive(Debug, Default, Clone)]
pub struct FakeConfig(pub BTreeMap<String, String>);

impl Config for FakeConfig {
    fn get(&self, key: &str) -> Result<Option<String>, KitError> {
        Ok(self.0.get(key).cloned())
    }
}

/// One request the app sent over a [`FakeBus`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BusCall {
    /// The subject the request went to.
    pub subject: String,
    /// `(name, value)`, in the order sent.
    pub headers: Vec<(String, String)>,
    /// The request's body.
    pub body: Vec<u8>,
    /// How long the app said it would wait.
    pub timeout: Duration,
}

/// A bus that answers each subject with a function, and records the calls.
/// A subject without a function has no responders.
#[derive(Default)]
pub struct FakeBus {
    handlers: BTreeMap<String, Reply>,
    calls: Mutex<Vec<BusCall>>,
}

impl std::fmt::Debug for FakeBus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeBus")
            .field("subjects", &self.handlers.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl FakeBus {
    /// Answers `subject` with `reply`, which may also return an error.
    #[must_use]
    pub fn on(
        mut self,
        subject: &str,
        reply: impl Fn(&[u8]) -> Result<Vec<u8>, KitError> + Send + Sync + 'static,
    ) -> Self {
        self.handlers.insert(subject.to_owned(), Box::new(reply));
        self
    }

    /// Fails every request on `subject` with `error`.
    #[must_use]
    pub fn fail(self, subject: &str, error: KitError) -> Self {
        self.on(subject, move |_| Err(error.clone()))
    }

    /// The requests so far, oldest first.
    pub fn calls(&self) -> Vec<BusCall> {
        lock(&self.calls).clone()
    }
}

/// The host's rule for a header (`wasmcloud:nats` `header-entry`): a
/// name of printable ASCII without `:`, a value without CR or LF.
fn header_refused(name: &str, value: &str) -> bool {
    name.is_empty()
        || !name
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && b != b':')
        || value.contains(['\r', '\n'])
}

#[expect(
    clippy::unused_async_trait_impl,
    reason = "the trait's signatures: a fake answers at once"
)]
impl Bus for FakeBus {
    /// Records every call, refused ones included. A header the host would
    /// refuse fails as `Denied`, as on wasmCloud.
    async fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        lock(&self.calls).push(BusCall {
            subject: subject.to_owned(),
            headers: headers
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect(),
            body: body.clone(),
            timeout,
        });
        if let Some((name, _)) = headers.iter().find(|(n, v)| header_refused(n, v)) {
            return Err(KitError::Denied(format!("invalid header {name:?}")));
        }
        match self.handlers.get(subject) {
            Some(reply) => reply(&body),
            None => Err(KitError::NoResponders),
        }
    }
}

/// What a key-value call asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KvOp {
    /// [`Kv::get`]
    Get,
    /// [`Kv::get_revision`]
    GetRevision,
    /// [`Kv::put`]
    Put,
    /// [`Kv::create`]
    Create,
    /// [`Kv::update`], with the revision the app expected.
    Update {
        /// The `expected_revision` the app passed.
        expected_revision: u64,
    },
    /// [`Kv::delete`]
    Delete,
}

/// One key-value call the app made, refused ones included.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KvCall {
    /// The bucket the handle was for, granted or not.
    pub bucket: String,
    /// The key.
    pub key: String,
    /// What the call asked for.
    pub op: KvOp,
}

/// The buckets of one [`FakeHost`], shared by every handle it gives out.
#[derive(Debug, Default)]
struct KvState {
    slots: BTreeMap<(String, String), Slot>,
    /// The last revision of each bucket: like NATS, one counter per bucket.
    revisions: BTreeMap<String, u64>,
    failures: VecDeque<KitError>,
    calls: Vec<KvCall>,
}

/// The last write to a key. A delete leaves a tombstone, as in NATS: the
/// key reads as absent, but its revision is the delete's.
#[derive(Debug)]
struct Slot {
    value: Option<Vec<u8>>,
    revision: u64,
}

impl KvState {
    /// The key's revision: 0 if it was never written, the delete's after
    /// a delete.
    fn revision(&self, at: &(String, String)) -> u64 {
        self.slots.get(at).map_or(0, |slot| slot.revision)
    }

    /// The key's value and revision, `None` if absent or deleted.
    fn live(&self, at: &(String, String)) -> Option<Entry> {
        let slot = self.slots.get(at)?;
        Some(Entry {
            value: slot.value.clone()?,
            revision: slot.revision,
        })
    }

    fn next_revision(&mut self, bucket: &str) -> u64 {
        let last = self.revisions.entry(bucket.to_owned()).or_default();
        *last += 1;
        *last
    }

    /// Writes a value, or with `None` a tombstone; returns its revision.
    fn write(&mut self, at: (String, String), value: Option<Vec<u8>>) -> u64 {
        let revision = self.next_revision(&at.0);
        self.slots.insert(at, Slot { value, revision });
        revision
    }
}

/// One bucket of a [`FakeHost`]. A bucket the host was not given with
/// [`FakeHost::bucket`] is refused, as the platform refuses one the app did
/// not name in `app.toml`.
#[derive(Debug, Clone)]
pub struct FakeKv {
    bucket: String,
    granted: bool,
    state: Arc<Mutex<KvState>>,
}

impl FakeKv {
    /// Records the call, then answers with an injected failure, a refusal,
    /// or what `apply` makes of the state. Atomic: the lock is held
    /// throughout, as the server orders the writes to one bucket.
    fn call<T>(
        &self,
        op: KvOp,
        key: &str,
        apply: impl FnOnce(&mut KvState, (String, String)) -> Result<T, KitError>,
    ) -> Result<T, KitError> {
        let mut state = lock(&self.state);
        state.calls.push(KvCall {
            bucket: self.bucket.clone(),
            key: key.to_owned(),
            op,
        });
        if let Some(error) = state.failures.pop_front() {
            return Err(error);
        }
        if !self.granted {
            return Err(KitError::Denied(format!("bucket {}", self.bucket)));
        }
        apply(&mut state, (self.bucket.clone(), key.to_owned()))
    }
}

#[expect(
    clippy::unused_async_trait_impl,
    reason = "the trait's signatures: a fake answers at once"
)]
impl Kv for FakeKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        self.call(KvOp::Get, key, |state, at| {
            Ok(state.live(&at).map(|entry| entry.value))
        })
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        self.call(KvOp::GetRevision, key, |state, at| Ok(state.live(&at)))
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        self.call(KvOp::Put, key, |state, at| {
            state.write(at, Some(value));
            Ok(())
        })
    }

    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        // As NATS does: a deleted key can be created again.
        self.call(KvOp::Create, key, |state, at| match state.live(&at) {
            None => Ok(state.write(at, Some(value))),
            Some(entry) => Err(KitError::RevisionMismatch(entry.revision)),
        })
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        let op = KvOp::Update { expected_revision };
        self.call(op, key, |state, at| match state.revision(&at) {
            current if current == expected_revision => Ok(state.write(at, Some(value))),
            current => Err(KitError::RevisionMismatch(current)),
        })
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        self.call(KvOp::Delete, key, |state, at| {
            state.write(at, None);
            Ok(())
        })
    }
}

/// What a stream call asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamOp {
    /// [`Stream::publish`]
    Publish {
        /// The subject published on.
        subject: String,
        /// The message id it carried.
        msg_id: String,
    },
    /// [`Stream::get`]
    Get {
        /// The sequence asked for.
        seq: u64,
    },
}

/// One stream call the app made, refused ones included.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamCall {
    /// The stream the handle was for, granted or not.
    pub stream: String,
    /// What the call asked for.
    pub op: StreamOp,
}

/// The streams of one [`FakeHost`], shared by every handle it gives out.
#[derive(Debug, Default)]
struct StreamState {
    /// The messages of each stream, oldest first.
    messages: BTreeMap<String, Vec<Stored>>,
    /// The last sequence of each stream: like NATS, one counter per stream.
    sequences: BTreeMap<String, u64>,
    /// The sequence each message id was stored at, per stream.
    ids: BTreeMap<(String, String), u64>,
    failures: VecDeque<KitError>,
    calls: Vec<StreamCall>,
}

/// One stream of a [`FakeHost`]. A stream the host was not given with
/// [`FakeHost::with_stream`] is refused, as the platform refuses one the
/// app did not name in `app.toml`. Its duplicate window never ends: a
/// message id is a duplicate for the stream's whole life.
#[derive(Debug, Clone)]
pub struct FakeStream {
    stream: String,
    granted: bool,
    state: Arc<Mutex<StreamState>>,
}

impl FakeStream {
    /// Records the call, then answers with an injected failure, a refusal,
    /// or what `apply` makes of the state, under one lock.
    fn call<T>(
        &self,
        op: StreamOp,
        apply: impl FnOnce(&mut StreamState) -> Result<T, KitError>,
    ) -> Result<T, KitError> {
        let mut state = lock(&self.state);
        state.calls.push(StreamCall {
            stream: self.stream.clone(),
            op,
        });
        if let Some(error) = state.failures.pop_front() {
            return Err(error);
        }
        if !self.granted {
            return Err(KitError::Denied(format!("stream {}", self.stream)));
        }
        apply(&mut state)
    }
}

#[expect(
    clippy::unused_async_trait_impl,
    reason = "the trait's signatures: a fake answers at once"
)]
impl Stream for FakeStream {
    async fn publish(
        &self,
        subject: &str,
        msg_id: &str,
        body: Vec<u8>,
    ) -> Result<Published, KitError> {
        let op = StreamOp::Publish {
            subject: subject.to_owned(),
            msg_id: msg_id.to_owned(),
        };
        self.call(op, |state| {
            let id = (self.stream.clone(), msg_id.to_owned());
            if let Some(&seq) = state.ids.get(&id) {
                return Ok(Published {
                    seq,
                    duplicate: true,
                });
            }
            let last = state.sequences.entry(self.stream.clone()).or_default();
            *last += 1;
            let seq = *last;
            state.ids.insert(id, seq);
            state
                .messages
                .entry(self.stream.clone())
                .or_default()
                .push(Stored {
                    subject: subject.to_owned(),
                    seq,
                    body,
                });
            Ok(Published {
                seq,
                duplicate: false,
            })
        })
    }

    async fn get(&self, seq: u64) -> Result<Option<Stored>, KitError> {
        self.call(StreamOp::Get { seq }, |state| {
            Ok(state
                .messages
                .get(&self.stream)
                .and_then(|messages| messages.iter().find(|m| m.seq == seq))
                .cloned())
        })
    }
}

/// A host for tests: a config map, a [`FakeBus`], in-memory buckets and
/// in-memory streams.
#[derive(Debug, Default)]
pub struct FakeHost {
    /// What [`Config::get`] answers.
    pub config: FakeConfig,
    /// The bus requests go to.
    pub bus: FakeBus,
    /// The buckets the app was granted; any other is `Denied`.
    pub buckets: Vec<String>,
    /// The streams the app was granted; any other is `Denied`.
    pub streams: Vec<String>,
    kv: Arc<Mutex<KvState>>,
    stream: Arc<Mutex<StreamState>>,
}

impl FakeHost {
    /// A host with no config, a bus without responders and no bucket.
    pub fn new() -> Self {
        Self::default()
    }

    /// The host with the config `key` set to `value`.
    #[must_use]
    pub fn with_config(mut self, key: &str, value: &str) -> Self {
        self.config.0.insert(key.to_owned(), value.to_owned());
        self
    }

    /// The host with the bucket `name` granted.
    #[must_use]
    pub fn bucket(mut self, name: &str) -> Self {
        self.buckets.push(name.to_owned());
        self
    }

    /// The host with the stream `name` granted.
    #[must_use]
    pub fn with_stream(mut self, name: &str) -> Self {
        self.streams.push(name.to_owned());
        self
    }

    /// The host with `bus` as its bus.
    #[must_use]
    pub fn with_bus(mut self, bus: FakeBus) -> Self {
        self.bus = bus;
        self
    }

    /// What the app stored under `key` in `bucket`.
    pub fn kv_value(&self, bucket: &str, key: &str) -> Option<Vec<u8>> {
        self.kv_entry(bucket, key).map(|entry| entry.value)
    }

    /// What the app stored under `key` in `bucket`, with its revision.
    pub fn kv_entry(&self, bucket: &str, key: &str) -> Option<Entry> {
        lock(&self.kv).live(&(bucket.to_owned(), key.to_owned()))
    }

    /// The key-value calls so far, of every bucket, oldest first.
    pub fn kv_calls(&self) -> Vec<KvCall> {
        lock(&self.kv).calls.clone()
    }

    /// Makes the next key-value call, of any bucket, fail with `error`.
    /// Called again, it queues: each failure is used once, in order.
    pub fn fail_next_kv(&self, error: KitError) {
        lock(&self.kv).failures.push_back(error);
    }

    /// What the app stored in `stream`, oldest first.
    pub fn stream_messages(&self, stream: &str) -> Vec<Stored> {
        lock(&self.stream)
            .messages
            .get(stream)
            .cloned()
            .unwrap_or_default()
    }

    /// The stream calls so far, of every stream, oldest first.
    pub fn stream_calls(&self) -> Vec<StreamCall> {
        lock(&self.stream).calls.clone()
    }

    /// Makes the next stream call, of any stream, fail with `error`.
    /// Called again, it queues: each failure is used once, in order.
    pub fn fail_next_stream(&self, error: KitError) {
        lock(&self.stream).failures.push_back(error);
    }
}

impl Host for FakeHost {
    type Config = FakeConfig;
    type Bus = FakeBus;
    type Kv = FakeKv;
    type Stream = FakeStream;

    fn config(&self) -> &FakeConfig {
        &self.config
    }

    fn bus(&self) -> &FakeBus {
        &self.bus
    }

    fn kv(&self, name: &str) -> FakeKv {
        FakeKv {
            bucket: name.to_owned(),
            granted: self.buckets.iter().any(|b| b == name),
            state: Arc::clone(&self.kv),
        }
    }

    fn stream(&self, name: &str) -> FakeStream {
        FakeStream {
            stream: name.to_owned(),
            granted: self.streams.iter().any(|s| s == name),
            state: Arc::clone(&self.stream),
        }
    }
}

/// Runs a future whose every await is ready at once, as with the fakes
/// above. Gives up after many polls instead of hanging a test.
///
/// # Panics
///
/// When the future is still pending after 10 000 polls.
pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..10_000 {
        if let Poll::Ready(out) = future.as_mut().poll(&mut cx) {
            return out;
        }
    }
    #[expect(clippy::panic, reason = "a test helper: a hung future fails the test")]
    {
        panic!("future did not complete: block_on only drives futures that never wait")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUCKET: &str = "b";

    fn number(entry: Option<&Entry>) -> u32 {
        entry
            .and_then(|e| std::str::from_utf8(&e.value).ok())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0)
    }

    /// Adds one to the counter under `key` with compare-and-set; returns
    /// how many writes lost and were retried.
    fn increment(kv: &FakeKv, key: &str) -> Result<u32, KitError> {
        let mut lost = 0;
        loop {
            let current = block_on(kv.get_revision(key))?;
            let next = (number(current.as_ref()) + 1).to_string().into_bytes();
            let written = match current {
                None => block_on(kv.create(key, next)),
                Some(entry) => block_on(kv.update(key, next, entry.revision)),
            };
            match written {
                Ok(_) => return Ok(lost),
                Err(KitError::RevisionMismatch(_)) => lost += 1,
                Err(other) => return Err(other),
            }
        }
    }

    /// `rounds` increments of `key`; how many writes lost a race.
    fn increments(kv: &FakeKv, key: &str, rounds: u32) -> Result<u32, KitError> {
        let mut lost = 0;
        for _ in 0..rounds {
            lost += increment(kv, key)?;
        }
        Ok(lost)
    }

    fn assert_send_sync<T: Send + Sync + 'static>() {}

    #[test]
    fn the_fakes_are_send_and_sync() {
        assert_send_sync::<FakeHost>();
        assert_send_sync::<FakeKv>();
        assert_send_sync::<FakeStream>();
        assert_send_sync::<FakeBus>();
        assert_send_sync::<FakeConfig>();
    }

    #[test]
    fn two_interleaved_writers_lose_no_update() {
        let host = FakeHost::new().bucket(BUCKET);
        let (a, b) = (host.kv(BUCKET), host.kv(BUCKET));
        assert_eq!(block_on(a.create("n", b"1".to_vec())), Ok(1));

        // Both read revision 1; a writes first, so b's write loses.
        let seen_by_a = block_on(a.get_revision("n"));
        let seen_by_b = block_on(b.get_revision("n"));
        assert_eq!(seen_by_a, seen_by_b);
        let read = seen_by_a.ok().flatten().map_or(0, |e| e.revision);
        assert_eq!(block_on(a.update("n", b"2".to_vec(), read)), Ok(2));
        assert_eq!(
            block_on(b.update("n", b"2".to_vec(), read)),
            Err(KitError::RevisionMismatch(2))
        );

        // b re-reads and re-applies on top of a's write.
        let again = block_on(b.get_revision("n")).ok().flatten();
        assert_eq!(number(again.as_ref()), 2);
        let revision = again.map_or(0, |e| e.revision);
        assert_eq!(block_on(b.update("n", b"3".to_vec(), revision)), Ok(3));
        assert_eq!(host.kv_value(BUCKET, "n"), Some(b"3".to_vec()));
    }

    #[test]
    fn writers_on_two_threads_lose_no_update() {
        let host = FakeHost::new().bucket(BUCKET);
        let rounds = 200;
        let lost: Vec<Result<u32, KitError>> = std::thread::scope(|scope| {
            let writers: Vec<_> = (0..2)
                .map(|_| {
                    let kv = host.kv(BUCKET);
                    scope.spawn(move || increments(&kv, "n", rounds))
                })
                .collect();
            writers
                .into_iter()
                .map(|w| {
                    w.join()
                        .unwrap_or_else(|_| Err(KitError::Unavailable("writer panicked".into())))
                })
                .collect()
        });
        assert!(lost.iter().all(Result::is_ok), "{lost:?}");
        assert_eq!(number(host.kv_entry(BUCKET, "n").as_ref()), 2 * rounds);
    }

    #[test]
    fn create_and_update_check_the_revision() {
        let host = FakeHost::new().bucket(BUCKET);
        let kv = host.kv(BUCKET);
        assert_eq!(
            block_on(kv.update("k", b"x".to_vec(), 1)),
            Err(KitError::RevisionMismatch(0))
        );
        assert_eq!(block_on(kv.create("k", b"x".to_vec())), Ok(1));
        assert_eq!(
            block_on(kv.create("k", b"y".to_vec())),
            Err(KitError::RevisionMismatch(1))
        );
        assert_eq!(block_on(kv.put("other", b"z".to_vec())), Ok(()));
        assert_eq!(
            block_on(kv.update("k", b"y".to_vec(), 1)),
            Ok(3),
            "revisions count per bucket"
        );
        assert_eq!(block_on(kv.delete("k")), Ok(()));
        assert_eq!(block_on(kv.get("k")), Ok(None));
        assert_eq!(block_on(kv.get_revision("k")), Ok(None));
        assert_eq!(block_on(kv.create("k", b"again".to_vec())), Ok(5));
        assert_eq!(block_on(kv.delete("never-written")), Ok(()));
    }

    #[test]
    fn a_delete_leaves_a_tombstone_at_its_revision() {
        let host = FakeHost::new().bucket(BUCKET);
        let kv = host.kv(BUCKET);
        assert_eq!(block_on(kv.create("k", b"x".to_vec())), Ok(1));
        assert_eq!(block_on(kv.delete("k")), Ok(()));
        assert_eq!(block_on(kv.get_revision("k")), Ok(None));
        assert_eq!(host.kv_entry(BUCKET, "k"), None);
        // As on NATS: expecting "never written" is a mismatch carrying the
        // delete's revision, and the delete's revision is a match.
        assert_eq!(
            block_on(kv.update("k", b"y".to_vec(), 0)),
            Err(KitError::RevisionMismatch(2))
        );
        assert_eq!(block_on(kv.update("k", b"y".to_vec(), 2)), Ok(3));
        assert_eq!(host.kv_value(BUCKET, "k"), Some(b"y".to_vec()));
    }

    #[test]
    fn kv_fails_on_demand_and_records_its_calls() {
        let host = FakeHost::new().bucket(BUCKET);
        let kv = host.kv(BUCKET);
        host.fail_next_kv(KitError::Timeout);
        host.fail_next_kv(KitError::Denied("bucket b".into()));
        assert_eq!(block_on(kv.get("k")), Err(KitError::Timeout));
        assert_eq!(
            block_on(kv.put("k", b"v".to_vec())),
            Err(KitError::Denied("bucket b".into()))
        );
        assert_eq!(block_on(kv.get("k")), Ok(None));

        let other = host.kv("not-granted");
        assert!(matches!(
            block_on(other.update("k", Vec::new(), 7)),
            Err(KitError::Denied(_))
        ));

        let ops: Vec<(String, KvOp)> = host
            .kv_calls()
            .into_iter()
            .map(|c| (c.bucket, c.op))
            .collect();
        assert_eq!(
            ops,
            [
                (BUCKET.to_owned(), KvOp::Get),
                (BUCKET.to_owned(), KvOp::Put),
                (BUCKET.to_owned(), KvOp::Get),
                (
                    "not-granted".to_owned(),
                    KvOp::Update {
                        expected_revision: 7
                    }
                ),
            ]
        );
    }

    #[test]
    fn a_stream_numbers_messages_and_drops_a_repeated_id() {
        let host = FakeHost::new().with_stream("s");
        let stream = host.stream("s");
        let first = block_on(stream.publish("s.a", "id-1", b"one".to_vec()));
        assert_eq!(
            first,
            Ok(Published {
                seq: 1,
                duplicate: false
            })
        );
        let again = block_on(stream.publish("s.a", "id-1", b"other".to_vec()));
        assert_eq!(
            again,
            Ok(Published {
                seq: 1,
                duplicate: true
            })
        );
        assert_eq!(
            block_on(stream.publish("s.b", "id-2", b"two".to_vec())).map(|p| p.seq),
            Ok(2)
        );
        let stored = block_on(stream.get(1));
        assert_eq!(
            stored,
            Ok(Some(Stored {
                subject: "s.a".into(),
                seq: 1,
                body: b"one".to_vec()
            })),
            "a duplicate stores nothing"
        );
        assert_eq!(block_on(stream.get(3)), Ok(None));
        assert_eq!(host.stream_messages("s").len(), 2);
    }

    #[test]
    fn a_stream_fails_on_demand_refuses_an_ungranted_one_and_records_its_calls() {
        let host = FakeHost::new().with_stream("s");
        host.fail_next_stream(KitError::Timeout);
        assert_eq!(
            block_on(host.stream("s").publish("s.a", "id", Vec::new())),
            Err(KitError::Timeout)
        );
        assert!(matches!(
            block_on(host.stream("other").get(1)),
            Err(KitError::Denied(_))
        ));
        assert_eq!(
            host.stream_calls(),
            [
                StreamCall {
                    stream: "s".into(),
                    op: StreamOp::Publish {
                        subject: "s.a".into(),
                        msg_id: "id".into()
                    }
                },
                StreamCall {
                    stream: "other".into(),
                    op: StreamOp::Get { seq: 1 }
                },
            ]
        );
        assert_eq!(host.stream_messages("s"), Vec::<Stored>::new());
    }

    #[test]
    fn the_bus_fails_on_demand_and_records_its_calls() {
        let bus = FakeBus::default()
            .fail("slow", KitError::Timeout)
            .on("echo", |body| Ok(body.to_vec()));
        let second = Duration::from_secs(1);
        assert_eq!(
            block_on(bus.request("slow", b"a".to_vec(), second)),
            Err(KitError::Timeout)
        );
        assert_eq!(
            block_on(bus.request("echo", b"b".to_vec(), second)),
            Ok(b"b".to_vec())
        );
        assert_eq!(
            block_on(bus.request("nobody", Vec::new(), second)),
            Err(KitError::NoResponders)
        );
        let subjects: Vec<String> = bus.calls().into_iter().map(|c| c.subject).collect();
        assert_eq!(subjects, ["slow", "echo", "nobody"]);
    }

    #[test]
    fn the_bus_refuses_headers_the_host_refuses() {
        let bus = FakeBus::default().on("echo", |body| Ok(body.to_vec()));
        let second = Duration::from_secs(1);
        for header in [
            ("Lf-Session", "a\r\nX-Evil: 1"),
            ("Lf-Session", "a\nb"),
            ("Lf:Session", "a"),
            ("Lf Session", "a"),
            ("", "a"),
            ("Lf-Séssion", "a"),
        ] {
            assert!(
                matches!(
                    block_on(bus.request_with_headers("echo", &[header], Vec::new(), second)),
                    Err(KitError::Denied(_))
                ),
                "{header:?}"
            );
        }
        assert_eq!(bus.calls().len(), 6, "refused calls are recorded too");
    }

    #[test]
    fn the_bus_records_headers() {
        let bus = FakeBus::default().on("echo", |body| Ok(body.to_vec()));
        let second = Duration::from_secs(1);
        let headers = [("Lf-Request-Id", "r1"), ("Lf-Session", "s1")];
        assert_eq!(
            block_on(bus.request_with_headers("echo", &headers, b"c".to_vec(), second)),
            Ok(b"c".to_vec())
        );
        assert_eq!(
            block_on(bus.request("echo", b"d".to_vec(), second)),
            Ok(b"d".to_vec())
        );
        let headers: Vec<Vec<(String, String)>> =
            bus.calls().into_iter().map(|c| c.headers).collect();
        assert_eq!(
            headers,
            [
                vec![
                    ("Lf-Request-Id".to_owned(), "r1".to_owned()),
                    ("Lf-Session".to_owned(), "s1".to_owned())
                ],
                vec![]
            ]
        );
    }

    #[test]
    fn a_poisoned_lock_is_recovered() {
        let host = FakeHost::new().bucket(BUCKET);
        let kv = host.kv(BUCKET);
        let poisoned = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _held = lock(&host.kv);
                    std::panic::resume_unwind(Box::new("poison the lock"))
                })
                .join()
                .is_err()
        });
        assert!(poisoned);
        assert_eq!(block_on(kv.put("k", b"v".to_vec())), Ok(()));
        assert_eq!(host.kv_value(BUCKET, "k"), Some(b"v".to_vec()));
    }
}
