//! The request frame: the security headers, the request id, the build,
//! the error envelope and the body cap, on every response.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request};
use common::{
    FIRST_NONCE, FIRST_REQUEST_ID, assert_error, from_own_page, get, host, request, send, send_to,
};
use portal::MAX_BODY_BYTES;
use portal::ambient::fake::TestHost;
use portal::http::BodyTooLarge;
use portal::http::request_id::RequestId;
use portal::http::security::{StyleNonce, content_security_policy};
use portal::kit::fake::FakeHost;
use portal::settings::BUILD;

/// The snapshot: every header of `GET /` from a fresh test host, in order.
#[test]
fn the_header_snapshot_of_index_html() {
    let res = get("/");
    let headers: Vec<(String, String)> = res
        .headers
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_str().unwrap().to_string()))
        .collect();
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self' 'nonce-{FIRST_NONCE}'; \
         img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; \
         require-trusted-types-for 'script'; trusted-types default"
    );
    let expected: Vec<(String, String)> = [
        ("content-type", "text/html; charset=utf-8"),
        ("cache-control", "no-store"),
        ("content-length", "93"),
        ("content-security-policy", csp.as_str()),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        (
            "permissions-policy",
            "geolocation=(), camera=(), microphone=(), payment=(), usb=()",
        ),
        ("referrer-policy", "strict-origin-when-cross-origin"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("lf-request-id", FIRST_REQUEST_ID),
        ("lf-build", BUILD),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_string(), value.to_string()))
    .collect();
    assert_eq!(headers, expected);
}

#[test]
fn the_csp_has_no_unsafe_source_and_no_wildcard() {
    let nonce = StyleNonce::generate(&*host()).unwrap();
    for csp in [
        content_security_policy(Some(&nonce)),
        content_security_policy(None),
    ] {
        assert!(!csp.contains("unsafe"), "{csp}");
        assert!(!csp.contains('*'), "{csp}");
        assert!(!csp.contains("http:") && !csp.contains("https:"), "{csp}");
    }
}

#[test]
fn the_csp_without_a_nonce_allows_only_own_styles() {
    let csp = content_security_policy(None);
    assert!(csp.contains("style-src 'self'; "), "{csp}");
    assert!(!csp.contains("nonce"), "{csp}");
}

#[test]
fn every_response_carries_the_frame_headers() {
    let oversized = request(Method::POST, "/api/v1/chat");
    let mut flagged = request(Method::POST, "/api/v1/chat");
    flagged.extensions_mut().insert(BodyTooLarge);
    let responses = [
        get("/"),
        get("/assets/index-abc123.js"),
        get("/favicon.svg"),
        get("/missing.js"),
        get("/api/v1/unrouted"),
        get("/%2e%2e/secret"),
        send(request(Method::POST, "/")),
        send(with_length(oversized, MAX_BODY_BYTES + 1)),
        send(flagged),
    ];
    for res in &responses {
        let csp = res.header("content-security-policy").unwrap_or_default();
        assert!(
            csp.starts_with("default-src 'none'; "),
            "status {}",
            res.status
        );
        for name in [
            "cross-origin-opener-policy",
            "cross-origin-resource-policy",
            "permissions-policy",
            "referrer-policy",
            "x-content-type-options",
            "x-frame-options",
            "lf-request-id",
            "lf-build",
        ] {
            assert!(
                res.header(name).is_some(),
                "{name} on status {}",
                res.status
            );
        }
    }
}

#[test]
fn each_response_gets_its_own_nonce_and_id() {
    let host = host();
    let first = send_to(&host, request(Method::GET, "/"));
    let second = send_to(&host, request(Method::GET, "/"));
    assert_ne!(
        first.header("content-security-policy"),
        second.header("content-security-policy")
    );
    assert_ne!(
        first.header("lf-request-id"),
        second.header("lf-request-id")
    );
    assert!(!second.text().contains(FIRST_NONCE));
}

#[test]
fn an_inbound_request_id_is_never_adopted() {
    for inbound in [
        "0190A0B1-C2D3-4E4F-8A5B-6C7D8E9F0A1B",
        FIRST_REQUEST_ID,
        "not-a-uuid",
        "0190a0b1-c2d3-4e4f-8a5b-6c7d8e9f0a1b\",\"x",
    ] {
        let mut req = request(Method::GET, "/api/v1/unrouted");
        req.headers_mut()
            .insert("x-request-id", inbound.parse().unwrap());
        let res = send(req);
        assert_eq!(
            res.header("lf-request-id"),
            Some(FIRST_REQUEST_ID),
            "{inbound}"
        );
        assert_eq!(
            res.json()["error"]["requestId"],
            FIRST_REQUEST_ID,
            "{inbound}"
        );
    }
    // A replayed id: the second request gets a new one all the same.
    let host = host();
    let first = send_to(&host, request(Method::GET, "/"));
    let mut replay = request(Method::GET, "/");
    replay
        .headers_mut()
        .insert("x-request-id", FIRST_REQUEST_ID.parse().unwrap());
    let second = send_to(&host, replay);
    assert_ne!(
        first.header("lf-request-id"),
        second.header("lf-request-id")
    );
}

/// No secure randomness, or less than asked for: a 500 with the nil id and
/// no nonce, never an id or a nonce with predictable bytes.
#[test]
fn without_randomness_the_request_fails_closed() {
    // 0 bytes: no id; 12 bytes: the id, then only 2 of the nonce's 16.
    for entropy in [0, 5, 12, 25] {
        let host = Arc::new(TestHost::new(FakeHost::new()).with_entropy(entropy));
        let res = send_to(&host, request(Method::GET, "/"));
        assert_error(&res, 500, "internal");
        assert_eq!(res.header("lf-request-id"), Some(RequestId::NONE));
        let csp = res.header("content-security-policy").unwrap_or_default();
        assert!(csp.contains("style-src 'self'; "), "{csp}");
        assert!(!csp.contains("nonce"), "{csp}");
        assert!(!res.text().contains("console"), "{entropy}: {}", res.text());
        let lines = host.lines();
        assert_eq!(lines.len(), 1);
        assert!(lines[0].contains("\"cause\":\"random\""), "{}", lines[0]);
    }
    // 26 bytes are exactly enough: id and nonce.
    let host = Arc::new(TestHost::new(FakeHost::new()).with_entropy(26));
    let res = send_to(&host, request(Method::GET, "/"));
    assert_eq!(res.status, 200);
    assert_eq!(res.header("lf-request-id"), Some(FIRST_REQUEST_ID));
}

#[test]
fn an_error_is_the_envelope_with_the_request_id() {
    let res = send(from_own_page(request(Method::GET, "/api/v1/unrouted")));
    assert_error(&res, 404, "not-found");
    assert_eq!(
        res.json(),
        serde_json::json!({ "error": {
            "code": "not-found",
            "message": "not found",
            "requestId": FIRST_REQUEST_ID,
        }})
    );
}

fn with_length(mut req: Request<Body>, length: usize) -> Request<Body> {
    req.headers_mut()
        .insert("content-length", length.to_string().parse().unwrap());
    req
}

#[test]
fn a_body_above_the_cap_is_refused_before_routing() {
    let res = send(with_length(
        request(Method::POST, "/api/v1/chat"),
        MAX_BODY_BYTES + 1,
    ));
    assert_error(&res, 413, "invalid");
    assert_eq!(res.json()["error"]["message"], "request body too large");

    let mut flagged = request(Method::POST, "/api/v1/chat");
    flagged.extensions_mut().insert(BodyTooLarge);
    assert_error(&send(flagged), 413, "invalid");

    // At the cap is fine: the route decides.
    let res = send(with_length(
        from_own_page(request(Method::POST, "/api/v1/chat")),
        MAX_BODY_BYTES,
    ));
    assert_error(&res, 404, "not-found");
}

#[test]
fn a_malformed_setting_answers_500_without_its_value() {
    let host = Arc::new(TestHost::new(
        FakeHost::new().config("origin", "https://secret-value.example/"),
    ));
    let res = send_to(&host, request(Method::GET, "/"));
    assert_error(&res, 500, "internal");
    assert!(!res.text().contains("secret-value"));
    assert!(!res.text().contains("origin"));
    let lines = host.lines();
    assert_eq!(lines.len(), 1);
    assert!(
        lines[0].contains("\"cause\":\"settings.origin\""),
        "{}",
        lines[0]
    );
    assert!(!lines[0].contains("secret-value"), "{}", lines[0]);
}

#[test]
fn a_valid_setting_lets_the_request_through() {
    let host = Arc::new(TestHost::new(
        FakeHost::new().config("origin", "https://portal.example.com"),
    ));
    assert_eq!(send_to(&host, request(Method::GET, "/")).status, 200);
}
