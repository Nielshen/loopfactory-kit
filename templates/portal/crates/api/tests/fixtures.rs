//! The golden fixtures of `/api/v1`, scenario `default`: the contract
//! between the routes, the UI and its guards.
//!
//! Every fixture parses into its Rust type and serialises back to the same
//! JSON, so a field the type drops or renames is red without refusing
//! unknown fields at run time. Request fixtures also pass validation, and
//! the inputs refuse what the rules exclude.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "test helpers: a panic is a failing test"
)]

use std::fs;
use std::path::{Path, PathBuf};

use garde::Validate;
use portal_api::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/api/v1/default")
}

fn read(name: &str) -> Value {
    let path = fixture_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// Parses the fixture as `T`, serialises it back and compares.
fn round_trip<T: Serialize + DeserializeOwned>(name: &str) -> T {
    let wire = read(name);
    let value: T =
        serde_json::from_value(wire.clone()).unwrap_or_else(|err| panic!("{name}: {err}"));
    let back = serde_json::to_value(&value).unwrap();
    if let Some(path) = difference(&wire, &back, String::new()) {
        panic!("{name}: serialising back differs at {path}");
    }
    value
}

/// The first path where two JSON values differ. Numbers compare by value:
/// JSON has one number type, and `10` read into an `f64` comes back as
/// `10.0`.
fn difference(a: &Value, b: &Value, at: String) -> Option<String> {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64() != y.as_f64()).then_some(at),
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Some(at);
            }
            x.iter()
                .zip(y)
                .enumerate()
                .find_map(|(i, (x, y))| difference(x, y, format!("{at}[{i}]")))
        }
        (Value::Object(x), Value::Object(y)) => {
            if x.keys().ne(y.keys()) {
                return Some(format!("{at} (keys)"));
            }
            x.iter()
                .find_map(|(key, x)| difference(x, &y[key], format!("{at}.{key}")))
        }
        _ => (a != b).then_some(at),
    }
}

/// Reads one fixture by name and panics on a mismatch.
type Check = fn(&str);

/// Every fixture by name, with the check that reads it. A new fixture
/// without a row here fails `every_fixture_has_a_type`.
const FIXTURES: &[(&str, Check)] = &[
    ("session.json", |n| drop(round_trip::<Session>(n))),
    ("pulse.json", |n| drop(round_trip::<Pulse>(n))),
    ("glance.json", |n| drop(round_trip::<Glance>(n))),
    ("offen.json", |n| drop(round_trip::<OffenPage>(n))),
    ("offen.action.request.json", |n| {
        valid(round_trip::<OffenActionRequest>(n), n);
    }),
    ("offen.action.json", |n| {
        drop(round_trip::<OffenActionAccepted>(n));
    }),
    ("offen.undo.json", |n| {
        drop(round_trip::<OffenActionAccepted>(n));
    }),
    ("chat.channels.json", |n| drop(round_trip::<ChannelList>(n))),
    ("chat.messages.json", |n| drop(round_trip::<MessagePage>(n))),
    ("chat.send.request.json", |n| {
        valid(round_trip::<SendMessageRequest>(n), n);
    }),
    ("chat.send.json", |n| drop(round_trip::<Message>(n))),
    ("chat.read.request.json", |n| {
        valid(round_trip::<ReadCursorRequest>(n), n);
    }),
    ("chat.read.json", |n| drop(round_trip::<ReadCursor>(n))),
    ("projects.json", |n| drop(round_trip::<ProjectList>(n))),
    ("project.json", |n| drop(round_trip::<Project>(n))),
    ("monitoring.json", |n| drop(round_trip::<Monitoring>(n))),
    ("deployments.json", |n| {
        drop(round_trip::<DeploymentPage>(n));
    }),
    ("intents.create.request.json", |n| {
        valid(round_trip::<IntentCreateRequest>(n), n);
    }),
    ("intents.create.json", |n| {
        drop(round_trip::<IntentCreated>(n));
    }),
    ("intents.status.json", |n| {
        drop(round_trip::<IntentStatus>(n));
    }),
    ("secrets.set.request.json", |n| {
        valid(round_trip::<SecretSetRequest>(n), n);
    }),
    ("secrets.set.json", |n| {
        let _set: SecretSet = round_trip(n);
    }),
    ("secrets.list.json", |n| drop(round_trip::<SecretList>(n))),
    ("error.json", |n| drop(round_trip::<ErrorEnvelope>(n))),
    ("auth.logout.json", |n| drop(round_trip::<LogoutAnswer>(n))),
];

fn valid<T: Validate<Context = ()>>(value: T, name: &str) {
    if let Err(report) = value.validate() {
        panic!("{name} is not valid: {report}");
    }
}

#[test]
fn every_fixture_parses_and_serialises_back_identically() {
    for (name, check) in FIXTURES {
        check(name);
    }
}

#[test]
fn every_fixture_has_a_type() {
    let mut on_disk: Vec<String> = fs::read_dir(fixture_dir())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    on_disk.sort();
    let mut listed: Vec<String> = FIXTURES
        .iter()
        .map(|(name, _)| (*name).to_owned())
        .collect();
    listed.sort();
    assert_eq!(on_disk, listed);
}

/// The protocol's rule for `MessagePage::next_cursor`: a page of new
/// messages names the sequence of its newest message, even as the last
/// page, so that a client moves past a message it drops as unknown.
#[test]
fn a_page_of_new_messages_names_its_newest_sequence() {
    let page: MessagePage = round_trip("chat.messages.json");
    let newest = page
        .items
        .iter()
        .map(|message| &message.seq)
        .max_by_key(|seq| (seq.as_str().len(), seq.as_str()));
    assert!(newest.is_some(), "the fixture needs messages");
    assert_eq!(page.next_cursor.as_ref(), newest);
}

#[test]
fn a_fixture_with_a_dropped_field_is_caught() {
    let mut wire = read("chat.send.json");
    wire["body"]["unknown"] = json!("x");
    let value: Message = serde_json::from_value(wire.clone()).unwrap();
    let back = serde_json::to_value(value).unwrap();
    assert_eq!(
        difference(&wire, &back, String::new()).as_deref(),
        Some(".body (keys)")
    );
}

/// Parses an input and validates it; `Err` if either refuses.
fn input<T: DeserializeOwned + Validate<Context = ()>>(wire: Value) -> Result<T, String> {
    let value: T = serde_json::from_value(wire).map_err(|err| err.to_string())?;
    value.validate().map_err(|report| report.to_string())?;
    Ok(value)
}

#[test]
fn inputs_refuse_unknown_fields() {
    assert!(input::<PulseQuery>(json!({ "cursor": "c", "x": 1 })).is_err());
    assert!(input::<OffenQuery>(json!({ "limit": 5, "x": 1 })).is_err());
    assert!(input::<OffenActionRequest>(json!({ "action": "done", "x": 1 })).is_err());
    assert!(input::<MessagesQuery>(json!({ "after": "1", "x": 1 })).is_err());
    assert!(input::<SendMessageRequest>(json!({ "text": "a", "x": 1 })).is_err());
    assert!(input::<ReadCursorRequest>(json!({ "seq": "1", "x": 1 })).is_err());
    assert!(input::<ChatExportQuery>(json!({ "after": "1", "x": 1 })).is_err());
    assert!(input::<MonitoringQuery>(json!({ "env": "prod", "range": "1h", "x": 1 })).is_err());
    assert!(input::<DeploymentsQuery>(json!({ "x": 1 })).is_err());
    assert!(
        input::<IntentCreateRequest>(json!({ "action": "a.b", "params": {}, "x": 1 })).is_err()
    );
}

#[test]
fn a_secret_request_names_all_of_it_and_does_not_show_its_value() {
    let wire = read("secrets.set.request.json");
    for field in ["project", "env", "name", "version", "value"] {
        let mut less = wire.clone();
        less.as_object_mut().unwrap().remove(field);
        assert!(input::<SecretSetRequest>(less).is_err(), "{field}");
    }
    for (field, bad) in [
        ("x", json!(1)),
        ("project", json!("Shop")),
        ("env", json!("a.b")),
        ("name", json!("mail_key")),
        ("version", json!(-1)),
        ("version", json!(1.5)),
        ("value", json!(" ")),
    ] {
        let mut wrong = wire.clone();
        wrong[field] = bad.clone();
        assert!(input::<SecretSetRequest>(wrong).is_err(), "{field}: {bad}");
    }
    let request: SecretSetRequest = input(wire).unwrap();
    assert!(!format!("{request:?}").contains("example value"));
}

#[test]
fn page_limits_are_one_to_a_hundred() {
    assert_eq!((DEFAULT_LIMIT, MAX_LIMIT), (50, 100));
    for limit in [1, 50, 100] {
        assert!(
            input::<OffenQuery>(json!({ "limit": limit })).is_ok(),
            "{limit}"
        );
        assert!(
            input::<DeploymentsQuery>(json!({ "limit": limit })).is_ok(),
            "{limit}"
        );
        assert!(
            input::<MessagesQuery>(json!({ "limit": limit })).is_ok(),
            "{limit}"
        );
    }
    for limit in [0, 101] {
        assert!(
            input::<OffenQuery>(json!({ "limit": limit })).is_err(),
            "{limit}"
        );
        assert!(
            input::<DeploymentsQuery>(json!({ "limit": limit })).is_err(),
            "{limit}"
        );
        assert!(
            input::<MessagesQuery>(json!({ "limit": limit })).is_err(),
            "{limit}"
        );
    }
    assert!(input::<OffenQuery>(json!({ "limit": -1 })).is_err());
    assert!(input::<OffenQuery>(json!({ "after": "a b" })).is_err());
    assert!(input::<OffenQuery>(json!({})).is_ok());
}

#[test]
fn a_choice_goes_with_choose_only() {
    assert!(input::<OffenActionRequest>(json!({ "action": "choose", "choice": "ja" })).is_ok());
    assert!(input::<OffenActionRequest>(json!({ "action": "done" })).is_ok());
    assert!(input::<OffenActionRequest>(json!({ "action": "ignore" })).is_ok());
    assert!(input::<OffenActionRequest>(json!({ "action": "choose" })).is_err());
    assert!(input::<OffenActionRequest>(json!({ "action": "done", "choice": "ja" })).is_err());
    assert!(input::<OffenActionRequest>(json!({ "action": "choose", "choice": "a/b" })).is_err());
    assert!(input::<OffenActionRequest>(json!({ "action": "resolve" })).is_err());
}

#[test]
fn messages_go_one_way_at_a_time() {
    assert!(input::<MessagesQuery>(json!({ "after": "812" })).is_ok());
    assert!(input::<MessagesQuery>(json!({ "before": "812" })).is_ok());
    assert!(input::<MessagesQuery>(json!({ "after": "1", "before": "9" })).is_err());
    assert!(input::<MessagesQuery>(json!({ "after": "08" })).is_err());
    assert!(
        input::<MessagesQuery>(json!({ "after": 812 })).is_err(),
        "a sequence is a string"
    );
}

#[test]
fn a_message_is_text_of_bounded_length() {
    assert!(input::<SendMessageRequest>(json!({ "text": "x".repeat(4000) })).is_ok());
    assert!(
        input::<SendMessageRequest>(json!({ "text": "ä".repeat(4000) })).is_ok(),
        "counted in characters"
    );
    assert!(input::<SendMessageRequest>(json!({ "text": "x".repeat(4001) })).is_err());
    assert!(input::<SendMessageRequest>(json!({ "text": "" })).is_err());
    assert!(input::<SendMessageRequest>(json!({ "text": " \n " })).is_err());
    assert!(input::<SendMessageRequest>(json!({ "text": "a", "replyTo": "" })).is_err());
    assert!(input::<ReadCursorRequest>(json!({ "seq": "x" })).is_err());
}

#[test]
fn a_message_mentions_at_most_twenty_users_by_id() {
    let ids = |n: usize| (0..n).map(|i| format!("u-{i}")).collect::<Vec<_>>();
    let with =
        |mentions: Value| input::<SendMessageRequest>(json!({ "text": "a", "mentions": mentions }));
    assert!(with(json!(ids(20))).is_ok());
    assert!(with(json!(ids(21))).is_err());
    assert!(with(json!(["a b"])).is_err());
    assert!(with(json!([""])).is_err());
    let none: SendMessageRequest = input(json!({ "text": "a" })).unwrap();
    assert_eq!(none.mentions, None);
    assert_eq!(serde_json::to_value(&none).unwrap(), json!({ "text": "a" }));
}

#[test]
fn an_export_line_is_tagged_by_its_type() {
    let next = ChatExportLine::Next {
        cursor: Cursor::from("500"),
    };
    assert_eq!(
        serde_json::to_value(&next).unwrap(),
        json!({ "type": "next", "cursor": "500" })
    );
    assert_eq!(
        serde_json::to_value(ChatExportLine::End).unwrap(),
        json!({ "type": "end" })
    );
}

#[test]
fn monitoring_takes_a_named_range_and_an_environment() {
    for range in ["1h", "24h", "7d"] {
        assert!(
            input::<MonitoringQuery>(json!({ "env": "pr-141", "range": range })).is_ok(),
            "{range}"
        );
    }
    assert!(input::<MonitoringQuery>(json!({ "env": "prod", "range": "30d" })).is_err());
    assert!(input::<MonitoringQuery>(json!({ "env": "../prod", "range": "1h" })).is_err());
    assert!(input::<MonitoringQuery>(json!({ "range": "1h" })).is_err());
}

#[test]
fn an_intent_names_its_action_and_bounded_parameters() {
    assert!(
        input::<IntentCreateRequest>(
            json!({ "action": "delivery.promote", "params": { "to": 1 } })
        )
        .is_err()
    );
    assert!(input::<IntentCreateRequest>(json!({ "action": "a b", "params": {} })).is_err());
}

#[test]
fn outputs_omit_absent_fields() {
    let body = OffenPage {
        items: Vec::new(),
        next_cursor: None,
    };
    assert_eq!(serde_json::to_value(body).unwrap(), json!({ "items": [] }));
    let back: OffenPage = serde_json::from_value(json!({ "items": [] })).unwrap();
    assert_eq!(back.next_cursor, None);
}

// ---------------------------------------------------------------------------
// Pass-through: what the server hands on from a capability unchanged
// must parse as the API type, in every scenario of the protocol package.

/// `v1/` of the protocol package, found where `tests/platform.rs` finds it:
/// installed under `web/node_modules`, or next to the template in the kit.
fn protocol() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let installed = "node_modules/@loopfactory/console-protocol/v1";
    std::iter::once(root.join("web").join(installed))
        .chain(root.ancestors().flat_map(|dir| [dir.join(installed), dir.join("packages/console-protocol/v1")]))
        .find(|dir| dir.join("ops.v1.json").is_file())
        .expect("the protocol package @loopfactory/console-protocol is not installed: bun install in web/")
}

/// Every `value` a scenario's op answers, except in `malformed`, whose
/// replies break the protocol on purpose.
fn values(op: &str) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for entry in fs::read_dir(protocol().join("scenarios")).unwrap() {
        let dir = entry.unwrap().path();
        let scenario = dir.file_name().unwrap().to_string_lossy().into_owned();
        let file = dir.join(op);
        if scenario == "malformed" || !file.is_file() {
            continue;
        }
        let exchanges: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        for exchange in exchanges["exchanges"].as_array().unwrap() {
            if let Some(value) = exchange["reply"].get("value") {
                out.push((format!("{scenario}/{op}"), value.clone()));
            }
        }
    }
    assert!(!out.is_empty(), "no scenario answers {op}");
    out
}

fn parses<T: DeserializeOwned>(at: &str, value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|err| panic!("{at}: {err}"))
}

#[test]
fn capability_values_the_component_passes_on_parse_as_api_types() {
    for (at, value) in values("insight/monitoring.json") {
        parses::<Monitoring>(&at, &value);
    }
    for (at, value) in values("insight/alerts.json") {
        parses::<Vec<Alert>>(&at, &value["items"]);
    }
    for (at, value) in values("delivery/deployments.json") {
        parses::<DeploymentPage>(&at, &value);
    }
    for (at, value) in values("delivery/projects.json") {
        for project in value["items"].as_array().unwrap() {
            parses::<Vec<Environment>>(&at, &project["environments"]);
            parses::<Health>(&at, &project["health"]);
            parses::<ProjectKind>(&at, &project["kind"]);
        }
    }
    for (at, value) in values("identity/session.get.json") {
        parses::<Vec<Role>>(&at, &value["roles"]);
    }
}

#[test]
fn every_task_kind_of_insight_is_an_api_task_kind() {
    let mut seen = 0;
    for (at, value) in values("insight/tasks.json") {
        for task in value["items"].as_array().unwrap() {
            parses::<TaskKind>(&at, &task["kind"]);
            seen += 1;
        }
    }
    assert!(seen > 0);
    // And the other way: the protocol's guard names exactly these kinds.
    let guards = fs::read_to_string(protocol().join("../src/guards.ts")).ok();
    if let Some(guards) = guards {
        for kind in [
            TaskKind::SecretRotationDue,
            TaskKind::SecretRotationOverdue,
            TaskKind::SecretExceptionRecheck,
        ] {
            let wire = serde_json::to_value(kind).unwrap();
            assert!(
                guards.contains(&format!("{wire}")),
                "{wire} is not a task kind of the protocol"
            );
        }
    }
}
