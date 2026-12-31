//! `POST` and `GET /api/v1/secrets` through the whole frame, on the fake
//! capabilities of the protocol package's scenarios: the switch in
//! `app.toml`, roles, session, origin, malformed input, each outcome, that
//! the value is in no answer and no log line, and what the list says.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request};
use common::scenario::{
    OWNER, ScenarioHost, allowed, owner_get, permissions, permissions_for, resolve, send_on,
    write_as,
};
use common::{Answer, assert_error};
use portal::http::routes::secrets::{SECRETS_LIST_ROUTE, SECRETS_ROUTES, SECRETS_SET_ROUTE};
use portal::kit::KitError;
use portal::platform::wire::{IDENTITY_SESSION_GET, SECRETS_LIST, SECRETS_SET};
use serde_json::{Value, json};

const PATH: &str = "/api/v1/secrets";
const LIST: &str = "/api/v1/secrets?project=shop&env=prod";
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
    assert_error(&owner_get(&host, LIST), 404, "not-found");
    assert!(host.calls().is_empty(), "{:?}", host.calls());

    let mut session = resolve("default", &IDENTITY_SESSION_GET)["exchanges"][0]["reply"].clone();
    session["value"]["features"] = json!(["chat", "secrets"]);
    host.reply(&IDENTITY_SESSION_GET, session);
    let answer = owner_get(&host, "/api/v1/session");
    assert_eq!(answer.json()["features"], json!(["chat"]));
}

#[test]
fn the_page_is_for_the_sessions_that_may_set_a_secret_or_see_which_are_set() {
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
            usize::from(
                allowed(&table, "secrets.set", &[role]) || allowed(&table, "secrets.list", &[role])
            ),
            "{role}: {features:?}"
        );
    }
}

/// No way to read a value, and none to delete one.
#[test]
fn the_only_methods_are_post_and_get() {
    assert_eq!(SECRETS_ROUTES, [SECRETS_SET_ROUTE, SECRETS_LIST_ROUTE]);
    let host = host();
    for method in [Method::PUT, Method::PATCH, Method::DELETE] {
        let request = write_as(method.clone(), Some(OWNER), PATH, None, &Value::Null);
        assert_eq!(send_on(&host, request).status, 405, "{method}");
    }
    assert!(host.calls().is_empty(), "{:?}", host.calls());
}

// ---------------------------------------------------------------------------
// What is set

#[test]
fn the_list_says_which_are_set_since_when_and_in_which_version() {
    let host = host();
    let answer = owner_get(&host, LIST);
    assert_eq!(answer.status, 200, "{}", answer.text());
    let items = answer.json()["items"].as_array().unwrap().clone();
    assert_eq!(
        items[0],
        json!({
            "name": "mail-key", "reason": "Sends the order confirmations.",
            "version": 3, "setAt": "2026-02-11T10:20:00Z"
        })
    );
    assert_eq!(
        items[1],
        json!({"name": "payment-key", "reason": "Takes the payments of the shop.", "version": 0})
    );
    let sent = host.calls();
    let sent = sent.iter().find(|call| call.op() == "secrets.list");
    assert_eq!(
        sent.map(|call| &call.body),
        Some(&json!({"project": "shop", "env": "prod"}))
    );
}

/// What a capability adds to an entry stops here: the value, its length, a
/// hash, what the store keeps beside it.
#[test]
fn the_list_passes_on_nothing_that_the_protocol_does_not_name() {
    let host = host();
    host.reply(
        &SECRETS_LIST,
        json!({"rev": "r1", "value": {"note": VALUE, "items": [{
            "name": "mail-key", "reason": "Sends mail.", "version": 1,
            "setAt": "2026-02-11T10:20:00Z",
            "value": VALUE, "length": 24, "sha256": VALUE, "customMetadata": {"note": VALUE},
        }]}}),
    );
    let answer = owner_get(&host, LIST);
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(
        answer.json(),
        json!({"items": [{
            "name": "mail-key", "reason": "Sends mail.", "version": 1,
            "setAt": "2026-02-11T10:20:00Z",
        }]})
    );
    let shown = format!("{:?}{:?}", answer.headers, host.lines());
    assert!(!shown.contains("example"), "{shown}");
}

#[test]
fn an_entry_that_is_set_and_has_no_version_is_no_answer() {
    let host = host();
    host.reply(
        &SECRETS_LIST,
        json!({"rev": "r1", "value": {"items": [{
            "name": "mail-key", "reason": "Sends mail.", "version": 0,
            "setAt": "2026-02-11T10:20:00Z",
        }]}}),
    );
    assert_eq!(owner_get(&host, LIST).status, 502);
}

#[test]
fn who_may_see_the_list_is_what_the_table_says() {
    let table = permissions();
    let mut may = Vec::new();
    for role in table["roles"].as_object().unwrap().keys() {
        let host = host();
        host.roles(OWNER, &[role]);
        let answer = owner_get(&host, LIST);
        if allowed(&table, "secrets.list", &[role]) {
            assert_eq!(answer.status, 200, "{role}: {}", answer.text());
            may.push(role.clone());
        } else {
            assert_error(&answer, 403, "forbidden");
        }
    }
    may.sort();
    assert_eq!(may, ["admin", "entwickler", "owner"]);
}

/// `501` is every way a platform has to say that it cannot tell; an older
/// one does not know the subject and calls it invalid.
#[test]
fn a_platform_that_cannot_tell_differs_from_one_that_fails() {
    for error in [KitError::NoResponders, KitError::Denied("no".into())] {
        let host = host();
        host.fail(&SECRETS_LIST, error);
        assert_error(&owner_get(&host, LIST), 501, "unavailable");
    }
    for (code, status) in [
        ("invalid", 501),
        ("not-found", 404),
        ("unavailable", 503),
        ("rate-limited", 429),
    ] {
        let host = host();
        host.reply(
            &SECRETS_LIST,
            json!({"error": {"code": code, "message": "no"}}),
        );
        assert_eq!(owner_get(&host, LIST).status, status, "{code}");
    }
    // The session still comes first.
    let host = host();
    host.fail(&SECRETS_LIST, KitError::NoResponders);
    host.fail(&IDENTITY_SESSION_GET, KitError::NoResponders);
    assert_error(&owner_get(&host, LIST), 503, "unavailable");
}

#[test]
fn a_list_asks_for_one_app_in_one_environment() {
    for query in [
        "",
        "?project=shop",
        "?env=prod",
        "?project=../shop&env=prod",
        "?project=shop&env=a.b",
        "?project=shop&env=prod&name=mail-key",
        "?project=shop&project=b2b&env=prod",
    ] {
        let host = host();
        let answer = owner_get(&host, &format!("{PATH}{query}"));
        assert_error(&answer, 400, "invalid");
        assert!(host.calls().is_empty(), "{query}");
    }
}

#[test]
fn an_unchanged_list_is_304() {
    let host = host();
    let first = owner_get(&host, LIST);
    let etag = first.headers["etag"].to_str().unwrap().to_owned();
    let request = Request::builder()
        .uri(LIST)
        .header("cookie", format!("__Host-lf_session={OWNER}"))
        .header("sec-fetch-site", "same-origin")
        .header("if-none-match", etag)
        .body(Body::empty())
        .unwrap();
    let again = send_on(&host, request);
    assert_eq!(again.status, 304);
    assert_eq!(again.text(), "");
}
