//! The log: one JSON line per request, with allow-listed fields only.

mod common;

use axum::http::Method;
use common::{FIRST_REQUEST_ID, host, request, send_to};
use serde_json::{Value, json};

fn line_of(path: &str, method: Method, headers: &[(&'static str, &str)]) -> String {
    let host = host();
    let mut req = request(method, path);
    for (name, value) in headers {
        req.headers_mut().insert(*name, value.parse().unwrap());
    }
    send_to(&host, req);
    let lines = host.lines();
    assert_eq!(lines.len(), 1, "one line per request: {lines:?}");
    lines.into_iter().next().unwrap()
}

#[test]
fn a_request_logs_one_line_with_fixed_fields() {
    let line: Value = serde_json::from_str(&line_of("/chat", Method::GET, &[])).unwrap();
    assert_eq!(
        line,
        json!({
            "ts": "2026-12-18T09:30:00.250Z",
            "level": "info",
            "event": "request",
            "requestId": FIRST_REQUEST_ID,
            "method": "GET",
            "route": "fallback",
            "status": 200,
            "durationMs": 2,
        })
    );
}

#[test]
fn an_error_logs_its_code() {
    let line: Value = serde_json::from_str(&line_of(
        "/api/v1/unrouted",
        Method::GET,
        &[("sec-fetch-site", "same-origin")],
    ))
    .unwrap();
    assert_eq!(line["status"], 404);
    assert_eq!(line["code"], "not-found");
    assert_eq!(line["level"], "info");
}

#[test]
fn a_refusal_logs_the_rule_it_broke() {
    let line: Value = serde_json::from_str(&line_of(
        "/api/v1/session",
        Method::GET,
        &[("sec-fetch-site", "cross-site")],
    ))
    .unwrap();
    assert_eq!(line["status"], 403);
    assert_eq!(line["code"], "forbidden");
    assert_eq!(line["cause"], "csrf.site");
}

#[test]
fn a_line_never_holds_a_cookie_a_header_the_query_or_the_raw_path() {
    let secrets = [
        "cookie-secret",
        "bearer-secret",
        "query-secret",
        "path-secret",
        "agent-secret",
    ];
    for method in [
        Method::GET,
        Method::POST,
        Method::from_bytes(b"BREW").unwrap(),
    ] {
        let line = line_of(
            "/projekte/path-secret?token=query-secret&als=x",
            method.clone(),
            &[
                ("cookie", "__Host-lf_session=cookie-secret"),
                ("authorization", "Bearer bearer-secret"),
                ("user-agent", "agent-secret"),
            ],
        );
        for secret in secrets {
            assert!(!line.contains(secret), "{method}: {line}");
        }
        assert!(!line.contains("token"), "{line}");
        assert!(!line.contains("projekte"), "{line}");
        let fields: Vec<String> = serde_json::from_str::<Value>(&line)
            .unwrap()
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        for field in &fields {
            assert!(
                [
                    "ts",
                    "level",
                    "event",
                    "requestId",
                    "method",
                    "route",
                    "status",
                    "durationMs",
                    "code",
                    "cause",
                    "op",
                    "inboundRequestId"
                ]
                .contains(&field.as_str()),
                "{field}"
            );
        }
    }
}

#[test]
fn an_inbound_request_id_is_logged_beside_the_own_one() {
    let line: Value = serde_json::from_str(&line_of(
        "/",
        Method::GET,
        &[("x-request-id", "0190A0B1-C2D3-4E4F-8A5B-6C7D8E9F0A1B")],
    ))
    .unwrap();
    assert_eq!(line["requestId"], FIRST_REQUEST_ID);
    assert_eq!(
        line["inboundRequestId"],
        "0190a0b1-c2d3-4e4f-8a5b-6c7d8e9f0a1b"
    );

    // Not a UUID: not logged, so no client text reaches the line.
    let line = line_of("/", Method::GET, &[("x-request-id", "evil\",\"x")]);
    assert!(!line.contains("inboundRequestId"), "{line}");
    assert!(!line.contains("evil"), "{line}");
}

#[test]
fn an_unknown_method_is_logged_as_other() {
    let line = line_of("/", Method::from_bytes(b"BREW").unwrap(), &[]);
    assert!(line.contains("\"method\":\"other\""), "{line}");
}
