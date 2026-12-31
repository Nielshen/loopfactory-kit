//! The platform clients against the protocol package: the shared golden
//! fixtures (`packages/console-protocol/v1/scenarios/**`), the op table,
//! the constants and `app.toml`, the nested timeouts, the one error
//! mapping, and the module's layering.
//!
//! The package is a dependency of `web/` (`web/package.json`): it is
//! found where an install puts it, `web/node_modules` or a workspace's
//! `node_modules` above, or next to the template in the kit
//! (`packages/console-protocol`). Without it these tests fail: a contract
//! test that cannot find its contract must not pass. `test/copied.sh`
//! runs them in a copy of the template, as a product repo has it.

use std::collections::BTreeMap;
use std::fs;
use std::future::{Future, poll_fn};
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::Poll;
use std::time::Duration;

use axum::http::StatusCode;
use portal::ambient::fake::TestHost;
use portal::http::error::ApiError;
use portal::kit::fake::{FakeBus, FakeConfig, FakeHost, FakeKv, FakeStream, block_on};
use portal::kit::{Bus, Host, KitError};
use portal::platform::delivery::{DeploymentsRequest, ProjectRequest};
use portal::platform::identity::{LoginBeginRequest, LoginCompleteRequest};
use portal::platform::insight::{AlertsRequest, HealthRequest, MonitoringRequest};
use portal::platform::secrets::{ListSecretsRequest, SecretList, SetSecret, SetSecretRequest};
use portal::platform::wire::{
    self, Capability, Check, Empty, Envelope, ErrorCode, OPS, OpKind, OpSpec, OpStatus, Read,
    ReadRequest, parse_reply,
};
use portal::platform::{
    Budget, CAPABILITIES, Caller, Clock, Delivery, HANDLER_BUDGET, Identity, Insight, MIN_CALL,
    Platform, PlatformError, REPLY_WITHIN, Secrets,
};
use portal::settings::asks_for;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

// ---------------------------------------------------------------------------
// The protocol package on disk

/// `v1/` of the protocol package.
fn protocol() -> PathBuf {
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

fn read_json(path: &Path) -> Value {
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn ops_json() -> Value {
    read_json(&protocol().join("ops.v1.json"))
}

/// Every scenario of the catalogue, by its directory.
fn scenarios() -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(protocol().join("scenarios"))
        .unwrap()
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert!(names.len() >= 11, "{names:?}");
    names
}

fn stable_ops() -> impl Iterator<Item = &'static OpSpec> {
    OPS.iter().filter(|spec| spec.status == OpStatus::Stable)
}

/// `<cap>/<op>.json` of an op.
fn op_file(spec: &OpSpec) -> String {
    format!("{}/{}.json", spec.cap.as_str(), spec.op)
}

/// The op's fixture in `scenario`, through `base`; and the scenario's own
/// delay.
fn resolve(scenario: &str, spec: &OpSpec) -> (Value, u64) {
    let dir = protocol().join("scenarios");
    let meta = read_json(&dir.join(scenario).join("scenario.json"));
    let delay = meta["delayMs"].as_u64().unwrap_or(0);
    let mut from = scenario.to_owned();
    loop {
        let file = dir.join(&from).join(op_file(spec));
        if file.is_file() {
            return (read_json(&file), delay);
        }
        let base = read_json(&dir.join(&from).join("scenario.json"));
        from = base["base"]
            .as_str()
            .unwrap_or_else(|| panic!("{scenario}: no fixture for {}", spec.id()))
            .to_owned();
    }
}

fn exchanges(fixture: &Value) -> Vec<Value> {
    fixture["exchanges"].as_array().cloned().unwrap_or_default()
}

fn is_malformed(exchange: &Value) -> bool {
    exchange["malformed"] == json!(true)
}

/// JSON equality with numbers compared by value, so `12` and `12.0` are
/// one number, as they are in JSON.
fn json_eq(a: &Value, b: &Value) -> bool {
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
// Every scenario's requests and replies round-trip through the Rust types

fn round_trip<Req, V>(spec: &OpSpec, request: Option<&Value>, reply: &Value) -> Result<(), String>
where
    Req: Serialize + DeserializeOwned,
    V: Serialize + DeserializeOwned + Check,
{
    if let Some(request) = request {
        let typed: Req =
            serde_json::from_value(request.clone()).map_err(|e| format!("request: {e}"))?;
        let back = serde_json::to_value(&typed).map_err(|e| e.to_string())?;
        if !json_eq(&back, request) {
            return Err(format!("request changed: {back}"));
        }
    }
    let typed: Envelope<V> =
        serde_json::from_value(reply.clone()).map_err(|e| format!("reply: {e}"))?;
    let back = serde_json::to_value(&typed).map_err(|e| e.to_string())?;
    if !json_eq(&back, reply) {
        return Err(format!("reply changed: {back}"));
    }
    let bytes = serde_json::to_vec(reply).map_err(|e| e.to_string())?;
    parse_reply::<V>(spec, &bytes)
        .map(|_| ())
        .map_err(|p| format!("refused: {p}"))
}

fn round_trip_op(spec: &OpSpec, request: Option<&Value>, reply: &Value) -> Result<(), String> {
    use portal::platform::delivery::{Deployments, Notices, Project, Projects};
    use portal::platform::identity::{LoginBegin, LoginComplete, Logout, Session};
    use portal::platform::insight::{Alerts, HealthReport, Monitoring, Tasks};
    match spec.id().as_str() {
        "identity.login.begin" => round_trip::<LoginBeginRequest, LoginBegin>(spec, request, reply),
        "identity.login.complete" => {
            round_trip::<LoginCompleteRequest, LoginComplete>(spec, request, reply)
        }
        "identity.session.get" => round_trip::<Empty, Session>(spec, request, reply),
        "identity.logout" => round_trip::<Empty, Logout>(spec, request, reply),
        "delivery.projects" => round_trip::<ReadRequest, Projects>(spec, request, reply),
        "delivery.project" => round_trip::<ProjectRequest, Project>(spec, request, reply),
        "delivery.deployments" => {
            round_trip::<DeploymentsRequest, Deployments>(spec, request, reply)
        }
        "delivery.notices" => round_trip::<ReadRequest, Notices>(spec, request, reply),
        "insight.monitoring" => round_trip::<MonitoringRequest, Monitoring>(spec, request, reply),
        "insight.alerts" => round_trip::<AlertsRequest, Alerts>(spec, request, reply),
        "insight.tasks" => round_trip::<ReadRequest, Tasks>(spec, request, reply),
        "insight.health" => round_trip::<HealthRequest, HealthReport>(spec, request, reply),
        "secrets.set" => round_trip::<SetSecretRequest, SetSecret>(spec, request, reply),
        "secrets.list" => round_trip::<ListSecretsRequest, SecretList>(spec, request, reply),
        other => Err(format!("no Rust types for {other}")),
    }
}

/// Every exchange of every op file, its own scenario's or inherited,
/// except those marked malformed, which break the protocol on purpose
/// (the walk below checks that the client refuses them).
#[test]
fn every_scenario_reply_round_trips_through_the_rust_wire_types() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for scenario in scenarios() {
        for spec in stable_ops() {
            checked += round_trip_file(&scenario, spec, &mut failures);
        }
    }
    assert_eq!(failures, Vec::<String>::new());
    assert!(checked > 100, "only {checked} exchanges");
}

/// Round-trips the exchanges of `spec`'s own op file in `scenario`, but
/// the malformed ones; adds each failure to `failures`. How many it
/// checked.
fn round_trip_file(scenario: &str, spec: &OpSpec, failures: &mut Vec<String>) -> usize {
    let file = protocol()
        .join("scenarios")
        .join(scenario)
        .join(op_file(spec));
    if !file.is_file() {
        return 0;
    }
    let mut checked = 0;
    for (i, exchange) in exchanges(&read_json(&file)).iter().enumerate() {
        if is_malformed(exchange) {
            continue;
        }
        let request = exchange.get("request");
        if let Err(why) = round_trip_op(spec, request, &exchange["reply"]) {
            failures.push(format!(
                "{scenario}/{} exchanges[{i}]: {why}",
                op_file(spec)
            ));
        }
        checked += 1;
    }
    checked
}

// ---------------------------------------------------------------------------
// The contract: op table, constants, app.toml

#[test]
fn the_op_list_equals_ops_v1_json() {
    let file = ops_json();
    let ops = file["ops"].as_array().unwrap();
    let ours: Vec<Value> = OPS
        .iter()
        .map(|spec| {
            json!({
                "id": spec.id(),
                "cap": spec.cap.as_str(),
                "op": spec.op,
                "kind": spec.kind.as_str(),
                "status": spec.status.as_str(),
                "session": spec.session,
                "ifRev": spec.if_rev,
                "paged": spec.paged,
                "request": spec.request,
                "value": spec.value,
            })
        })
        .collect();
    let theirs: Vec<Value> = ops
        .iter()
        .map(|op| {
            let mut op = op.clone();
            op.as_object_mut().unwrap().remove("summary");
            op
        })
        .collect();
    assert_eq!(ours, theirs);
}

#[test]
fn the_constants_equal_ops_v1_json() {
    let file = ops_json();
    assert_eq!(file["protocol"], json!(wire::PROTOCOL));
    assert_eq!(file["replyWithinMs"], json!(wire::REPLY_WITHIN_MS));
    assert_eq!(REPLY_WITHIN, Duration::from_millis(2500));
    assert_eq!(
        file["page"]["defaultLimit"],
        json!(wire::PAGE_DEFAULT_LIMIT)
    );
    assert_eq!(file["page"]["maxLimit"], json!(wire::PAGE_MAX_LIMIT));
    assert_eq!(file["headers"]["session"], json!(wire::HEADER_SESSION));
    assert_eq!(file["headers"]["requestId"], json!(wire::HEADER_REQUEST_ID));
    assert_eq!(
        file["headers"]["userInitiated"],
        json!(wire::HEADER_USER_INITIATED)
    );
    let caps: Vec<&str> = Capability::ALL.iter().map(|c| c.as_str()).collect();
    assert_eq!(file["capabilities"], json!(caps));

    let errors: Vec<Value> = ErrorCode::ALL
        .iter()
        .map(|code| json!({ "code": code.as_str(), "httpStatus": code.status() }))
        .collect();
    assert_eq!(file["errors"], json!(errors));
    for code in ErrorCode::ALL {
        assert_eq!(serde_json::to_value(code).unwrap(), json!(code.as_str()));
    }

    // The subject template, filled in the way the client fills it.
    let local = file["subjects"]["local"].as_str().unwrap();
    for spec in &OPS {
        let expected = local
            .replace("<cap>", spec.cap.as_str())
            .replace("<op>", spec.op);
        assert_eq!(spec.subject(), expected);
    }
}

/// The capabilities `app.toml` asks for under `[capabilities] platform`.
fn app_toml_platform() -> Vec<String> {
    let text = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("app.toml")).unwrap();
    let section: Vec<&str> = text
        .lines()
        .skip_while(|line| line.trim() != "[capabilities]")
        .skip(1)
        .take_while(|line| !line.trim_start().starts_with('['))
        .collect();
    let line = section
        .iter()
        .find_map(|line| line.trim().strip_prefix("platform"))
        .expect("app.toml has no [capabilities] platform");
    let list = line.split('#').next().unwrap_or_default();
    list.split('"')
        .skip(1)
        .step_by(2)
        .map(str::to_owned)
        .collect()
}

/// `app.toml` may add `secrets` at the end, and the server reads the word
/// from the same line.
#[test]
fn app_toml_matches_the_constants() {
    let mut ours: Vec<String> = CAPABILITIES.iter().map(|c| c.as_str().to_owned()).collect();
    if asks_for(Capability::Secrets) {
        ours.push("secrets".to_owned());
    }
    assert_eq!(app_toml_platform(), ours);
}

// ---------------------------------------------------------------------------
// A bus that answers like the protocol package's fake capabilities

/// The fake's clock: moved only by the bus, by each answer's delay.
#[derive(Debug, Default, Clone)]
struct TestClock(Arc<Mutex<u64>>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl TestClock {
    fn now(&self) -> u64 {
        *lock(&self.0)
    }

    fn advance(&self, by: Duration) {
        *lock(&self.0) += u64::try_from(by.as_nanos()).unwrap();
    }
}

/// One call the scenario bus saw.
#[derive(Debug, Clone, PartialEq, Eq)]
struct SeenCall {
    subject: String,
    headers: Vec<(String, String)>,
    timeout: Duration,
}

/// Answers each call from a scenario as `answer()` in the package does:
/// a fault, the first exchange whose session and request match, or
/// `not-found`. A delay at or above the call's timeout is a timeout.
#[derive(Debug)]
struct ScenarioBus {
    scenario: String,
    clock: TestClock,
    calls: Mutex<Vec<SeenCall>>,
}

/// The op id of a subject `lf.cap.<cap>.v1.<op>`.
fn op_of(subject: &str) -> &'static OpSpec {
    OPS.iter()
        .find(|spec| spec.subject() == subject)
        .unwrap_or_else(|| panic!("no op on {subject}"))
}

/// The index of the first exchange that answers a call.
fn matching(exchanges: &[Value], session: Option<&str>, request: &Value) -> Option<usize> {
    exchanges.iter().position(|exchange| {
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

impl Bus for ScenarioBus {
    async fn request_with_headers(
        &self,
        subject: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        lock(&self.calls).push(SeenCall {
            subject: subject.to_owned(),
            headers: headers
                .iter()
                .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
                .collect(),
            timeout,
        });
        // Let a joined call start too before this one answers, as two
        // calls in flight on the host would.
        yield_once().await;
        let spec = op_of(subject);
        let (fixture, scenario_delay) = resolve(&self.scenario, spec);
        match fixture["fault"].as_str() {
            Some("timeout") => {
                self.clock.advance(timeout);
                return Err(KitError::Timeout);
            }
            Some("no-responders") => return Err(KitError::NoResponders),
            _ => {}
        }
        let delay =
            Duration::from_millis(scenario_delay + fixture["delayMs"].as_u64().unwrap_or(0));
        if delay >= timeout {
            self.clock.advance(timeout);
            return Err(KitError::Timeout);
        }
        self.clock.advance(delay);

        let session = headers
            .iter()
            .find(|(name, _)| *name == wire::HEADER_SESSION)
            .map(|(_, value)| *value);
        let request: Value = serde_json::from_slice(&body).unwrap();
        let exchanges = exchanges(&fixture);
        let Some(i) = matching(&exchanges, session, &request) else {
            return Ok(
                br#"{"error":{"code":"not-found","message":"no exchange matches"}}"#.to_vec(),
            );
        };
        let exchange = &exchanges[i];
        if let Some(raw) = exchange["raw"].as_str() {
            return Ok(raw.as_bytes().to_vec());
        }
        let reply = &exchange["reply"];
        let if_rev = request.get("ifRev");
        if if_rev.is_some() && reply.get("value").is_some() && reply.get("rev") == if_rev {
            return Ok(serde_json::to_vec(&json!({ "rev": if_rev, "notModified": true })).unwrap());
        }
        Ok(serde_json::to_vec(reply).unwrap())
    }
}

/// Pending once, then ready.
async fn yield_once() {
    let mut yielded = false;
    poll_fn(|_| {
        if yielded {
            Poll::Ready(())
        } else {
            yielded = true;
            Poll::Pending
        }
    })
    .await;
}

/// A host whose bus is a scenario, with a clock the bus moves.
#[derive(Debug)]
struct ScenarioHost {
    kit: FakeHost,
    bus: ScenarioBus,
    clock: TestClock,
}

impl ScenarioHost {
    fn new(scenario: &str) -> Self {
        let clock = TestClock::default();
        Self {
            kit: FakeHost::new(),
            bus: ScenarioBus {
                scenario: scenario.to_owned(),
                clock: clock.clone(),
                calls: Mutex::default(),
            },
            clock,
        }
    }

    fn calls(&self) -> Vec<SeenCall> {
        lock(&self.bus.calls).clone()
    }
}

impl Host for ScenarioHost {
    type Config = FakeConfig;
    type Bus = ScenarioBus;
    type Kv = FakeKv;
    type Stream = FakeStream;

    fn config(&self) -> &FakeConfig {
        Host::config(&self.kit)
    }

    fn bus(&self) -> &ScenarioBus {
        &self.bus
    }

    fn kv(&self, name: &str) -> FakeKv {
        Host::kv(&self.kit, name)
    }

    fn stream(&self, name: &str) -> FakeStream {
        Host::stream(&self.kit, name)
    }
}

impl Clock for ScenarioHost {
    fn monotonic_ns(&self) -> u64 {
        self.clock.now()
    }
}

const ANYONE: &str = "fx-walk-anyone-0001";

fn caller(session: Option<&str>) -> Caller {
    Caller {
        session: session.map(str::to_owned),
        request_id: "fx-request-1".to_owned(),
        user_initiated: false,
    }
}

fn platform_for(host: &Arc<ScenarioHost>, session: Option<&str>) -> Platform<ScenarioHost> {
    let budget = Budget::handler(host.clock.now());
    Platform::new(Arc::clone(host), caller(session), budget)
}

fn value_of<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap()
}

fn read_value<T: Serialize>(read: Read<T>) -> Value {
    match read {
        Read::Fresh { rev, value } => json!({ "rev": rev, "value": value_of(&value) }),
        Read::NotModified { rev } => json!({ "rev": rev, "notModified": true }),
    }
}

fn typed<T: DeserializeOwned>(request: &Value) -> T {
    serde_json::from_value(request.clone()).unwrap_or_else(|e| panic!("{request}: {e}"))
}

/// Calls the op `id` through its client trait; the answer as JSON in the
/// envelope's shape for a read, the bare value otherwise.
#[expect(
    clippy::panic_in_result_fn,
    reason = "an op without a client is a broken test, not an error the walk compares"
)]
fn call_op<H: Host + Clock>(
    platform: &Platform<H>,
    id: &str,
    request: &Value,
) -> Result<Value, PlatformError> {
    let p = platform;
    Ok(match id {
        "identity.login.begin" => value_of(&block_on(p.login_begin(&typed(request)))?),
        "identity.login.complete" => value_of(&block_on(p.login_complete(&typed(request)))?),
        "identity.session.get" => value_of(&block_on(p.session_get())?),
        "identity.logout" => value_of(&block_on(p.logout())?),
        "delivery.projects" => read_value(block_on(p.projects(&typed(request)))?),
        "delivery.project" => read_value(block_on(p.project(&typed(request)))?),
        "delivery.deployments" => read_value(block_on(p.deployments(&typed(request)))?),
        "delivery.notices" => read_value(block_on(p.notices(&typed(request)))?),
        "insight.monitoring" => read_value(block_on(p.monitoring(&typed(request)))?),
        "insight.alerts" => read_value(block_on(p.alerts(&typed(request)))?),
        "insight.tasks" => read_value(block_on(p.tasks(&typed(request)))?),
        "insight.health" => read_value(block_on(p.health(&typed(request)))?),
        "secrets.set" => value_of(&block_on(p.set_secret(&typed(request)))?),
        "secrets.list" => read_value(block_on(p.list_secrets(&typed(request)))?),
        other => panic!("no client for {other}"),
    })
}

/// A request that matches no exchange with a `request` of its own, for an
/// exchange that has none.
fn any_request(spec: &OpSpec) -> Value {
    match spec.id().as_str() {
        "identity.login.begin" => json!({ "returnTo": "/" }),
        "identity.login.complete" => {
            json!({ "loginId": "fx-login-walk", "code": "fx-code-walk", "state": "fx-state-walk" })
        }
        "delivery.project" => json!({ "project": "fx-walk-unknown" }),
        "insight.monitoring" => {
            json!({ "project": "fx-walk-unknown", "env": "prod", "range": "1h" })
        }
        "secrets.set" => secret_request("example value of the walk"),
        "secrets.list" => json!({ "project": "fx-walk-unknown", "env": "prod" }),
        _ => json!({}),
    }
}

/// A request that sets `value` as an app's first `walk-key`.
fn secret_request(value: &str) -> Value {
    json!({
        "project": "fx-walk-unknown", "env": "prod", "name": "walk-key", "version": 0, "value": value
    })
}

/// What the client must make of an exchange's reply.
fn expected(spec: &OpSpec, exchange: &Value) -> Result<Value, String> {
    if is_malformed(exchange) {
        return Err("malformed".to_owned());
    }
    let reply = &exchange["reply"];
    if let Some(code) = reply["error"]["code"].as_str() {
        return Err(code.to_owned());
    }
    Ok(if spec.kind == OpKind::Read {
        reply.clone()
    } else {
        reply["value"].clone()
    })
}

fn outcome(result: &Result<Value, PlatformError>) -> Result<Value, String> {
    match result {
        Ok(value) => Ok(value.clone()),
        Err(PlatformError::Malformed(_)) => Err("malformed".to_owned()),
        Err(PlatformError::Refused { code, .. }) => Err(code.as_str().to_owned()),
        Err(other) => Err(format!("{other}")),
    }
}

/// The shared golden-fixture walk: every exchange of every op of every
/// scenario, resolved through `base`, reached through its client. A value
/// comes back unchanged, a refusal as its code, a malformed reply as
/// `Malformed`, a fault as a timeout or unavailable.
#[test]
fn every_scenario_exchange_reaches_the_client_as_documented() {
    let mut failures = Vec::new();
    let mut walked = 0;
    for scenario in scenarios() {
        for spec in stable_ops() {
            walked += walk_op(&scenario, spec, &mut failures);
        }
    }
    assert_eq!(failures, Vec::<String>::new());
    assert!(walked > 150, "only {walked} exchanges walked");
}

/// Walks the fault of `spec` in `scenario`, or each of its exchanges,
/// through the client; adds what differs from the documented outcome to
/// `failures`. How many it walked.
fn walk_op(scenario: &str, spec: &OpSpec, failures: &mut Vec<String>) -> usize {
    let (fixture, _) = resolve(scenario, spec);
    let host = Arc::new(ScenarioHost::new(scenario));
    if let Some(fault) = fixture["fault"].as_str() {
        let session = spec.session.then_some(ANYONE);
        let result = call_op(
            &platform_for(&host, session),
            &spec.id(),
            &any_request(spec),
        );
        let want = if fault == "timeout" {
            PlatformError::Timeout
        } else {
            PlatformError::Absent
        };
        if result != Err(want) {
            failures.push(format!("{scenario} {}: {fault} gave {result:?}", spec.id()));
        }
        return 1;
    }
    let all = exchanges(&fixture);
    let mut walked = 0;
    for (i, exchange) in all.iter().enumerate() {
        let session = spec
            .session
            .then(|| exchange["session"].as_str().unwrap_or(ANYONE));
        let request = exchange
            .get("request")
            .cloned()
            .unwrap_or_else(|| any_request(spec));
        let at = format!("{scenario} {} exchanges[{i}]", spec.id());
        if matching(&all, session, &request) != Some(i) {
            failures.push(format!("{at}: not reachable"));
            continue;
        }
        let got = outcome(&call_op(
            &platform_for(&host, session),
            &spec.id(),
            &request,
        ));
        let want = expected(spec, exchange);
        let same = match (&got, &want) {
            (Ok(a), Ok(b)) => json_eq(a, b),
            (a, b) => a == b,
        };
        if !same {
            failures.push(format!("{at}: got {got:?}, want {want:?}"));
        }
        walked += 1;
    }
    walked
}

/// The problem `parse_reply` finds in a reply of `spec`, if any.
fn refusal(spec: &OpSpec, bytes: &[u8]) -> Option<String> {
    use portal::platform::delivery::{Deployments, Notices, Project, Projects};
    use portal::platform::identity::{LoginBegin, LoginComplete, Logout, Session};
    use portal::platform::insight::{Alerts, HealthReport, Monitoring, Tasks};
    fn problem<V: DeserializeOwned + Check>(spec: &OpSpec, bytes: &[u8]) -> Option<String> {
        parse_reply::<V>(spec, bytes).err().map(|p| p.0)
    }
    match spec.id().as_str() {
        "identity.login.begin" => problem::<LoginBegin>(spec, bytes),
        "identity.login.complete" => problem::<LoginComplete>(spec, bytes),
        "identity.session.get" => problem::<Session>(spec, bytes),
        "identity.logout" => problem::<Logout>(spec, bytes),
        "delivery.projects" => problem::<Projects>(spec, bytes),
        "delivery.project" => problem::<Project>(spec, bytes),
        "delivery.deployments" => problem::<Deployments>(spec, bytes),
        "delivery.notices" => problem::<Notices>(spec, bytes),
        "insight.monitoring" => problem::<Monitoring>(spec, bytes),
        "insight.alerts" => problem::<Alerts>(spec, bytes),
        "insight.tasks" => problem::<Tasks>(spec, bytes),
        "insight.health" => problem::<HealthReport>(spec, bytes),
        "secrets.set" => problem::<SetSecret>(spec, bytes),
        "secrets.list" => problem::<SecretList>(spec, bytes),
        other => panic!("no Rust types for {other}"),
    }
}

/// The ops whose malformed reply serde's shape check refuses, before any
/// rule of the client: a wrong type, an unknown enum value, or bytes that
/// are not JSON. serde names no path, so these come back with the path
/// `""`. Every other malformed reply must be refused at one of its
/// `expectProblems` paths, so a URL, handle or envelope rule cannot pass
/// by an incidental shape error.
const REFUSED_BY_SHAPE: &[(&str, &str)] = &[
    ("delivery.deployments", "an integer id"),
    ("delivery.notices", "not JSON"),
    ("delivery.project", "rev is a number"),
    ("delivery.projects", "an unknown health"),
    ("identity.session.get", "an unknown role, pollMs a string"),
    ("insight.monitoring", "a value as a string"),
    ("insight.tasks", "an unknown error code"),
    ("secrets.list", "a version as text"),
];

/// Every malformed exchange is refused by the client, raw bytes included,
/// so none of the catalogue's broken replies reaches a handler; and for
/// the reason the exchange names.
#[test]
fn every_malformed_exchange_is_refused_for_its_reason() {
    let host = Arc::new(ScenarioHost::new("malformed"));
    let mut refused = 0;
    for spec in stable_ops() {
        let (fixture, _) = resolve("malformed", spec);
        for exchange in exchanges(&fixture).iter().filter(|e| is_malformed(e)) {
            let session = spec
                .session
                .then(|| exchange["session"].as_str().unwrap_or(ANYONE));
            let request = exchange
                .get("request")
                .cloned()
                .unwrap_or_else(|| any_request(spec));
            let result = call_op(&platform_for(&host, session), &spec.id(), &request);
            assert!(
                matches!(result, Err(PlatformError::Malformed(_))),
                "{}: {result:?}",
                spec.id()
            );

            let bytes = match exchange["raw"].as_str() {
                Some(raw) => raw.as_bytes().to_vec(),
                None => serde_json::to_vec(&exchange["reply"]).unwrap(),
            };
            let problem = refusal(spec, &bytes).expect("refused");
            let path = problem.split_once(": ").map_or("", |(path, _)| path);
            let expected: Vec<&str> = exchange["expectProblems"]
                .as_array()
                .map_or_default(|list| list.iter().filter_map(Value::as_str).collect());
            if REFUSED_BY_SHAPE.iter().any(|(id, _)| *id == spec.id()) {
                assert_eq!(path, "", "{}: {problem}", spec.id());
            } else {
                assert!(
                    expected.contains(&path),
                    "{}: {problem}, want one of {expected:?}",
                    spec.id()
                );
            }
            refused += 1;
        }
    }
    assert_eq!(
        refused,
        stable_ops().count(),
        "one malformed exchange per op"
    );
}

#[test]
fn a_current_if_rev_answers_not_modified() {
    let host = Arc::new(ScenarioHost::new("default"));
    let platform = platform_for(&host, Some("fx-default-owner-0001"));
    let Read::Fresh { rev, .. } = block_on(platform.projects(&ReadRequest::default())).unwrap()
    else {
        panic!("expected a value");
    };
    let again = block_on(platform.projects(&ReadRequest {
        if_rev: Some(rev.clone()),
    }))
    .unwrap();
    assert_eq!(again, Read::NotModified { rev: rev.clone() });
    assert_eq!(again.rev(), rev);

    let other = block_on(platform.projects(&ReadRequest {
        if_rev: Some("fx-older".into()),
    }))
    .unwrap();
    assert!(matches!(other, Read::Fresh { .. }), "{other:?}");
}

// ---------------------------------------------------------------------------
// Nested timeouts

fn timeouts(host: &ScenarioHost) -> Vec<Duration> {
    host.calls().into_iter().map(|c| c.timeout).collect()
}

/// In `slow` every answer takes 2 s: three calls in a row fit the 8 s
/// budget, the fourth gets only the 2 s left and times out, and a fifth
/// is not sent at all.
#[test]
fn calls_in_a_row_share_the_handler_budget() {
    let host = Arc::new(ScenarioHost::new("slow"));
    let platform = platform_for(&host, Some("fx-default-owner-0001"));
    for _ in 0..3 {
        block_on(platform.notices(&ReadRequest::default())).unwrap();
    }
    assert_eq!(
        block_on(platform.notices(&ReadRequest::default())),
        Err(PlatformError::Timeout)
    );
    assert_eq!(
        block_on(platform.notices(&ReadRequest::default())),
        Err(PlatformError::Timeout)
    );
    let second = Duration::from_secs(2);
    assert_eq!(
        timeouts(&host),
        [REPLY_WITHIN, REPLY_WITHIN, REPLY_WITHIN, second]
    );
    assert_eq!(host.clock.now(), 8_000_000_000);
}

/// Polls both futures until both are ready.
async fn join<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
    let (mut a, mut b) = (pin!(a), pin!(b));
    let (mut ra, mut rb) = (None, None);
    poll_fn(|cx| {
        if ra.is_none()
            && let Poll::Ready(out) = a.as_mut().poll(cx)
        {
            ra = Some(out);
        }
        if rb.is_none()
            && let Poll::Ready(out) = b.as_mut().poll(cx)
        {
            rb = Some(out);
        }
        match (ra.take(), rb.take()) {
            (Some(x), Some(y)) => Poll::Ready((x, y)),
            (x, y) => {
                ra = x;
                rb = y;
                Poll::Pending
            }
        }
    })
    .await
}

/// Joined calls each get the call timeout, cut to what the budget has
/// left; one capability timing out does not take the other down.
#[test]
fn joined_calls_share_the_budget_and_fail_alone() {
    let host = Arc::new(ScenarioHost::new("degraded-insight"));
    let session = Some("fx-default-owner-0001");
    let budget = Budget::handler(host.clock.now());
    host.clock.advance(Duration::from_millis(6600));
    let platform = Platform::new(Arc::clone(&host), caller(session), budget);
    let (alerts, projects) = block_on(join(
        platform.alerts(&AlertsRequest::default()),
        platform.projects(&ReadRequest::default()),
    ));
    assert_eq!(alerts, Err(PlatformError::Timeout));
    assert!(matches!(projects, Ok(Read::Fresh { .. })), "{projects:?}");
    let left = Duration::from_millis(1400);
    assert_eq!(timeouts(&host), [left, left]);
}

#[test]
fn a_call_with_too_little_time_left_is_not_sent() {
    let host = Arc::new(ScenarioHost::new("default"));
    let budget = Budget::handler(0);
    host.clock
        .advance(HANDLER_BUDGET.checked_sub(MIN_CALL).unwrap() + Duration::from_nanos(1));
    let platform = Platform::new(Arc::clone(&host), caller(Some(ANYONE)), budget);
    assert_eq!(
        block_on(platform.notices(&ReadRequest::default())),
        Err(PlatformError::Timeout)
    );
    assert_eq!(host.calls(), []);
}

#[test]
fn the_budget_nests_under_the_browser_and_the_host() {
    // The browser's timeout is 10 s; the host's response timeout at least 15 s.
    assert!(HANDLER_BUDGET < Duration::from_secs(10));
    assert!(REPLY_WITHIN * 3 <= HANDLER_BUDGET);
    assert_eq!(Budget::handler(5).remaining(5), HANDLER_BUDGET);
    assert_eq!(Budget::handler(5).remaining(u64::MAX), Duration::ZERO);
    assert_eq!(
        Budget::starting(0, Duration::from_secs(1)).call_timeout(0),
        Some(Duration::from_secs(1))
    );
}

// ---------------------------------------------------------------------------
// Headers

fn session_reply() -> Vec<u8> {
    let (fixture, _) = resolve("default", &wire::IDENTITY_SESSION_GET);
    serde_json::to_vec(&exchanges(&fixture)[0]["reply"]).unwrap()
}

fn test_host(bus: FakeBus) -> Arc<TestHost> {
    Arc::new(TestHost::new(FakeHost::new().with_bus(bus)))
}

fn headers_of(host: &TestHost) -> Vec<Vec<(String, String)>> {
    host.bus().calls().into_iter().map(|c| c.headers).collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
        .collect()
}

#[test]
fn every_call_carries_the_request_id_and_a_session_op_the_handle() {
    let reply = session_reply();
    let bus = FakeBus::default()
        .on(&wire::IDENTITY_SESSION_GET.subject(), move |_| {
            Ok(reply.clone())
        })
        .fail(
            &wire::IDENTITY_LOGIN_BEGIN.subject(),
            KitError::NoResponders,
        );
    let host = test_host(bus);
    let caller = Caller {
        session: Some("fx-default-owner-0001".into()),
        request_id: "req-7".into(),
        user_initiated: true,
    };
    let platform = Platform::new(Arc::clone(&host), caller, Budget::handler(0));
    block_on(platform.session_get()).unwrap();
    let begin = LoginBeginRequest {
        return_to: "/".into(),
    };
    assert!(block_on(platform.login_begin(&begin)).is_err());

    assert_eq!(
        headers_of(&host),
        [
            pairs(&[
                ("Lf-Request-Id", "req-7"),
                ("Lf-Session", "fx-default-owner-0001"),
                ("Lf-User-Initiated", "1"),
            ]),
            // A login op carries no session, even when the caller has one.
            pairs(&[("Lf-Request-Id", "req-7"), ("Lf-User-Initiated", "1")]),
        ]
    );
    let calls = host.bus().calls();
    assert_eq!(calls[0].subject, "lf.cap.identity.v1.session.get");
    assert_eq!(calls[0].body, b"{}");
    assert_eq!(calls[1].body, br#"{"returnTo":"/"}"#);
}

#[test]
fn a_missing_or_forged_handle_is_refused_without_a_call() {
    let host = test_host(FakeBus::default());
    for session in [
        None,
        Some("short"),
        Some("fx-default-owner-0001\r\nX-Evil: 1"),
    ] {
        let platform = Platform::new(Arc::clone(&host), caller(session), Budget::handler(0));
        let error = block_on(platform.session_get()).unwrap_err();
        assert_eq!(error.code(), ErrorCode::Unauthenticated, "{session:?}");
        assert_eq!(error.status(), 401);
    }
    assert_eq!(host.bus().calls(), []);
}

#[test]
fn the_handle_never_shows_in_debug_output() {
    let shown = format!("{:?}", caller(Some("fx-default-owner-0001")));
    assert!(!shown.contains("fx-default-owner-0001"), "{shown}");
}

// ---------------------------------------------------------------------------
// The one error mapping

fn api(error: &PlatformError) -> (StatusCode, &'static str) {
    let api = ApiError::from(error);
    (api.status(), api.code().as_str())
}

fn platform_on(bus: FakeBus) -> Platform<TestHost> {
    Platform::new(test_host(bus), caller(Some(ANYONE)), Budget::handler(0))
}

fn notices_with(bus: FakeBus) -> PlatformError {
    block_on(platform_on(bus).notices(&ReadRequest::default())).unwrap_err()
}

#[test]
fn bus_failures_map_to_the_documented_status() {
    let subject = wire::DELIVERY_NOTICES.subject();
    let cases = [
        (KitError::Timeout, StatusCode::GATEWAY_TIMEOUT, "timeout"),
        (
            KitError::NoResponders,
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
        ),
        (
            KitError::Unavailable("disconnected".into()),
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
        ),
        (
            KitError::Denied("subject".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
        ),
    ];
    for (kit, status, code) in cases {
        let error = notices_with(FakeBus::default().fail(&subject, kit.clone()));
        assert_eq!(api(&error), (status, code), "{kit:?}");
    }
}

#[test]
fn a_malformed_reply_is_502_unavailable() {
    let subject = wire::DELIVERY_NOTICES.subject();
    for body in [
        b"not json".to_vec(),
        br#"{"value":{"items":[]}}"#.to_vec(),
        br#"{"rev":"1","value":{"items":[]},"error":{"code":"internal","message":"x"}}"#.to_vec(),
    ] {
        let reply = body.clone();
        let error = notices_with(FakeBus::default().on(&subject, move |_| Ok(reply.clone())));
        assert!(matches!(error, PlatformError::Malformed(_)), "{error:?}");
        assert_eq!(api(&error), (StatusCode::BAD_GATEWAY, "unavailable"));
    }
}

#[test]
fn a_capability_error_maps_to_its_code_and_status_with_the_portals_message() {
    let subject = wire::DELIVERY_NOTICES.subject();
    for code in ErrorCode::ALL {
        let reply = serde_json::to_vec(&json!({
            "error": { "code": code.as_str(), "message": "backend db-7 down", "retryAfterMs": 1000 }
        }))
        .unwrap();
        let error = notices_with(FakeBus::default().on(&subject, move |_| Ok(reply.clone())));
        assert_eq!(error.code(), code);
        let api_error = ApiError::from(&error);
        assert_eq!(api_error.status().as_u16(), code.status());
        assert_eq!(api_error.code().as_str(), code.as_str());
        let body = String::from_utf8(api_error.envelope("r1")).unwrap();
        assert!(!body.contains("db-7"), "{body}");
    }
}

// ---------------------------------------------------------------------------
// A secret's value is passed on and kept nowhere

const SECRET: &str = "example-value-4242";

/// Sets [`SECRET`] on a bus that answers `reply`; what comes back, and the
/// bodies the bus saw.
fn set_with(reply: Result<Value, KitError>) -> (Result<SetSecret, PlatformError>, Vec<Value>) {
    let subject = wire::SECRETS_SET.subject();
    let bus = match reply {
        Ok(reply) => FakeBus::default().on(&subject, move |_| Ok(reply.to_string().into_bytes())),
        Err(error) => FakeBus::default().fail(&subject, error),
    };
    let host = test_host(bus);
    let platform = Platform::new(Arc::clone(&host), caller(Some(ANYONE)), Budget::handler(0));
    let result = block_on(platform.set_secret(&typed(&secret_request(SECRET))));
    let bodies = host.bus().calls();
    let bodies = bodies
        .iter()
        .map(|call| serde_json::from_slice(&call.body).unwrap())
        .collect();
    (result, bodies)
}

#[test]
fn a_secret_goes_out_once_as_it_is_and_only_its_version_comes_back() {
    let (result, bodies) = set_with(Ok(json!({ "value": { "version": 1, "value": SECRET } })));
    let set = result.unwrap();
    assert_eq!(set, SetSecret { version: 1 });
    assert!(!value_of(&set).to_string().contains(SECRET));
    assert_eq!(bodies, [secret_request(SECRET)]);

    let shown = format!("{:?}", typed::<SetSecretRequest>(&secret_request(SECRET)));
    assert!(
        shown.contains("walk-key") && !shown.contains(SECRET),
        "{shown}"
    );
}

/// Whatever the capability writes, a failure repeats none of it, and the
/// call is not sent a second time: the value may be set.
#[test]
fn a_failed_set_is_not_repeated_and_says_nothing_of_the_value() {
    let refusal = |code: &str| json!({ "error": { "code": code, "message": SECRET, "fields": { "value": SECRET }, "retryAfterMs": 1000 } });
    let mut replies = vec![
        (Ok(json!({ "value": SECRET })), ErrorCode::Unavailable),
        (
            Ok(json!({ "value": { "version": SECRET } })),
            ErrorCode::Unavailable,
        ),
        (
            Ok(json!({ "value": { "version": 0 } })),
            ErrorCode::Unavailable,
        ),
        (Ok(json!(SECRET)), ErrorCode::Unavailable),
        (Err(KitError::Timeout), ErrorCode::Timeout),
        (Err(KitError::NoResponders), ErrorCode::Unavailable),
    ];
    replies.extend(ErrorCode::ALL.map(|code| (Ok(refusal(code.as_str())), code)));
    for (reply, code) in replies {
        let (result, bodies) = set_with(reply);
        let error = result.unwrap_err();
        assert_eq!(error.code(), code);
        let shown = format!("{error} {error:?}");
        assert!(!shown.contains(SECRET), "{shown}");
        assert_eq!(bodies.len(), 1, "{shown}");
        if let PlatformError::Refused { retry_after_ms, .. } = error {
            assert_eq!(retry_after_ms, Some(1000));
        }
    }
}

// ---------------------------------------------------------------------------
// Layering

/// `src/platform/` names only the kit, serde and `std`: never `axum`, the
/// API types, the host or another module of the server. A lexical
/// check on the code without its comments, until the module is a crate
/// and Cargo checks it.
#[test]
fn the_platform_module_stays_within_its_layer() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/platform");
    let refused = [
        "axum",
        "portal_api",
        "async_nats",
        "tokio",
        "hyper",
        "tower_service",
        "crate::http",
        "crate::host",
        "crate::ambient",
        "crate::log",
        "crate::settings",
        "crate::assets",
        "std::env",
        "Instant::now",
        "SystemTime",
    ];
    let mut offenders = BTreeMap::new();
    let mut files = 0;
    let mut pending = vec![dir.clone()];
    while let Some(path) = pending.pop() {
        if path.is_dir() {
            pending.extend(fs::read_dir(&path).unwrap().map(|e| e.unwrap().path()));
            continue;
        }
        let text = fs::read_to_string(&path).unwrap();
        // Comment lines go; a line of code is checked whole, so a `//`
        // in a string (`https://`) hides nothing after it.
        let code: String = text
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for word in refused.iter().filter(|w| code.contains(**w)) {
            let name = path.strip_prefix(&dir).unwrap().display().to_string();
            offenders.insert(name, *word);
        }
        files += 1;
    }
    assert_eq!(files, 7);
    assert_eq!(offenders, BTreeMap::new());
}
