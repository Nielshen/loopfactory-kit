//! The kit's `Bus`, `Kv` and `Stream` on NATS: what each error means, the
//! compare-and-set, permissions, credentials, TLS and coming back after the
//! connection was lost.
//!
//! The checks run twice: against the stub of `tests/common/nats.rs`, always,
//! and against a real `nats-server`, so that the stub cannot be wrong
//! unseen. The second needs `nats-server` and `openssl` on PATH and is
//! ignored by default; `test/smoke.sh` runs it:
//!
//!   cargo test --test nats -- --ignored

#[path = "common/nats.rs"]
mod stub;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portal::env::{Credentials, DEFAULT_INBOX_PREFIX, NatsEnv};
use portal::kit::{Bus, Entry, KitError, Kv, Published, Stream};
use portal::nats::{EventSink, Nats};
use stub::{Stub, World, lock};
use tokio::time::{sleep, timeout};
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};

/// Far more than any test needs; a hang fails here.
const PATIENCE: Duration = Duration::from_secs(10);
/// Well below every timeout of a call: what fails sooner did not wait.
const AT_ONCE: Duration = Duration::from_millis(1500);
/// A call's timeout that a test waits for.
const SHORT: Duration = Duration::from_millis(150);

/// The user may use these streams, bar what [`REFUSED`] names.
const STREAMS: [&str; 6] = [
    "KV_state",
    "KV_closed",
    "KV_readonly",
    "chat",
    "other",
    "closed",
];

/// Where the user may not publish, as prefixes.
const REFUSED: [&str; 7] = [
    "svc.closed",
    "$JS.API.STREAM.INFO.KV_closed",
    "$KV.closed.",
    "$KV.readonly.",
    "$JS.API.DIRECT.GET.closed",
    "closed.",
    "$JS.API.STREAM.CREATE.",
];

fn quiet() -> EventSink {
    Arc::new(|_, _| {})
}

/// The names of the events so far.
type Seen = Arc<Mutex<Vec<&'static str>>>;

fn recording() -> (EventSink, Seen) {
    let seen = Seen::default();
    let into = Arc::clone(&seen);
    (Arc::new(move |_, event| lock(&into).push(event)), seen)
}

/// Never connected, for the reason `event` names.
async fn assert_kept_out(env: &NatsEnv, event: &str) {
    let (sink, seen) = recording();
    let nats = Nats::connect(env, sink).await.unwrap();
    until("tried", || !lock(&seen).is_empty()).await;
    assert_eq!(lock(&seen).first().copied(), Some(event));
    assert!(!nats.is_connected());
}

fn anonymous(address: impl std::fmt::Display) -> NatsEnv {
    NatsEnv {
        servers: vec![format!("nats://{address}")],
        ca: None,
        credentials: None,
        inbox_prefix: DEFAULT_INBOX_PREFIX.to_owned(),
    }
}

async fn until(what: &str, holds: impl Fn() -> bool) {
    let reached = async {
        while !holds() {
            sleep(Duration::from_millis(5)).await;
        }
    };
    assert!(timeout(PATIENCE, reached).await.is_ok(), "never {what}");
}

async fn connected(env: &NatsEnv) -> Nats {
    let nats = Nats::connect(env, quiet()).await.unwrap();
    until("connected", || nats.is_connected()).await;
    nats
}

/// The result, which must be there at once.
async fn at_once<T>(call: impl Future<Output = Result<T, KitError>>) -> Result<T, KitError> {
    timeout(AT_ONCE, call).await.expect("the call waited")
}

async fn assert_denied<T: std::fmt::Debug>(call: impl Future<Output = Result<T, KitError>>) {
    let result = at_once(call).await;
    assert!(matches!(result, Err(KitError::Denied(_))), "{result:?}");
}

// ---------------------------------------------------------------------------
// The checks

async fn a_key_is_written_by_compare_and_set(nats: &Nats) {
    let kv = nats.bucket("state");
    assert_eq!(kv.get("a.b").await, Ok(None));
    let first = kv.create("a.b", b"1".to_vec()).await.unwrap();
    assert_eq!(
        kv.get_revision("a.b").await,
        Ok(Some(Entry {
            value: b"1".to_vec(),
            revision: first
        }))
    );
    assert_eq!(
        kv.create("a.b", b"x".to_vec()).await,
        Err(KitError::RevisionMismatch(first))
    );
    let second = kv.update("a.b", b"2".to_vec(), first).await.unwrap();
    assert!(second > first);
    assert_eq!(
        kv.update("a.b", b"x".to_vec(), first).await,
        Err(KitError::RevisionMismatch(second))
    );
    assert_eq!(kv.get("a.b").await, Ok(Some(b"2".to_vec())));
}

async fn a_key_never_written_is_at_0(nats: &Nats) {
    let kv = nats.bucket("state");
    assert_eq!(
        kv.update("new", b"x".to_vec(), 7).await,
        Err(KitError::RevisionMismatch(0))
    );
    kv.update("new", b"x".to_vec(), 0).await.unwrap();
    kv.put("new", b"y".to_vec()).await.unwrap();
    assert_eq!(kv.get("new").await, Ok(Some(b"y".to_vec())));
}

async fn a_deleted_key_is_absent_at_the_deletes_revision(nats: &Nats) {
    let kv = nats.bucket("state");
    let written = kv.create("gone", b"1".to_vec()).await.unwrap();
    kv.delete("gone").await.unwrap();
    assert_eq!(kv.get("gone").await, Ok(None));
    assert_eq!(kv.get_revision("gone").await, Ok(None));
    assert_eq!(
        kv.update("gone", b"x".to_vec(), written).await,
        Err(KitError::RevisionMismatch(written + 1))
    );
    let again = kv.create("gone", b"2".to_vec()).await.unwrap();
    assert_eq!(again, written + 2);
    assert_eq!(kv.get("gone").await, Ok(Some(b"2".to_vec())));
    assert_eq!(kv.delete("never-written").await, Ok(()));
}

async fn count_up(kv: &impl Kv) -> Result<u64, KitError> {
    match kv.get_revision("count").await? {
        None => kv.create("count", b"1".to_vec()).await,
        Some(entry) => {
            let count: u64 = std::str::from_utf8(&entry.value).unwrap().parse().unwrap();
            let next = (count + 1).to_string().into_bytes();
            kv.update("count", next, entry.revision).await
        }
    }
}

async fn writers_at_once_lose_no_update(nats: &Nats) {
    let mut writers = tokio::task::JoinSet::new();
    for _ in 0..4 {
        let kv = nats.bucket("state");
        writers.spawn(async move {
            let mut left = 10;
            while left > 0 {
                match count_up(&kv).await {
                    Ok(_) => left -= 1,
                    Err(lost) => assert!(matches!(lost, KitError::RevisionMismatch(_)), "{lost}"),
                }
            }
        });
    }
    timeout(PATIENCE, writers.join_all()).await.unwrap();
    let count = nats.bucket("state").get("count").await;
    assert_eq!(count, Ok(Some(b"40".to_vec())));
}

async fn a_stream_appends_once_per_id_and_reads_back(nats: &Nats) {
    let stream = nats.stream("chat");
    let first = stream
        .publish("chat.org.room.msg", "id-1", b"hello".to_vec())
        .await
        .unwrap();
    assert!(!first.duplicate);
    assert_eq!(
        stream
            .publish("chat.org.room.msg", "id-1", b"hello".to_vec())
            .await,
        Ok(Published {
            seq: first.seq,
            duplicate: true
        })
    );
    let stored = stream.get(first.seq).await.unwrap().unwrap();
    assert_eq!(stored.subject, "chat.org.room.msg");
    assert_eq!(stored.seq, first.seq);
    assert_eq!(stored.body, b"hello");
    assert_eq!(stream.get(first.seq + 1000).await, Ok(None));
    // A subject of another stream is a mistake in the code, not a message.
    assert_denied(stream.publish("other.x", "id-2", b"x".to_vec())).await;
}

/// The server says so beside the call, and never answers the call: without
/// the watch for it, each of these would be a timeout.
async fn a_missing_permission_is_denied_at_once(nats: &Nats) {
    assert_denied(nats.request("svc.closed", b"x".to_vec(), PATIENCE)).await;
    assert_denied(nats.bucket("closed").get("a")).await;
    assert_denied(nats.bucket("closed").put("a", b"x".to_vec())).await;
    let readonly = nats.bucket("readonly");
    assert_eq!(at_once(readonly.get("a")).await, Ok(None));
    assert_denied(readonly.create("a", b"x".to_vec())).await;
    assert_denied(readonly.update("a", b"x".to_vec(), 0)).await;
    assert_denied(readonly.put("a", b"x".to_vec())).await;
    assert_denied(readonly.delete("a")).await;
    let closed = nats.stream("closed");
    assert_denied(closed.publish("closed.a", "id-1", b"x".to_vec())).await;
    assert_denied(closed.get(1)).await;
    // And the connection still serves what is allowed.
    assert_eq!(at_once(nats.bucket("state").get("none")).await, Ok(None));
}

/// A refusal ends the call it is about, not one that runs beside it.
async fn a_refusal_touches_no_other_call(nats: &Nats) {
    let waiting = nats.request("svc.silent", b"x".to_vec(), SHORT);
    let refused = nats.request("svc.closed", b"x".to_vec(), PATIENCE);
    let (waiting, refused) = tokio::join!(waiting, refused);
    assert_eq!(waiting, Err(KitError::Timeout));
    assert!(matches!(refused, Err(KitError::Denied(_))), "{refused:?}");
}

async fn what_is_not_there_is_told_apart(nats: &Nats) {
    assert_eq!(
        at_once(nats.request("svc.nobody", b"x".to_vec(), PATIENCE)).await,
        Err(KitError::NoResponders)
    );
    assert_eq!(
        nats.request("svc.silent", b"x".to_vec(), SHORT).await,
        Err(KitError::Timeout)
    );
    let missing = at_once(nats.bucket("missing").get("a")).await;
    assert!(
        matches!(missing, Err(KitError::Unavailable(_))),
        "{missing:?}"
    );
    let missing = nats.stream("missing");
    let get = at_once(missing.get(1)).await;
    assert!(matches!(get, Err(KitError::Unavailable(_))), "{get:?}");
    let publish = at_once(missing.publish("missing.a", "id-1", b"x".to_vec())).await;
    assert!(
        matches!(publish, Err(KitError::Unavailable(_))),
        "{publish:?}"
    );
}

async fn what_cannot_go_on_the_wire_is_denied(nats: &Nats) {
    for subject in ["svc.*", "svc.>", "svc..a", "", "svc a"] {
        assert_denied(nats.request(subject, Vec::new(), PATIENCE)).await;
    }
    for header in [("", "v"), ("a:b", "v"), ("a", "v\r\nLf-User-Initiated: 1")] {
        let headers = [header];
        assert_denied(nats.request_with_headers("svc.silent", &headers, Vec::new(), PATIENCE))
            .await;
    }
    assert_denied(nats.bucket("no.bucket").get("a")).await;
    let kv = nats.bucket("state");
    for key in ["", ".a", "a.", "a..b", "a b", "a.*", ">"] {
        assert_denied(kv.get(key)).await;
        assert_denied(kv.put(key, b"x".to_vec())).await;
        assert_denied(kv.create(key, b"x".to_vec())).await;
        assert_denied(kv.update(key, b"x".to_vec(), 1)).await;
        assert_denied(kv.delete(key)).await;
    }
}

async fn every_check(nats: &Nats) {
    a_key_is_written_by_compare_and_set(nats).await;
    a_key_never_written_is_at_0(nats).await;
    a_deleted_key_is_absent_at_the_deletes_revision(nats).await;
    writers_at_once_lose_no_update(nats).await;
    a_stream_appends_once_per_id_and_reads_back(nats).await;
    a_missing_permission_is_denied_at_once(nats).await;
    a_refusal_touches_no_other_call(nats).await;
    what_is_not_there_is_told_apart(nats).await;
    what_cannot_go_on_the_wire_is_denied(nats).await;
}

// ---------------------------------------------------------------------------
// Against the stub

fn world() -> World {
    let mut world = World::with(&STREAMS);
    world.denied = REFUSED.iter().map(|s| (*s).to_owned()).collect();
    world.silent = vec!["svc.silent".to_owned()];
    world
}

#[tokio::test]
async fn every_check_holds_on_the_stub() {
    let stub = Stub::start(world(), None).await;
    every_check(&connected(&anonymous(stub.address)).await).await;
}

#[tokio::test]
async fn a_request_carries_its_headers_and_body_and_brings_the_reply() {
    let stub = Stub::start(world(), None).await;
    let nats = connected(&anonymous(stub.address)).await;
    let headers = [("Lf-Session", "handle"), ("Lf-Request-Id", "r-1")];
    let reply = nats
        .request_with_headers("svc.echo", &headers, b"body".to_vec(), PATIENCE)
        .await;
    assert_eq!(reply, Ok(b"body".to_vec()));
    let sent = lock(&stub.world).sent.clone();
    let [(subject, headers, body)] = sent.as_slice() else {
        panic!("{sent:?}")
    };
    assert_eq!(
        (subject.as_str(), body.as_slice()),
        ("svc.echo", &b"body"[..])
    );
    assert!(headers.starts_with("NATS/1.0\r\n"), "{headers}");
    assert!(headers.contains("Lf-Session: handle\r\n"), "{headers}");
    assert!(headers.contains("Lf-Request-Id: r-1\r\n"), "{headers}");
}

/// A replicated bucket refuses a write while another one on the key is
/// still being agreed on, with a code of its own: a lost race as well.
#[tokio::test]
async fn a_write_beside_one_in_flight_is_a_revision_mismatch() {
    let stub = Stub::start(world(), None).await;
    let nats = connected(&anonymous(stub.address)).await;
    let kv = nats.bucket("state");
    let first = kv.create("a", b"1".to_vec()).await.unwrap();
    lock(&stub.world).in_flight = 1;
    assert_eq!(
        kv.update("a", b"2".to_vec(), first).await,
        Err(KitError::RevisionMismatch(first))
    );
    kv.update("a", b"2".to_vec(), first).await.unwrap();
}

/// On one bucket and even one key: the refused write ends as `Denied`, and
/// the read that may take place goes on.
#[tokio::test]
async fn a_refused_write_ends_no_read_beside_it() {
    let mut world = world();
    let read = "$JS.API.DIRECT.GET.KV_readonly.$KV.readonly.slow";
    world.silent.push(read.to_owned());
    let stub = Stub::start(world, None).await;
    let nats = connected(&anonymous(stub.address)).await;
    let kv = nats.bucket("readonly");
    assert_eq!(kv.get("open").await, Ok(None));
    let (reading, written) = tokio::join!(kv.get("slow"), async {
        until("read", || {
            lock(&stub.world).sent.iter().any(|(on, ..)| on == read)
        })
        .await;
        kv.put("slow", b"x".to_vec()).await
    });
    assert!(matches!(written, Err(KitError::Denied(_))), "{written:?}");
    assert_eq!(reading, Err(KitError::Timeout));
}

/// The app's own inbox, and nothing else is subscribed to: the default one,
/// and the one the platform names for an app that is not called `portal`.
#[tokio::test]
async fn replies_come_to_the_apps_own_inbox() {
    for prefix in [DEFAULT_INBOX_PREFIX, "_INBOX_console"] {
        replies_come_to(prefix).await;
    }
}

async fn replies_come_to(prefix: &str) {
    let stub = Stub::start(world(), None).await;
    let env = NatsEnv {
        inbox_prefix: prefix.to_owned(),
        ..anonymous(stub.address)
    };
    let nats = connected(&env).await;
    nats.request("svc.echo", b"x".to_vec(), PATIENCE)
        .await
        .unwrap();
    nats.bucket("state").put("a", b"1".to_vec()).await.unwrap();
    let subscribed = lock(&stub.world).subscribed.clone();
    let own = format!("{prefix}.");
    assert_ne!(subscribed, Vec::<String>::new());
    assert!(
        subscribed.iter().all(|subject| subject.starts_with(&own)),
        "{subscribed:?}"
    );
}

/// The one wrong grant that no call can name: the log must.
#[tokio::test]
async fn a_refused_inbox_is_named_in_the_log() {
    let mut world = world();
    world.denied.push("_INBOX_console.".to_owned());
    let stub = Stub::start(world, None).await;
    let (sink, seen) = recording();
    let env = NatsEnv {
        inbox_prefix: "_INBOX_console".to_owned(),
        ..anonymous(stub.address)
    };
    let nats = Nats::connect(&env, sink).await.unwrap();
    until("connected", || nats.is_connected()).await;
    let reply = nats.request("svc.echo", b"x".to_vec(), Duration::from_millis(200));
    assert_eq!(reply.await, Err(KitError::Timeout));
    until("named", || lock(&seen).contains(&"nats.inbox-refused")).await;
    assert!(!lock(&seen).contains(&"nats.server-error"));
}

fn creds_file(jwt: &str, seed: &str) -> String {
    format!(
        "-----BEGIN NATS USER JWT-----\n{jwt}\n------END NATS USER JWT------\n\n-----BEGIN USER NKEY SEED-----\n{seed}\n------END USER NKEY SEED------\n"
    )
}

/// The platform replaces the file; the next connection signs in with the
/// new user, and the old one is refused by then.
#[tokio::test]
async fn a_rotated_creds_file_counts_from_the_next_connection_on() {
    let dir = TempDir::new("rotated");
    let file = dir.0.join("user.creds");
    let user = |jwt: &str| {
        let key = nkeys::KeyPair::new_user();
        std::fs::write(&file, creds_file(jwt, &key.seed().unwrap())).unwrap();
        Some((jwt.to_owned(), key.public_key()))
    };
    let mut world = world();
    world.user = user("old.user.jwt");
    let mut stub = Stub::start(world, None).await;
    let env = NatsEnv {
        credentials: Some(Credentials::File(file.clone())),
        ..anonymous(stub.address)
    };
    let (sink, seen) = recording();
    let nats = Nats::connect(&env, sink).await.unwrap();
    until("connected", || nats.is_connected()).await;

    // Half way through, the file cannot be read: out, but trying again.
    lock(&stub.world).user = user("new.user.jwt");
    let rotated = std::fs::read(&file).unwrap();
    std::fs::write(&file, "").unwrap();
    stub.stop().await;
    until("disconnected", || !nats.is_connected()).await;
    stub.restart().await;
    until("refused", || {
        lock(&seen).contains(&"nats.credentials-refused")
    })
    .await;
    std::fs::write(&file, rotated).unwrap();
    until("connected again", || nats.is_connected()).await;
    let reply = nats.request("svc.echo", b"x".to_vec(), PATIENCE).await;
    assert_eq!(reply, Ok(b"x".to_vec()));
}

#[tokio::test]
async fn it_starts_without_nats_and_comes_back_when_nats_does() {
    let mut stub = Stub::start(world(), None).await;
    stub.stop().await;
    let (sink, seen) = recording();
    let nats = Nats::connect(&anonymous(stub.address), sink).await.unwrap();

    for _ in 0..2 {
        // Down: at once, not after a timeout.
        let down = timeout(SHORT, nats.request("svc.echo", b"x".to_vec(), PATIENCE)).await;
        assert!(
            matches!(down, Ok(Err(KitError::Unavailable(_)))),
            "{down:?}"
        );
        until("tried", || lock(&seen).contains(&"nats.not-reached")).await;
        stub.restart().await;
        until("connected", || nats.is_connected()).await;
        let up = nats.request("svc.echo", b"x".to_vec(), PATIENCE).await;
        assert_eq!(up, Ok(b"x".to_vec()));
        nats.bucket("state").put("a", b"1".to_vec()).await.unwrap();
        stub.stop().await;
        until("disconnected", || !nats.is_connected()).await;
    }
    let seen = lock(&seen).clone();
    for event in ["nats.not-reached", "nats.connected", "nats.disconnected"] {
        assert!(seen.contains(&event), "no {event} in {seen:?}");
    }
}

#[tokio::test]
async fn a_call_whose_connection_goes_is_unavailable_not_late() {
    let mut stub = Stub::start(world(), None).await;
    let nats = connected(&anonymous(stub.address)).await;
    let limit = Duration::from_millis(400);
    let call = nats.request("svc.silent", b"x".to_vec(), limit);
    let (result, ()) = tokio::join!(call, async {
        sleep(limit / 4).await;
        stub.stop().await;
    });
    assert!(
        matches!(result, Err(KitError::Unavailable(_))),
        "{result:?}"
    );
}

#[tokio::test]
async fn it_signs_in_with_a_creds_file_or_its_two_values() {
    let user = nkeys::KeyPair::new_user();
    let seed = user.seed().unwrap();
    let jwt = "header.claims.signature";
    let mut world = world();
    world.user = Some((jwt.to_owned(), user.public_key()));
    let stub = Stub::start(world, None).await;
    let dir = TempDir::new("creds");
    let file = dir.0.join("user.creds");
    std::fs::write(&file, creds_file(jwt, &seed)).unwrap();
    let with = |credentials| NatsEnv {
        credentials,
        ..anonymous(stub.address)
    };
    let inline = |jwt: &str, seed: String| Credentials::Inline {
        jwt: jwt.to_owned(),
        seed,
    };
    connected(&with(Some(Credentials::File(file)))).await;
    connected(&with(Some(inline(jwt, seed.clone())))).await;

    // Another key, another JWT, nobody: never in, and never an end.
    let other = nkeys::KeyPair::new_user().seed().unwrap();
    for wrong in [None, Some(inline(jwt, other)), Some(inline("a.b.c", seed))] {
        assert_kept_out(&with(wrong), "nats.credentials-refused").await;
    }
}

#[tokio::test]
async fn what_trying_again_does_not_cure_stops_the_start() {
    let dir = TempDir::new("start");
    let empty = dir.0.join("empty");
    std::fs::write(&empty, "").unwrap();
    let missing = dir.0.join("missing");
    let env = |ca: Option<&PathBuf>, credentials| NatsEnv {
        servers: vec!["tls://127.0.0.1:1".to_owned()],
        ca: ca.cloned(),
        credentials,
        inbox_prefix: DEFAULT_INBOX_PREFIX.to_owned(),
    };
    for (env, name) in [
        (env(Some(&missing), None), "NATS_CA"),
        (env(Some(&empty), None), "NATS_CA"),
        (
            env(None, Some(Credentials::File(missing.clone()))),
            "NATS_CREDS",
        ),
        (
            env(None, Some(Credentials::File(empty.clone()))),
            "NATS_CREDS",
        ),
        (
            env(
                None,
                Some(Credentials::Inline {
                    jwt: "a.b.c".to_owned(),
                    seed: "not a seed".to_owned(),
                }),
            ),
            "NATS_NKEY_SEED",
        ),
    ] {
        let error = Nats::connect(&env, quiet()).await.unwrap_err();
        assert_eq!(error.name, name);
        assert!(!error.to_string().contains("not a seed"), "{error}");
    }
}

/// Only the CA the environment names counts, not the system's and not
/// another one.
#[tokio::test]
#[ignore = "needs openssl; test/smoke.sh runs it"]
#[expect(
    deprecated,
    reason = "ring is the provider async-nats is built with here"
)]
async fn over_tls_only_the_named_ca_is_trusted() {
    let dir = TempDir::new("tls");
    certificates(&dir.0);
    let ring = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(ring)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from_pem_file(dir.0.join("server.crt")).unwrap()],
            PrivateKeyDer::from_pem_file(dir.0.join("server.key")).unwrap(),
        )
        .unwrap();
    let stub = Stub::start(world(), Some(TlsAcceptor::from(Arc::new(config)))).await;
    tls_checks(&dir.0, stub.address.port()).await;
}

async fn tls_checks(dir: &Path, port: u16) {
    let env = |host: &str, ca: &str| NatsEnv {
        servers: vec![format!("tls://{host}:{port}")],
        ca: Some(dir.join(ca)),
        credentials: None,
        inbox_prefix: DEFAULT_INBOX_PREFIX.to_owned(),
    };
    let nats = connected(&env("127.0.0.1", "ca.crt")).await;
    assert_eq!(nats.bucket("state").get("a").await, Ok(None));
    // Another CA: the client reports only that the connection failed. And a
    // name the certificate does not hold.
    assert_kept_out(&env("127.0.0.1", "other.crt"), "nats.not-reached").await;
    assert_kept_out(&env("localhost", "ca.crt"), "nats.tls-failed").await;
}

// ---------------------------------------------------------------------------
// Against a real server

/// A directory that goes with the test.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let name = format!("portal-nats-{name}-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        drop(std::fs::remove_dir_all(&self.0));
    }
}

#[expect(
    clippy::disallowed_types,
    reason = "a test that starts openssl and nats-server"
)]
fn command(program: &str) -> Command {
    Command::new(program)
}

fn openssl(dir: &Path, arguments: &str) {
    let done = command("openssl")
        .current_dir(dir)
        .args(arguments.split(' '))
        .output()
        .expect("openssl is not on PATH");
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
}

/// `ca.crt`, `other.crt` (another CA), and `server.crt` with `server.key`
/// for 127.0.0.1, signed by the first.
fn certificates(dir: &Path) {
    let key = "-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes";
    for ca in ["ca", "other"] {
        openssl(
            dir,
            &format!("req -x509 {key} -keyout {ca}.key -out {ca}.crt -days 2 -subj /CN={ca}"),
        );
    }
    openssl(
        dir,
        &format!("req {key} -keyout server.key -out server.csr -subj /CN=nats"),
    );
    std::fs::write(dir.join("san.txt"), "subjectAltName=IP:127.0.0.1\n").unwrap();
    openssl(
        dir,
        "x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile san.txt -out server.crt",
    );
}

/// A running `nats-server`, stopped with the test.
struct Server {
    child: Child,
    port: u16,
}

impl Drop for Server {
    fn drop(&mut self) {
        drop(self.child.kill());
        drop(self.child.wait());
    }
}

/// `nats-server` with the permissions the checks expect: whoever does not
/// sign in is the user `portal`, and `admin` may do everything.
async fn nats_server(dir: &Path, tls: &str) -> Server {
    let free = "127.0.0.1:0".parse().unwrap();
    let socket = portal::server::listen(free).await.unwrap();
    let port = socket.local_addr().unwrap().port();
    drop(socket);
    let granted = [
        "svc.nobody",
        "svc.silent",
        "$JS.API.STREAM.INFO.KV_state",
        "$JS.API.STREAM.INFO.KV_readonly",
        "$JS.API.STREAM.INFO.KV_missing",
        "$JS.API.DIRECT.GET.KV_state.>",
        "$JS.API.DIRECT.GET.KV_readonly.>",
        "$KV.state.>",
        "$JS.API.DIRECT.GET.chat",
        "$JS.API.DIRECT.GET.missing",
        "chat.>",
        "other.>",
        "missing.>",
    ]
    .map(|subject| format!("\"{subject}\""))
    .join(", ");
    let config = format!(
        r#"
listen: "127.0.0.1:{port}"
jetstream {{ store_dir: "{store}" }}
{tls}
accounts {{
  APP {{
    jetstream: enabled
    users: [
      {{ user: admin, password: admin }}
      {{ user: portal, password: portal, permissions: {{ publish: [{granted}], subscribe: ["{DEFAULT_INBOX_PREFIX}.>"] }} }}
    ]
  }}
}}
no_auth_user: portal
"#,
        store = dir.join("jetstream").display(),
    );
    let file = dir.join("nats.conf");
    std::fs::write(&file, config).unwrap();
    let child = command("nats-server")
        .arg("-c")
        .arg(&file)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("nats-server is not on PATH");
    Server { child, port }
}

#[tokio::test]
#[ignore = "needs nats-server; test/smoke.sh runs it"]
async fn every_check_holds_on_a_real_server() {
    let dir = TempDir::new("real");
    let server = nats_server(&dir.0, "").await;
    let address = format!("127.0.0.1:{}", server.port);
    let nats = connected(&anonymous(&address)).await;

    let admin = async_nats::ConnectOptions::with_user_and_password("admin".into(), "admin".into())
        .connect(format!("nats://{address}"))
        .await
        .unwrap();
    let jetstream = async_nats::jetstream::new(admin.clone());
    for name in STREAMS {
        if let Some(bucket) = name.strip_prefix("KV_") {
            let config = async_nats::jetstream::kv::Config {
                bucket: bucket.to_owned(),
                ..Default::default()
            };
            jetstream.create_key_value(config).await.unwrap();
        } else {
            let config = async_nats::jetstream::stream::Config {
                name: name.to_owned(),
                subjects: vec![format!("{name}.>")],
                allow_direct: true,
                ..Default::default()
            };
            jetstream.create_stream(config).await.unwrap();
        }
    }
    let _silent = admin.subscribe("svc.silent").await.unwrap();
    admin.flush().await.unwrap();
    every_check(&nats).await;
}

#[tokio::test]
#[ignore = "needs nats-server and openssl; test/smoke.sh runs it"]
async fn a_real_server_over_tls_needs_the_named_ca() {
    let dir = TempDir::new("real-tls");
    certificates(&dir.0);
    let file = |name: &str| dir.0.join(name).display().to_string();
    let tls = format!(
        "tls {{ cert_file: \"{}\", key_file: \"{}\" }}",
        file("server.crt"),
        file("server.key")
    );
    let server = nats_server(&dir.0, &tls).await;
    let env = NatsEnv {
        servers: vec![format!("tls://127.0.0.1:{}", server.port)],
        ca: Some(dir.0.join("ca.crt")),
        credentials: None,
        inbox_prefix: DEFAULT_INBOX_PREFIX.to_owned(),
    };
    let nats = connected(&env).await;
    assert_eq!(
        nats.request("svc.nobody", Vec::new(), PATIENCE).await,
        Err(KitError::NoResponders)
    );
    let env = NatsEnv {
        ca: Some(dir.0.join("other.crt")),
        ..env
    };
    assert_kept_out(&env, "nats.not-reached").await;
}
