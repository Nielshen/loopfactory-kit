//! `POST /api/v1/secrets` through the whole frame, on the fake capabilities
//! of the protocol package's scenarios: the switch in `app.toml`, roles,
//! session, origin, malformed input, each outcome, and that the value is in
//! no answer and no log line.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request};
use common::scenario::{
    OWNER, ScenarioHost, allowed, owner_get, permissions, permissions_for, resolve, send_on,
    write_as,
};
use common::{Answer, assert_error};
use portal::http::routes::secrets::{SECRETS_ROUTES, SECRETS_SET_ROUTE};
use portal::kit::KitError;
use portal::platform::wire::{IDENTITY_SESSION_GET, SECRETS_SET};
use serde_json::{Value, json};

const PATH: &str = "/api/v1/secrets";
/// Stands in every request below, and nowhere else.
const VALUE: &str = "example value, not a key";

/// A host whose `app.toml` asks for `secrets`.
fn host() -> Arc<ScenarioHost> {
    let host = ScenarioHost::new("default");
    host.asks_for_secrets();
    host
}

fn body(env: &str, name: &str, version: u32) -> Value {
    json!({"project": "shop", "env": env, "name": name, "version": version, "value": VALUE})
}

fn post(host: &Arc<ScenarioHost>, session: Option<&str>, body: &Value) -> Answer {
    send_on(host, write_as(Method::POST, session, PATH, None, body))
}

/// The value is in no header, no body and no log line, and the bus saw it
/// at most once, on `secrets.set`.
fn assert_kept_nowhere(host: &ScenarioHost, answer: &Answer) {
    let shown = format!("{}{:?}{:?}", answer.text(), answer.headers, host.lines());
    assert!(!shown.contains("example"), "{shown}");
    let with_value = host
        .calls()
        .into_iter()
        .filter(|call| call.body.to_string().contains("example"))
        .map(|call| call.op())
        .collect::<Vec<_>>();
    assert!(
        with_value.is_empty() || with_value == ["secrets.set"],
        "{with_value:?}"
    );
}

#[test]
fn a_value_is_set_in_place_of_the_version_it_names() {
    let host = host();
    let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.json(), json!({"version": 4}));
    assert_eq!(answer.headers["cache-control"], "no-store");
    assert_eq!(host.ops(), ["identity.session.get", "secrets.set"]);
    let sent = &host.calls()[1];
    assert_eq!(sent.body, body("prod", "mail-key", 3));
    assert_eq!(sent.header("Lf-Session"), Some(OWNER));
    assert_kept_nowhere(&host, &answer);
}

#[test]
fn each_refusal_reaches_the_browser_as_its_code_and_the_call_goes_out_once() {
    for (env, name, version, status, code) in [
        ("prod", "mail-key", 2, 409, "conflict"),
        ("elsewhere", "mail-key", 0, 404, "not-found"),
        ("prod", "unclear-key", 0, 503, "unavailable"),
        ("prod", "busy-key", 0, 429, "rate-limited"),
    ] {
        let host = host();
        let answer = post(&host, Some(OWNER), &body(env, name, version));
        assert_error(&answer, status, code);
        assert_eq!(
            answer.headers.get("retry-after").is_some(),
            status == 429,
            "{name}"
        );
        assert_eq!(host.ops(), ["identity.session.get", "secrets.set"]);
        assert_kept_nowhere(&host, &answer);
    }
}

/// Only 501 says that nobody got the value; every other failure of the call
/// leaves open whether it is set.
#[test]
fn a_capability_that_is_not_there_differs_from_an_unknown_outcome() {
    for (error, status, code, cause) in [
        (KitError::NoResponders, 501, "unavailable", "secrets.absent"),
        (
            KitError::Denied(VALUE.into()),
            501,
            "unavailable",
            "secrets.absent",
        ),
        (KitError::Timeout, 504, "timeout", "platform.timeout"),
        (
            KitError::Unavailable(VALUE.into()),
            503,
            "unavailable",
            "platform.unavailable",
        ),
    ] {
        let host = host();
        host.fail(&SECRETS_SET, error);
        let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
        assert_error(&answer, status, code);
        assert_eq!(host.ops(), ["identity.session.get", "secrets.set"]);
        let line: Value = serde_json::from_str(&host.lines()[0]).unwrap();
        assert_eq!(line["cause"], cause);
        assert_eq!(line["op"], "secrets.set");
        assert_eq!(line["route"], PATH);
        assert_kept_nowhere(&host, &answer);
    }
}

/// A capability that writes the value where it must not: a broken reply, a
/// refusal's message, more fields than the protocol has.
#[test]
fn a_reply_that_quotes_the_value_shows_it_nowhere() {
    for (reply, status) in [
        (
            json!({"error": {"code": "conflict", "message": VALUE}}),
            409,
        ),
        (
            json!({"error": {"code": "internal", "message": VALUE}}),
            500,
        ),
        (json!({"value": {"version": VALUE}}), 502),
        (json!({"value": {"version": 0}}), 502),
        (json!({"value": {"version": 5, "value": VALUE}}), 200),
    ] {
        let host = host();
        host.reply(&SECRETS_SET, reply);
        let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
        assert_eq!(answer.status, status, "{}", answer.text());
        assert_kept_nowhere(&host, &answer);
    }
}

#[test]
fn only_the_roles_of_the_table_set_a_secret() {
    let table = permissions();
    let mut may = Vec::new();
    for role in table["roles"].as_object().unwrap().keys() {
        let host = host();
        host.roles("fx-one-role-only-0001", &[role]);
        let answer = post(
            &host,
            Some("fx-one-role-only-0001"),
            &body("prod", "mail-key", 3),
        );
        if allowed(&table, "secrets.set", &[role]) {
            assert_eq!(answer.status, 200, "{role}: {}", answer.text());
            may.push(role.clone());
        } else {
            assert_error(&answer, 403, "forbidden");
            // The value never left the server.
            assert_eq!(host.ops(), ["identity.session.get"], "{role}");
        }
        assert_kept_nowhere(&host, &answer);
    }
    may.sort();
    assert_eq!(may, ["admin", "owner"]);
}

/// The session's permissions decide even when the capability would answer.
#[test]
fn a_session_without_the_permission_is_refused_before_the_value_leaves() {
    let host = host();
    let mut session = resolve("default", &IDENTITY_SESSION_GET)["exchanges"][0]["reply"].clone();
    let kept: Vec<String> = permissions_for(&permissions(), &["owner"])
        .into_iter()
        .filter(|id| id != "secrets.set")
        .collect();
    session["value"]["permissions"] = json!(kept);
    host.reply(&IDENTITY_SESSION_GET, session);
    let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
    assert_error(&answer, 403, "forbidden");
    assert_eq!(host.ops(), ["identity.session.get"]);
}

#[test]
fn without_a_session_that_holds_the_value_does_not_leave() {
    let host = host();
    for session in [None, Some("x;y")] {
        let answer = post(&host, session, &body("prod", "mail-key", 3));
        assert_error(&answer, 401, "unauthenticated");
        assert!(host.calls().is_empty(), "{:?}", host.calls());
    }
    // Not 503 or 504, which leave open whether the value is set.
    for (error, code) in [
        (KitError::NoResponders, "unavailable"),
        (KitError::Timeout, "timeout"),
    ] {
        host.forget();
        host.fail(&IDENTITY_SESSION_GET, error);
        let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
        assert_error(&answer, 424, code);
        assert_eq!(host.ops(), ["identity.session.get"]);
        assert_kept_nowhere(&host, &answer);
    }
}

#[test]
fn a_request_from_elsewhere_is_refused_before_any_call() {
    let good = body("prod", "mail-key", 3).to_string();
    for changed in [
        ("sec-fetch-site", Some("cross-site")),
        ("sec-fetch-site", Some("same-site")),
        ("sec-fetch-site", None),
        ("x-lf-csrf", None),
        ("content-type", Some("text/plain")),
    ] {
        let host = host();
        let mut request = Request::builder()
            .method(Method::POST)
            .uri(PATH)
            .header("cookie", format!("__Host-lf_session={OWNER}"));
        for (name, value) in [
            ("sec-fetch-site", "same-origin"),
            ("x-lf-csrf", "1"),
            ("content-type", "application/json"),
        ] {
            let value = if name == changed.0 {
                changed.1
            } else {
                Some(value)
            };
            if let Some(value) = value {
                request = request.header(name, value);
            }
        }
        let answer = send_on(&host, request.body(Body::from(good.clone())).unwrap());
        assert_eq!(answer.status, 403, "{changed:?}: {}", answer.text());
        assert!(host.calls().is_empty(), "{changed:?}");
        assert_kept_nowhere(&host, &answer);
    }
}

#[test]
fn malformed_input_is_400_names_the_field_and_quotes_nothing() {
    let with = |field: &str, value: Value| {
        let mut wrong = body("prod", "mail-key", 3);
        wrong[field] = value;
        wrong
    };
    let cases = [
        (with("project", json!("../example")), "project"),
        (with("env", json!("example.prod")), "env"),
        (with("name", json!("example_key")), "name"),
        (with("name", json!("")), "name"),
        (with("value", json!("example\u{0}")), "value"),
        (with("value", json!(" \n")), "value"),
        (
            with("value", json!("example".repeat(32 * 1024 / 7 + 1))),
            "value",
        ),
        (with("version", json!("example")), "body"),
        (with("version", json!(-1)), "body"),
        (with("value", json!(["example"])), "body"),
        (with("example", json!(1)), "body"),
        (json!("example"), "body"),
    ];
    for (wrong, field) in cases {
        let host = host();
        let answer = post(&host, Some(OWNER), &wrong);
        assert_error(&answer, 400, "invalid");
        let error = &answer.json()["error"];
        assert!(error["fields"].get(field).is_some(), "{field}: {error}");
        assert!(host.calls().is_empty(), "{field}");
        assert_kept_nowhere(&host, &answer);
    }
    let host = host();
    let answer = post(
        &host,
        Some(OWNER),
        &with("value", json!("example".repeat(10_000))),
    );
    assert_eq!(answer.status, 413);
    assert!(host.calls().is_empty(), "{:?}", host.calls());
    assert_kept_nowhere(&host, &answer);
}

/// The template's `app.toml` does not ask for `secrets`: no route, no
/// feature, whatever the role and whatever `identity` says.
#[test]
fn a_portal_that_does_not_ask_for_secrets_has_neither_route_nor_page() {
    let host = ScenarioHost::new("default");
    let answer = post(&host, Some(OWNER), &body("prod", "mail-key", 3));
    assert_error(&answer, 404, "not-found");
    assert!(host.calls().is_empty(), "{:?}", host.calls());
    assert_kept_nowhere(&host, &answer);

    let mut session = resolve("default", &IDENTITY_SESSION_GET)["exchanges"][0]["reply"].clone();
    session["value"]["features"] = json!(["chat", "secrets"]);
    host.reply(&IDENTITY_SESSION_GET, session);
    let answer = owner_get(&host, "/api/v1/session");
    assert_eq!(answer.json()["features"], json!(["chat"]));
}

#[test]
fn the_page_is_for_the_sessions_that_may_set_a_secret() {
    let table = permissions();
    for role in table["roles"].as_object().unwrap().keys() {
        let host = host();
        host.roles(OWNER, &[role]);
        let answer = owner_get(&host, "/api/v1/session");
        assert_eq!(answer.status, 200, "{role}");
        let features = answer.json()["features"].as_array().unwrap().clone();
        let listed = features.iter().filter(|f| **f == "secrets").count();
        assert_eq!(
            listed,
            usize::from(allowed(&table, "secrets.set", &[role])),
            "{role}: {features:?}"
        );
    }
}

/// No way to read a secret, and none to delete one.
#[test]
fn the_only_method_is_post() {
    assert_eq!(SECRETS_ROUTES, [SECRETS_SET_ROUTE]);
    let host = host();
    for method in [Method::GET, Method::PUT, Method::DELETE] {
        let request = write_as(method.clone(), Some(OWNER), PATH, None, &Value::Null);
        assert_eq!(send_on(&host, request).status, 405, "{method}");
    }
    assert!(host.calls().is_empty(), "{:?}", host.calls());
}
