//! A test host whose bus answers from the protocol package's scenario
//! catalogue, as the package's `answer()` does, for the route tests.
//!
//! - An op resolves through `base`; a `fault` is a timeout or no
//!   responders; the first exchange whose `session` and `request` match
//!   answers, and a current `ifRev` answers `notModified`.
//! - Every call is recorded, and each call yields once before it answers,
//!   so the test sees how many calls were in flight at once.
//! - A test may override an op with a fixed reply or a bus failure, and
//!   may give handles roles: such a session gets `permissionsFor(roles)`
//!   of `permissions.v1.json`, and an op the table refuses its roles
//!   answers `forbidden`, as the capability kernel does.
//! - The wall clock is the catalogue's `FIXTURE_NOW`, until a test moves
//!   it on.
//! - The kit's fake holds the chat's bucket and stream. A test may make
//!   every key-value call yield once before it runs, so that two requests
//!   joined in one test both read before either writes.

#![allow(dead_code, reason = "each test binary uses only part of it")]

use std::collections::BTreeMap;
use std::fs;
use std::future::{Future, poll_fn};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::Poll;
use std::time::Duration;

use axum::body::{Body, to_bytes};
use axum::http::{Method, Request};
use portal::Ambient;
use portal::ambient::NoRandomness;
use portal::chat::{BUCKET, STREAM};
use portal::kit::fake::{FakeConfig, FakeHost, FakeKv, FakeStream, block_on};
use portal::kit::{Bus, Entry, Host, KitError, Kv};
use portal::platform::wire::{self, Capability, OPS, OpSpec};
use serde_json::{Value, json};

use super::{ASSETS, Answer};

/// `2026-03-02T09:00:00Z`, the catalogue's `FIXTURE_NOW`.
pub(crate) const FIXTURE_NOW_MS: u64 = 1_772_442_000_000;

/// The default scenario's owner.
pub(crate) const OWNER: &str = "fx-default-owner-0001";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

// ---------------------------------------------------------------------------
// The protocol package on disk

/// `v1/` of the protocol package, where an install or the kit puts it.
pub(crate) fn protocol() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let installed = "node_modules/@loopfactory/console-protocol/v1";
    std::iter::once(root.join("web").join(installed))
        .chain(root.ancestors().flat_map(|dir| {
            [
                dir.join(installed),
                dir.join("packages/console-protocol/v1"),
            ]
        }))
        .find(|dir| dir.join("ops.v1.json").is_file())
        .expect("the protocol package @loopfactory/console-protocol is not installed: bun install in web/")
}

pub(crate) fn read_json(path: &Path) -> Value {
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The op's fixture in `scenario`, through `base`.
pub(crate) fn resolve(scenario: &str, spec: &OpSpec) -> Value {
    let dir = protocol().join("scenarios");
    let file = format!("{}/{}.json", spec.cap.as_str(), spec.op);
    let mut from = scenario.to_owned();
    loop {
        let path = dir.join(&from).join(&file);
        if path.is_file() {
            return read_json(&path);
        }
        let meta = read_json(&dir.join(&from).join("scenario.json"));
        from = meta["base"]
            .as_str()
            .unwrap_or_else(|| panic!("{scenario}: no fixture for {}", spec.id()))
            .to_owned();
    }
}

/// The permission table.
pub(crate) fn permissions() -> Value {
    read_json(&protocol().join("permissions.v1.json"))
}

/// `allowed(id, roles)` of the package: deny by default.
pub(crate) fn allowed(table: &Value, id: &str, roles: &[&str]) -> bool {
    let Some(row) = table["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
    else {
        return false;
    };
    match row["access"].as_str().unwrap() {
        "public" | "session" => true,
        "roles" => row["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|role| roles.contains(&role.as_str().unwrap())),
        _ => false,
    }
}

/// `permissionsFor(roles)`: every non-public id the roles allow, in the
/// table's order.
pub(crate) fn permissions_for(table: &Value, roles: &[&str]) -> Vec<String> {
    table["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["access"] != "public")
        .map(|row| row["id"].as_str().unwrap())
        .filter(|id| allowed(table, id, roles))
        .map(str::to_owned)
        .collect()
}

/// JSON equality with numbers compared by value: `10` and `10.0` are one
/// number in JSON.
pub(crate) fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| json_eq(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| json_eq(v, w)))
        }
        _ => a == b,
    }
}

// ---------------------------------------------------------------------------
// The bus

/// One call the bus saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SeenCall {
    pub subject: String,
    pub headers: Vec<(String, String)>,
    pub body: Value,
}

impl SeenCall {
    /// `<cap>.<op>`.
    pub(crate) fn op(&self) -> String {
        op_of(&self.subject).id()
    }

    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

enum Override {
    Reply(Value),
    Fail(KitError),
}

/// See the [module](self).
pub(crate) struct ScenarioBus {
    scenario: String,
    overrides: Mutex<BTreeMap<String, Override>>,
    roles: Mutex<BTreeMap<String, Vec<String>>>,
    calls: Mutex<Vec<SeenCall>>,
    in_flight: AtomicUsize,
    most_in_flight: AtomicUsize,
}

impl std::fmt::Debug for ScenarioBus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ScenarioBus")
            .field("scenario", &self.scenario)
            .finish_non_exhaustive()
    }
}

fn op_of(subject: &str) -> &'static OpSpec {
    OPS.iter()
        .find(|spec| spec.subject() == subject)
        .unwrap_or_else(|| panic!("no op on {subject}"))
}

fn matching<'a>(
    exchanges: &'a [Value],
    session: Option<&str>,
    request: &Value,
) -> Option<&'a Value> {
    exchanges.iter().find(|exchange| {
        if let Some(wanted) = exchange.get("session")
            && wanted.as_str() != session
        {
            return false;
        }
        let Some(fields) = exchange.get("request").and_then(Value::as_object) else {
            return true;
        };
        fields.iter().all(|(key, value)| {
            key != "ifRev" && request.get(key).is_some_and(|v| json_eq(v, value))
        })
    })
}

impl ScenarioBus {
    fn answer(
        &self,
        spec: &OpSpec,
        session: Option<&str>,
        request: &Value,
    ) -> Result<Vec<u8>, KitError> {
        match lock(&self.overrides).get(&spec.id()) {
            Some(Override::Fail(error)) => return Err(error.clone()),
            Some(Override::Reply(reply)) => return Ok(reply.to_string().into_bytes()),
            None => {}
        }
        let roles = session.and_then(|s| lock(&self.roles).get(s).cloned());
        if let Some(roles) = &roles {
            let roles: Vec<&str> = roles.iter().map(String::as_str).collect();
            let table = permissions();
            if spec.id() == "identity.session.get" {
                return Ok(Self::session_for(
                    &table,
                    session.unwrap_or_default(),
                    &roles,
                ));
            }
            if !allowed(&table, &spec.id(), &roles) {
                return Ok(json!({
                    "error": {"code": "forbidden", "message": "the roles do not allow it"}
                })
                .to_string()
                .into_bytes());
            }
        }
        let fixture = resolve(&self.scenario, spec);
        match fixture["fault"].as_str() {
            Some("timeout") => return Err(KitError::Timeout),
            Some("no-responders") => return Err(KitError::NoResponders),
            _ => {}
        }
        // A session with roles stands in for the owner in the exchanges.
        let as_session = if roles.is_some() {
            Some(OWNER)
        } else {
            session
        };
        let exchanges = fixture["exchanges"].as_array().cloned().unwrap_or_default();
        let Some(exchange) = matching(&exchanges, as_session, request) else {
            return Ok(
                br#"{"error":{"code":"not-found","message":"no exchange matches"}}"#.to_vec(),
            );
        };
        if let Some(raw) = exchange["raw"].as_str() {
            return Ok(raw.as_bytes().to_vec());
        }
        let reply = &exchange["reply"];
        let if_rev = request.get("ifRev");
        if if_rev.is_some() && reply.get("value").is_some() && reply.get("rev") == if_rev {
            return Ok(json!({ "rev": if_rev, "notModified": true })
                .to_string()
                .into_bytes());
        }
        Ok(reply.to_string().into_bytes())
    }

    /// The owner's session of `default` for another user, `u-<handle>`,
    /// with `roles` and their permissions.
    fn session_for(table: &Value, handle: &str, roles: &[&str]) -> Vec<u8> {
        let fixture = resolve("default", &wire::IDENTITY_SESSION_GET);
        let mut value = fixture["exchanges"][0]["reply"]["value"].clone();
        value["user"]["id"] = json!(format!("u-{handle}"));
        value["roles"] = json!(roles);
        value["permissions"] = json!(permissions_for(table, roles));
        serde_json::to_vec(&json!({ "value": value })).unwrap()
    }
}

impl Bus for ScenarioBus {
    async fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        _timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        let request: Value = serde_json::from_slice(&body).unwrap();
        lock(&self.calls).push(SeenCall {
            subject: subject.to_owned(),
            headers: headers
                .iter()
                .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
                .collect(),
            body: request.clone(),
        });
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_in_flight.fetch_max(now, Ordering::SeqCst);
        // Let a joined call start too before this one answers.
        let mut yielded = false;
        poll_fn(|cx| {
            if yielded {
                Poll::Ready(())
            } else {
                yielded = true;
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        })
        .await;
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        let session = headers
            .iter()
            .find(|(name, _)| *name == wire::HEADER_SESSION)
            .map(|(_, value)| *value);
        self.answer(op_of(subject), session, &request)
    }
}

// ---------------------------------------------------------------------------
// The host

/// A host for the route tests: the scenario bus, the kit's fake for the
/// rest, the fixture clock, counting randomness and the log lines.
#[derive(Debug)]
pub(crate) struct ScenarioHost {
    kit: FakeHost,
    bus: ScenarioBus,
    now_ms: Mutex<u64>,
    monotonic_ns: Mutex<u64>,
    next_byte: Mutex<u8>,
    lines: Mutex<Vec<String>>,
    kv_yields: Arc<AtomicBool>,
    kv_hang: Arc<Hang>,
    secrets: AtomicBool,
}

impl ScenarioHost {
    pub(crate) fn new(scenario: &str) -> Arc<Self> {
        Arc::new(Self {
            kit: FakeHost::new().bucket(BUCKET).with_stream(STREAM),
            bus: ScenarioBus {
                scenario: scenario.to_owned(),
                overrides: Mutex::default(),
                roles: Mutex::default(),
                calls: Mutex::default(),
                in_flight: AtomicUsize::new(0),
                most_in_flight: AtomicUsize::new(0),
            },
            now_ms: Mutex::new(FIXTURE_NOW_MS),
            monotonic_ns: Mutex::new(0),
            next_byte: Mutex::new(0),
            lines: Mutex::default(),
            kv_yields: Arc::new(AtomicBool::new(false)),
            kv_hang: Arc::default(),
            secrets: AtomicBool::new(false),
        })
    }

    /// `op` answers `reply` (a whole envelope) from now on.
    pub(crate) fn reply(&self, op: &OpSpec, reply: Value) {
        lock(&self.bus.overrides).insert(op.id(), Override::Reply(reply));
    }

    /// `op` fails on the bus with `error` from now on.
    pub(crate) fn fail(&self, op: &OpSpec, error: KitError) {
        lock(&self.bus.overrides).insert(op.id(), Override::Fail(error));
    }

    /// `op` answers from the scenario again.
    pub(crate) fn restore(&self, op: &OpSpec) {
        lock(&self.bus.overrides).remove(&op.id());
    }

    /// `app.toml` asks for `secrets` too, from now on.
    pub(crate) fn asks_for_secrets(&self) {
        self.secrets.store(true, Ordering::SeqCst);
    }

    /// Moves the wall clock on by `ms`.
    pub(crate) fn advance(&self, ms: u64) {
        *lock(&self.now_ms) += ms;
    }

    /// Every key-value call yields once before it runs, from now on.
    pub(crate) fn kv_yields(&self) {
        self.kv_yields.store(true, Ordering::SeqCst);
    }

    /// Key-value calls never answer while `hangs` is the last word.
    pub(crate) fn kv_hangs(&self, hangs: bool) {
        self.kv_hang.on.store(hangs, Ordering::SeqCst);
    }

    /// How many key-value calls never answered.
    pub(crate) fn kv_hung(&self) -> usize {
        self.kv_hang.calls.load(Ordering::SeqCst)
    }

    /// The kit's fake: its bucket and stream, and their calls.
    pub(crate) fn kit(&self) -> &FakeHost {
        &self.kit
    }

    /// The session `handle` has `roles`.
    pub(crate) fn roles(&self, handle: &str, roles: &[&str]) {
        lock(&self.bus.roles).insert(
            handle.to_owned(),
            roles.iter().map(|r| (*r).to_owned()).collect(),
        );
    }

    pub(crate) fn calls(&self) -> Vec<SeenCall> {
        lock(&self.bus.calls).clone()
    }

    pub(crate) fn ops(&self) -> Vec<String> {
        self.calls().iter().map(SeenCall::op).collect()
    }

    /// The most calls that were in flight at once.
    pub(crate) fn most_in_flight(&self) -> usize {
        self.bus.most_in_flight.load(Ordering::SeqCst)
    }

    pub(crate) fn forget(&self) {
        lock(&self.bus.calls).clear();
        lock(&self.lines).clear();
        self.bus.most_in_flight.store(0, Ordering::SeqCst);
    }

    pub(crate) fn lines(&self) -> Vec<String> {
        lock(&self.lines).clone()
    }
}

impl Host for ScenarioHost {
    type Config = FakeConfig;
    type Bus = ScenarioBus;
    type Kv = ScenarioKv;
    type Stream = FakeStream;

    fn config(&self) -> &FakeConfig {
        Host::config(&self.kit)
    }

    fn bus(&self) -> &ScenarioBus {
        &self.bus
    }

    fn kv(&self, name: &str) -> ScenarioKv {
        ScenarioKv {
            inner: Host::kv(&self.kit, name),
            yields: Arc::clone(&self.kv_yields),
            hang: Arc::clone(&self.kv_hang),
        }
    }

    fn stream(&self, name: &str) -> FakeStream {
        Host::stream(&self.kit, name)
    }
}

/// Whether key-value calls hang, and how many did.
#[derive(Debug, Default)]
struct Hang {
    on: AtomicBool,
    calls: AtomicUsize,
}

/// The kit's fake bucket, yielding once before each call when the host
/// says so, or never answering.
#[derive(Debug, Clone)]
pub(crate) struct ScenarioKv {
    inner: FakeKv,
    yields: Arc<AtomicBool>,
    hang: Arc<Hang>,
}

impl ScenarioKv {
    async fn turn(&self) {
        if self.hang.on.load(Ordering::SeqCst) {
            self.hang.calls.fetch_add(1, Ordering::SeqCst);
            std::future::pending::<()>().await;
        }
        if !self.yields.load(Ordering::SeqCst) {
            return;
        }
        let mut yielded = false;
        poll_fn(|cx| {
            if yielded {
                Poll::Ready(())
            } else {
                yielded = true;
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        })
        .await;
    }
}

impl Kv for ScenarioKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        self.turn().await;
        self.inner.get(key).await
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        self.turn().await;
        self.inner.get_revision(key).await
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        self.turn().await;
        self.inner.put(key, value).await
    }

    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        self.turn().await;
        self.inner.create(key, value).await
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        self.turn().await;
        self.inner.update(key, value, expected_revision).await
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        self.turn().await;
        self.inner.delete(key).await
    }
}

impl Ambient for ScenarioHost {
    fn now_unix_ms(&self) -> u64 {
        *lock(&self.now_ms)
    }

    fn monotonic_ns(&self) -> u64 {
        let mut now = lock(&self.monotonic_ns);
        *now += 1_000_000;
        *now
    }

    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
        let mut next = lock(&self.next_byte);
        for byte in buf {
            *byte = *next;
            *next = next.wrapping_add(1);
        }
        Ok(())
    }

    fn log(&self, line: &str) {
        lock(&self.lines).push(line.to_owned());
    }

    fn pause(&self, _ns: u64) -> impl Future<Output = ()> + Send {
        std::future::ready(())
    }

    /// The template's `app.toml`, whatever a copy's says, and `secrets`
    /// when the test wants it.
    fn asks_for(&self, capability: Capability) -> bool {
        capability != Capability::Secrets || self.secrets.load(Ordering::SeqCst)
    }
}

// ---------------------------------------------------------------------------
// Requests

/// `GET path` from the console's own page, signed in as `session` when
/// given, with extra headers.
pub(crate) fn get_as(session: Option<&str>, path: &str, headers: &[(&str, &str)]) -> Request<Body> {
    let mut builder = Request::builder()
        .method(Method::GET)
        .uri(path)
        .header("sec-fetch-site", "same-origin");
    if let Some(handle) = session {
        builder = builder.header("cookie", format!("__Host-lf_session={handle}"));
    }
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    builder.body(Body::empty()).unwrap()
}

/// Sends `request` through the whole frame.
pub(crate) fn send_on(host: &Arc<ScenarioHost>, request: Request<Body>) -> Answer {
    block_on(async {
        let response = portal::http::handle(Arc::clone(host), ASSETS, request).await;
        let (parts, body) = response.into_parts();
        let body = to_bytes(body, usize::MAX).await.unwrap().to_vec();
        Answer {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body,
        }
    })
}

/// A write from the console's own page, signed in as `session` when
/// given: `method path` with the CSRF header, a JSON body type, `body`, and
/// `Idempotency-Key: key` when given.
pub(crate) fn write_as(
    method: Method,
    session: Option<&str>,
    path: &str,
    key: Option<&str>,
    body: &Value,
) -> Request<Body> {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("sec-fetch-site", "same-origin")
        .header("x-lf-csrf", "1")
        .header("content-type", "application/json");
    if let Some(handle) = session {
        builder = builder.header("cookie", format!("__Host-lf_session={handle}"));
    }
    if let Some(key) = key {
        builder = builder.header("idempotency-key", key);
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(serde_json::to_vec(body).unwrap())
    };
    builder.body(body).unwrap()
}

/// `GET path` as the default scenario's owner.
pub(crate) fn owner_get(host: &Arc<ScenarioHost>, path: &str) -> Answer {
    send_on(host, get_as(Some(OWNER), path, &[]))
}
