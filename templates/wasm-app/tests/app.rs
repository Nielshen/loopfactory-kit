//! The app against in-memory fakes: no runtime, no NATS, no cluster.

use std::time::Duration;

use serde_json::{Value, json};
use wasm_app::app::{self, GREETER_SUBJECT, NOTES_BUCKET, valid_id};
use wasm_app::assets::Asset;
use wasm_app::kit::KitError;
use wasm_app::kit::fake::{FakeBus, FakeHost, KvOp, block_on};
use wasm_app::kit::http::{Method, Request, Response};

const ASSETS: &[Asset] = &[
    Asset {
        path: "/index.html",
        content_type: "text/html; charset=utf-8",
        body: b"<!doctype html>app",
    },
    Asset {
        path: "/assets/index-abc123.js",
        content_type: "text/javascript; charset=utf-8",
        body: b"js",
    },
    Asset {
        path: "/favicon.svg",
        content_type: "image/svg+xml",
        body: b"<svg/>",
    },
    Asset {
        path: "/read me.txt",
        content_type: "text/plain; charset=utf-8",
        body: b"spaced",
    },
    Asset {
        path: "/grüße.txt",
        content_type: "text/plain; charset=utf-8",
        body: b"non-ascii",
    },
];

fn call(host: &FakeHost, req: Request) -> Response {
    block_on(app::handle(host, ASSETS, req))
}

fn json_body(res: &Response) -> Value {
    serde_json::from_slice(&res.body).unwrap_or(Value::Null)
}

fn host() -> FakeHost {
    FakeHost::new().bucket(NOTES_BUCKET)
}

#[test]
fn hello_uses_the_configured_greeting() {
    let res = call(
        &host().with_config("greeting", "Moin"),
        Request::new(Method::Get, "/api/hello"),
    );
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-type"), Some("application/json"));
    assert_eq!(json_body(&res), json!({ "message": "Moin, world" }));
}

#[test]
fn hello_has_a_default() {
    let res = call(&host(), Request::new(Method::Get, "/api/hello"));
    assert_eq!(json_body(&res), json!({ "message": "Hello, world" }));
}

#[test]
fn a_note_round_trips_through_the_bucket() {
    let host = host();
    let put = Request::new(Method::Put, "/api/notes/first-1").with_body(r#"{"text":"hi"}"#);
    assert_eq!(call(&host, put).status, 200);

    let res = call(&host, Request::new(Method::Get, "/api/notes/first-1"));
    assert_eq!(res.status, 200);
    assert_eq!(json_body(&res), json!({ "id": "first-1", "text": "hi" }));
    assert!(host.kv_value(NOTES_BUCKET, "note.first-1").is_some());
}

#[test]
fn post_creates_a_note_only_once() {
    let host = host();
    let post = |text: &str| {
        Request::new(Method::Post, "/api/notes/once").with_body(json!({ "text": text }).to_string())
    };
    let first = call(&host, post("first"));
    assert_eq!(first.status, 201);
    assert_eq!(json_body(&first), json!({ "id": "once", "text": "first" }));
    let second = call(&host, post("second"));
    assert_eq!(second.status, 409);
    assert_eq!(json_body(&second)["error"]["code"], "exists");
    let res = call(&host, Request::new(Method::Get, "/api/notes/once"));
    assert_eq!(json_body(&res)["text"], "first");
}

#[test]
fn a_missing_note_is_404() {
    let res = call(&host(), Request::new(Method::Get, "/api/notes/nope"));
    assert_eq!(res.status, 404);
    assert_eq!(json_body(&res)["error"]["code"], "not-found");
}

#[test]
fn note_ids_and_bodies_are_checked() {
    let host = host();
    for path in ["/api/notes/Upper", "/api/notes/a.b", "/api/notes/a%2Fb"] {
        assert_eq!(
            call(&host, Request::new(Method::Get, path)).status,
            400,
            "{path}"
        );
    }
    let bad = Request::new(Method::Put, "/api/notes/x").with_body("not json");
    assert_eq!(call(&host, bad).status, 400);
    let long = json!({ "text": "x".repeat(4001) }).to_string();
    let too_long = Request::new(Method::Put, "/api/notes/x").with_body(long);
    assert_eq!(call(&host, too_long).status, 400);
}

#[test]
fn valid_ids() {
    assert!(valid_id("a"));
    assert!(valid_id("note-2"));
    assert!(valid_id(&"a".repeat(64)));
    assert!(!valid_id(""));
    assert!(!valid_id(&"a".repeat(65)));
    assert!(!valid_id("a_b"));
    assert!(!valid_id("a>"));
    assert!(!valid_id("*"));
}

#[test]
fn a_bucket_outside_the_grant_fails_without_details() {
    let res = call(&FakeHost::new(), Request::new(Method::Get, "/api/notes/x"));
    assert_eq!(res.status, 500);
    let body = String::from_utf8_lossy(&res.body);
    assert!(!body.contains("bucket"), "leaks details: {body}");
}

#[test]
fn bucket_errors_map_to_statuses_without_details() {
    let cases: [(KitError, u16); 4] = [
        (KitError::Timeout, 504),
        (
            KitError::Unavailable("nats://secret-host:4222 down".into()),
            503,
        ),
        (KitError::RevisionMismatch(7), 409),
        (KitError::Denied("bucket notes".into()), 500),
    ];
    for (error, status) in cases {
        let host = host();
        host.fail_next_kv(error.clone());
        let put = Request::new(Method::Put, "/api/notes/a").with_body(r#"{"text":"t"}"#);
        let res = call(&host, put);
        assert_eq!(res.status, status, "{error}");
        let body = String::from_utf8_lossy(&res.body);
        assert!(
            !body.contains("secret-host") && !body.contains("notes"),
            "leaks: {body}"
        );
        assert_eq!(host.kv_value(NOTES_BUCKET, "note.a"), None);
    }
}

#[test]
fn routes_go_through_the_bucket_named_in_app_toml() {
    let host = host();
    let put = Request::new(Method::Put, "/api/notes/a").with_body(r#"{"text":"t"}"#);
    assert_eq!(call(&host, put).status, 200);
    assert_eq!(
        call(&host, Request::new(Method::Get, "/api/notes/a")).status,
        200
    );
    let calls: Vec<(String, String, KvOp)> = host
        .kv_calls()
        .into_iter()
        .map(|c| (c.bucket, c.key, c.op))
        .collect();
    assert_eq!(
        calls,
        [
            (NOTES_BUCKET.into(), "note.a".into(), KvOp::Put),
            (NOTES_BUCKET.into(), "note.a".into(), KvOp::Get),
        ]
    );
}

/// `axum` runs only handlers whose futures are `Send`; the kit's traits
/// are shaped so that the app's are.
#[test]
fn the_handler_future_is_send() {
    fn send<T: Send>(_: &T) {}
    let host = host();
    let future = app::handle(&host, ASSETS, Request::new(Method::Get, "/api/hello"));
    send(&future);
    assert_eq!(block_on(future).status, 200);
}

#[test]
fn greet_asks_the_greeter_over_the_bus() {
    let bus = FakeBus::default().on(GREETER_SUBJECT, |body| {
        let request: Value =
            serde_json::from_slice(body).map_err(|e| KitError::Unavailable(e.to_string()))?;
        Ok(
            json!({ "greeting": format!("Hi {}", request["name"].as_str().unwrap_or("?")) })
                .to_string()
                .into_bytes(),
        )
    });
    let host = host().with_bus(bus);
    let res = call(
        &host,
        Request::new(Method::Post, "/api/greet").with_body(r#"{"name":"Ada"}"#),
    );
    assert_eq!(res.status, 200);
    assert_eq!(
        json_body(&res),
        json!({ "reply": { "greeting": "Hi Ada" } })
    );

    let calls = host.bus.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].subject, GREETER_SUBJECT);
    assert_eq!(calls[0].timeout, Duration::from_secs(2));
}

#[test]
fn greet_maps_bus_errors() {
    let cases: [(KitError, u16); 4] = [
        (KitError::Timeout, 504),
        (KitError::NoResponders, 503),
        (
            KitError::Unavailable("nats://secret-host:4222 down".into()),
            503,
        ),
        (KitError::Denied("greeter.greet".into()), 500),
    ];
    for (error, status) in cases {
        let host = host().with_bus(FakeBus::default().fail(GREETER_SUBJECT, error.clone()));
        let res = call(
            &host,
            Request::new(Method::Post, "/api/greet").with_body(r#"{"name":"Ada"}"#),
        );
        assert_eq!(res.status, status, "{error}");
        let body = String::from_utf8_lossy(&res.body);
        assert!(
            !body.contains("secret-host") && !body.contains("greeter.greet"),
            "leaks: {body}"
        );
    }
}

#[test]
fn greet_checks_its_input_and_the_reply() {
    let host =
        host().with_bus(FakeBus::default().on(GREETER_SUBJECT, |_| Ok(b"not json".to_vec())));
    let bad = Request::new(Method::Post, "/api/greet").with_body(r#"{"name":""}"#);
    assert_eq!(call(&host, bad).status, 400);
    assert!(host.bus.calls().is_empty(), "{:?}", host.bus.calls());
    let ok = Request::new(Method::Post, "/api/greet").with_body(r#"{"name":"Ada"}"#);
    assert_eq!(call(&host, ok).status, 502);
}

#[test]
fn unknown_api_routes_and_methods() {
    let host = host();
    assert_eq!(
        call(&host, Request::new(Method::Get, "/api/nope")).status,
        404
    );
    assert_eq!(
        call(&host, Request::new(Method::Delete, "/api/hello")).status,
        405
    );
    assert_eq!(
        call(&host, Request::new(Method::Get, "/api/greet")).status,
        405
    );
}

#[test]
fn the_frontend_is_served_with_its_headers() {
    let host = host();
    let index = call(&host, Request::new(Method::Get, "/"));
    assert_eq!(index.status, 200);
    assert_eq!(index.body, b"<!doctype html>app");
    assert_eq!(index.header("cache-control"), Some("no-cache"));
    assert!(
        index
            .header("content-security-policy")
            .is_some_and(|v| v.contains("default-src 'self'"))
    );
    assert_eq!(index.header("x-content-type-options"), Some("nosniff"));

    let js = call(
        &host,
        Request::new(Method::Get, "/assets/index-abc123.js?v=1"),
    );
    assert_eq!(js.status, 200);
    assert_eq!(
        js.header("cache-control"),
        Some("public, max-age=31536000, immutable")
    );
    assert!(js.header("content-security-policy").is_none());
}

#[test]
fn app_routes_get_index_and_missing_files_404() {
    let host = host();
    let route = call(&host, Request::new(Method::Get, "/settings/profile"));
    assert_eq!(route.status, 200);
    assert_eq!(route.body, b"<!doctype html>app");
    assert_eq!(
        call(&host, Request::new(Method::Get, "/missing.png")).status,
        404
    );
    assert_eq!(
        call(&host, Request::new(Method::Get, "/assets/gone-123.js")).status,
        404
    );
}

#[test]
fn static_files_take_get_and_head_only() {
    let host = host();
    let head = call(&host, Request::new(Method::Head, "/favicon.svg"));
    assert_eq!(head.status, 200);
    assert!(head.body.is_empty(), "{:?}", head.body);
    assert_eq!(head.header("content-type"), Some("image/svg+xml"));
    assert_eq!(call(&host, Request::new(Method::Post, "/")).status, 405);
}

#[test]
fn static_paths_are_percent_decoded() {
    let host = host();
    let spaced = call(&host, Request::new(Method::Get, "/read%20me.txt"));
    assert_eq!(spaced.status, 200);
    assert_eq!(spaced.body, b"spaced");
    let non_ascii = call(&host, Request::new(Method::Get, "/gr%C3%BC%C3%9Fe.txt"));
    assert_eq!(non_ascii.status, 200);
    assert_eq!(non_ascii.body, b"non-ascii");
    let encoded = call(
        &host,
        Request::new(Method::Get, "/%61ssets/index-abc123.js"),
    );
    assert_eq!(encoded.body, b"js");
}

#[test]
fn decoded_traversal_and_bad_escapes_are_refused() {
    let host = host();
    for path in [
        "/%2e%2e/index.html",
        "/%2E%2E",
        "/assets/%2e%2e/index.html",
        "/assets/../index.html",
        "/./index.html",
        "/%2e/index.html",
        "/assets%2findex-abc123.js",
        "/assets%5cindex-abc123.js",
        "/index.html%00",
        "/%zz",
        "/%e",
        "/%ff.txt",
    ] {
        let res = call(&host, Request::new(Method::Get, path));
        assert_eq!(res.status, 400, "{path}");
        assert_eq!(json_body(&res)["error"]["code"], "path", "{path}");
    }
}

#[test]
fn the_api_is_routed_on_the_decoded_path() {
    let host = host();
    let hello = call(&host, Request::new(Method::Get, "/%61pi/hello"));
    assert_eq!(hello.status, 200);
    assert_eq!(json_body(&hello)["message"], "Hello, world");
    let put = call(
        &host,
        Request::new(Method::Put, "/%61pi/notes/%61b").with_body(r#"{"text":"t"}"#),
    );
    assert_eq!(put.status, 200);
    assert_eq!(json_body(&put)["id"], "ab");
    let bad = call(&host, Request::new(Method::Get, "/api/notes/a%2Fb"));
    assert_eq!(bad.status, 400);
    assert_eq!(json_body(&bad)["error"]["code"], "path");
}
