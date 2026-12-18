//! The auth routes through the whole frame, on a fake `identity`: the
//! cookie attribute snapshot, the callback's refusals, logout, the
//! `return_to` fuzz, and that the session handle never reaches a log line,
//! a URL or a body.

mod common;

use std::fmt::Write as _;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request};
use common::{Answer, assert_error, send_to};
use portal::ambient::fake::TestHost;
use portal::http::routes::auth::{HOME, return_to};
use portal::kit::KitError;
use portal::kit::fake::{BusCall, FakeBus, FakeHost};
use portal::platform::wire::{
    IDENTITY_LOGIN_BEGIN, IDENTITY_LOGIN_COMPLETE, IDENTITY_LOGOUT, OpSpec,
};
use proptest::prelude::*;
use serde_json::{Value, json};

const ORIGIN: &str = "https://console.example.com";
const LOGIN_ID: &str = "fx-login-default";
const STATE: &str = "fx-state";
const HANDLE: &str = "fx-default-owner-0001";
const AUTHORIZE: &str = "https://login.example.test/oauth/v2/authorize?client_id=console&state=fx-state&code_challenge=fx-challenge";
const END_SESSION: &str = "https://login.example.test/oidc/v1/end_session?client_id=console";

const SET_LOGIN: &str =
    "__Host-lf_login=fx-login-default; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax";
const CLEAR_LOGIN: &str = "__Host-lf_login=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax";
const SET_SESSION: &str =
    "__Host-lf_session=fx-default-owner-0001; Path=/; Secure; HttpOnly; SameSite=Strict";
const CLEAR_SESSION: &str =
    "__Host-lf_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict";

fn value(value: &Value) -> Vec<u8> {
    serde_json::to_vec(&json!({ "value": value })).unwrap()
}

fn refusal(code: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({ "error": { "code": code, "message": "fx" } })).unwrap()
}

/// `identity` as the default scenario has it: `login.begin` echoes the
/// `returnTo` into the login, `login.complete` accepts only the login id
/// and state it handed out and answers `complete_return_to`.
fn identity(complete_return_to: impl Into<String>) -> FakeBus {
    let complete_return_to = complete_return_to.into();
    FakeBus::default()
        .on(&IDENTITY_LOGIN_BEGIN.subject(), |_| {
            Ok(value(&json!({
                "loginId": LOGIN_ID,
                "authorizeUrl": AUTHORIZE,
                "expiresAt": "2026-12-18T09:40:00Z",
            })))
        })
        .on(&IDENTITY_LOGIN_COMPLETE.subject(), move |body| {
            let request: Value = serde_json::from_slice(body).unwrap();
            if request["loginId"] != LOGIN_ID || request["state"] != STATE {
                return Ok(refusal("unauthenticated"));
            }
            Ok(value(&json!({
                "handle": HANDLE,
                "returnTo": complete_return_to,
                "expiresAt": "2026-12-18T21:30:00Z",
                "idleExpiresAt": "2026-12-18T10:30:00Z",
            })))
        })
        .on(&IDENTITY_LOGOUT.subject(), |_| {
            Ok(value(&json!({ "endSessionUrl": END_SESSION })))
        })
}

fn host_with(bus: FakeBus) -> Arc<TestHost> {
    Arc::new(TestHost::new(
        FakeHost::new().with_config("origin", ORIGIN).with_bus(bus),
    ))
}

fn host() -> Arc<TestHost> {
    host_with(identity("/chat/offen"))
}

fn req(method: Method, uri: &str, headers: &[(&str, &str)]) -> Request<Body> {
    let mut builder = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    builder.body(Body::empty()).unwrap()
}

/// A navigation from the console's own page.
const SAME_ORIGIN_NAV: &[(&str, &str)] = &[
    ("sec-fetch-site", "same-origin"),
    ("sec-fetch-mode", "navigate"),
    ("sec-fetch-dest", "document"),
];

/// The return from the login provider: a cross-site top-level navigation.
fn from_provider(cookie: Option<&str>) -> Vec<(&str, &str)> {
    let mut headers = vec![
        ("sec-fetch-site", "cross-site"),
        ("sec-fetch-mode", "navigate"),
        ("sec-fetch-dest", "document"),
    ];
    if let Some(cookie) = cookie {
        headers.push(("cookie", cookie));
    }
    headers
}

/// A `fetch` from the console's own script, as the UI sends a write.
fn own_write(cookie: Option<&str>) -> Vec<(&str, &str)> {
    let mut headers = vec![
        ("sec-fetch-site", "same-origin"),
        ("sec-fetch-mode", "cors"),
        ("origin", ORIGIN),
        ("x-lf-csrf", "1"),
        ("content-type", "application/json"),
    ];
    if let Some(cookie) = cookie {
        headers.push(("cookie", cookie));
    }
    headers
}

fn login(host: &Arc<TestHost>, return_to: &str) -> Answer {
    let uri = format!("/auth/login?return_to={return_to}");
    send_to(host, req(Method::GET, &uri, SAME_ORIGIN_NAV))
}

fn callback(host: &Arc<TestHost>, query: &str, cookie: Option<&str>) -> Answer {
    let uri = format!("/auth/callback?{query}");
    send_to(host, req(Method::GET, &uri, &from_provider(cookie)))
}

const GOOD_QUERY: &str = "code=fx-code-default&state=fx-state";
const LOGIN_COOKIE: &str = "__Host-lf_login=fx-login-default";
const SESSION_COOKIE: &str = "__Host-lf_session=fx-default-owner-0001";

fn logout(host: &Arc<TestHost>, cookie: Option<&str>) -> Answer {
    send_to(host, req(Method::POST, "/auth/logout", &own_write(cookie)))
}

fn set_cookies(answer: &Answer) -> Vec<&str> {
    answer
        .headers
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap())
        .collect()
}

fn calls_to(host: &Arc<TestHost>, spec: &OpSpec) -> Vec<BusCall> {
    host.kit
        .bus
        .calls()
        .into_iter()
        .filter(|call| call.subject == spec.subject())
        .collect()
}

fn header<'a>(call: &'a BusCall, name: &str) -> Option<&'a str> {
    call.headers
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.as_str())
}

fn body(call: &BusCall) -> Value {
    serde_json::from_slice(&call.body).unwrap()
}

// ---------------------------------------------------------------------------
// The cookie attribute snapshot

/// Every `Set-Cookie` the portal can send, exactly.
#[test]
fn the_cookie_attribute_snapshot() {
    let host = host();
    assert_eq!(set_cookies(&login(&host, "/chat")), [SET_LOGIN]);
    assert_eq!(
        set_cookies(&callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE))),
        [SET_SESSION, CLEAR_LOGIN]
    );
    assert_eq!(
        set_cookies(&logout(&host, Some(SESSION_COOKIE))),
        [CLEAR_SESSION]
    );
}

/// What the snapshot means: `__Host-` rules, `HttpOnly`, and the
/// `SameSite` of each cookie.
#[test]
fn every_cookie_is_host_only_secure_and_http_only() {
    for cookie in [SET_LOGIN, CLEAR_LOGIN, SET_SESSION, CLEAR_SESSION] {
        let attributes: Vec<&str> = cookie.split("; ").skip(1).collect();
        assert!(cookie.starts_with("__Host-lf_"), "{cookie}");
        for needed in ["Path=/", "Secure", "HttpOnly"] {
            assert!(attributes.contains(&needed), "{cookie}");
        }
        assert!(
            !attributes
                .iter()
                .any(|a| a.to_ascii_lowercase().starts_with("domain")),
            "{cookie}"
        );
        let same_site = if cookie.starts_with("__Host-lf_session") {
            "SameSite=Strict"
        } else {
            "SameSite=Lax"
        };
        assert!(attributes.contains(&same_site), "{cookie}");
    }
}

// ---------------------------------------------------------------------------
// Login

#[test]
fn login_redirects_to_the_provider_and_sets_the_login_cookie() {
    let host = host();
    let res = login(&host, "%2Fchat%2Foffen%3Ftab%3D1");
    assert_eq!(res.status, 303, "{}", res.text());
    assert_eq!(res.header("location"), Some(AUTHORIZE));
    assert_eq!(res.header("cache-control"), Some("no-store"));
    let calls = calls_to(&host, &IDENTITY_LOGIN_BEGIN);
    assert_eq!(calls.len(), 1);
    assert_eq!(body(&calls[0]), json!({ "returnTo": "/chat/offen?tab=1" }));
    assert_eq!(header(&calls[0], "Lf-User-Initiated"), Some("1"));
    assert_eq!(header(&calls[0], "Lf-Session"), None);
    assert!(header(&calls[0], "Lf-Request-Id").is_some());
}

#[test]
fn login_without_a_usable_return_to_comes_back_home() {
    for return_to in [
        "",
        "%2F%2Fevil.example",
        "https%3A%2F%2Fevil.example",
        "%2Fauth%2Flogin",
    ] {
        let host = host();
        assert_eq!(login(&host, return_to).status, 303);
        let calls = calls_to(&host, &IDENTITY_LOGIN_BEGIN);
        assert_eq!(body(&calls[0]), json!({ "returnTo": HOME }), "{return_to}");
    }
    let absent = host();
    send_to(&absent, req(Method::GET, "/auth/login", SAME_ORIGIN_NAV));
    assert_eq!(
        body(&calls_to(&absent, &IDENTITY_LOGIN_BEGIN)[0]),
        json!({ "returnTo": HOME })
    );
    // Twice is ambiguous.
    let twice = host();
    login(&twice, "%2Fa&return_to=%2Fb");
    assert_eq!(
        body(&calls_to(&twice, &IDENTITY_LOGIN_BEGIN)[0]),
        json!({ "returnTo": HOME })
    );
}

#[test]
fn login_fails_without_identity_and_sets_no_cookie() {
    let host =
        host_with(FakeBus::default().fail(&IDENTITY_LOGIN_BEGIN.subject(), KitError::NoResponders));
    let res = login(&host, "%2F");
    assert_error(&res, 503, "unavailable");
    assert!(set_cookies(&res).is_empty(), "{:?}", set_cookies(&res));
    assert!(host.lines()[0].contains("\"cause\":\"auth.login-begin\""));
}

/// A login id that could add an attribute to the cookie is never set.
#[test]
fn a_login_id_that_breaks_the_cookie_is_refused() {
    let host = host_with(FakeBus::default().on(&IDENTITY_LOGIN_BEGIN.subject(), |_| {
        Ok(value(&json!({
            "loginId": "x;Domain=example.com",
            "authorizeUrl": AUTHORIZE,
            "expiresAt": "2026-12-18T09:40:00Z",
        })))
    }));
    let res = login(&host, "%2F");
    assert_error(&res, 502, "unavailable");
    assert!(set_cookies(&res).is_empty(), "{:?}", set_cookies(&res));
}

#[test]
fn a_head_never_starts_a_sign_in() {
    let host = host();
    let res = send_to(&host, req(Method::HEAD, "/auth/login", SAME_ORIGIN_NAV));
    assert_eq!(res.status, 405);
    assert!(
        host.kit.bus.calls().is_empty(),
        "{:?}",
        host.kit.bus.calls()
    );
}

// ---------------------------------------------------------------------------
// Callback

#[test]
fn the_callback_sets_the_session_and_lands_on_return_to() {
    let host = host();
    let res = callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE));
    assert_eq!(res.status, 303, "{}", res.text());
    assert_eq!(res.header("location"), Some("/chat/offen"));
    assert_eq!(res.header("cache-control"), Some("no-store"));
    let calls = calls_to(&host, &IDENTITY_LOGIN_COMPLETE);
    assert_eq!(calls.len(), 1);
    assert_eq!(
        body(&calls[0]),
        json!({ "loginId": LOGIN_ID, "code": "fx-code-default", "state": STATE })
    );
    assert_eq!(header(&calls[0], "Lf-User-Initiated"), Some("1"));
}

#[test]
fn a_callback_without_the_login_cookie_is_refused() {
    for cookie in [
        None,
        Some("lf_login=fx-login-default"),
        Some("__Host-lf_login="),
        Some("__Host-lf_login=a\"b"),
        Some("__Host-lf_login=fx-login-default; __Host-lf_login=fx-login-default"),
    ] {
        let host = host();
        let res = callback(&host, GOOD_QUERY, cookie);
        assert_error(&res, 401, "unauthenticated");
        assert_eq!(set_cookies(&res), [CLEAR_LOGIN], "{cookie:?}");
        assert!(host.kit.bus.calls().is_empty(), "{cookie:?}");
        assert!(
            host.lines()[0].contains("\"cause\":\"auth.callback.no-login-cookie\""),
            "{cookie:?}"
        );
    }
}

#[test]
fn a_callback_with_a_wrong_login_cookie_or_state_is_refused() {
    for (cookie, query) in [
        ("__Host-lf_login=fx-login-other", GOOD_QUERY),
        (LOGIN_COOKIE, "code=fx-code-default&state=fx-wrong-state"),
    ] {
        let host = host();
        let res = callback(&host, query, Some(cookie));
        assert_error(&res, 401, "unauthenticated");
        assert_eq!(set_cookies(&res), [CLEAR_LOGIN], "{cookie}");
        assert_eq!(calls_to(&host, &IDENTITY_LOGIN_COMPLETE).len(), 1);
    }
}

#[test]
fn a_callback_with_a_provider_error_or_a_bad_query_is_refused() {
    for (query, status, code) in [
        ("error=access_denied&state=fx-state", 401, "unauthenticated"),
        (
            "code=fx-code-default&state=fx-state&error=x",
            401,
            "unauthenticated",
        ),
        ("state=fx-state", 400, "invalid"),
        ("code=fx-code-default", 400, "invalid"),
        ("code=a&code=b&state=fx-state", 400, "invalid"),
        ("code=fx%20code&state=fx-state", 400, "invalid"),
        ("code=%ff&state=fx-state", 400, "invalid"),
    ] {
        let host = host();
        let res = callback(&host, query, Some(LOGIN_COOKIE));
        assert_error(&res, status, code);
        assert_eq!(set_cookies(&res), [CLEAR_LOGIN], "{query}");
        assert!(host.kit.bus.calls().is_empty(), "{query}");
    }
}

/// `identity` is the authority on `returnTo`, but the component checks it
/// again before it redirects.
#[test]
fn the_callback_checks_return_to_again() {
    let host = host_with(identity("/auth/login"));
    let res = callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE));
    assert_eq!(res.status, 303);
    assert_eq!(res.header("location"), Some(HOME));
    // Not a path at all: the reply is refused, and no session is set.
    let host = host_with(identity("//evil.example"));
    let res = callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE));
    assert_error(&res, 502, "unavailable");
    assert_eq!(set_cookies(&res), [CLEAR_LOGIN]);
}

// ---------------------------------------------------------------------------
// Logout

#[test]
fn logout_ends_the_session_and_clears_the_site() {
    let host = host();
    let res = logout(&host, Some(SESSION_COOKIE));
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(res.json(), json!({ "endSessionUrl": END_SESSION }));
    assert_eq!(res.header("content-type"), Some("application/json"));
    assert_eq!(
        res.header("clear-site-data"),
        Some("\"cache\", \"storage\"")
    );
    assert_eq!(res.header("cache-control"), Some("no-store"));
    assert_eq!(set_cookies(&res), [CLEAR_SESSION]);
    let calls = calls_to(&host, &IDENTITY_LOGOUT);
    assert_eq!(calls.len(), 1);
    assert_eq!(header(&calls[0], "Lf-Session"), Some(HANDLE));
    assert_eq!(header(&calls[0], "Lf-User-Initiated"), Some("1"));
}

#[test]
fn logout_without_a_session_is_already_done() {
    for cookie in [None, Some("__Host-lf_session=short")] {
        let host = host();
        let res = logout(&host, cookie);
        assert_eq!(res.status, 200);
        assert_eq!(res.json(), json!({}));
        assert_eq!(set_cookies(&res), [CLEAR_SESSION]);
        assert!(res.header("clear-site-data").is_some());
        assert!(
            host.kit.bus.calls().is_empty(),
            "{:?}",
            host.kit.bus.calls()
        );
    }
    let host = host_with(FakeBus::default().on(&IDENTITY_LOGOUT.subject(), |_| {
        Ok(refusal("unauthenticated"))
    }));
    let res = logout(&host, Some(SESSION_COOKIE));
    assert_eq!(res.status, 200);
    assert_eq!(set_cookies(&res), [CLEAR_SESSION]);
}

/// A logout `identity` did not confirm is not reported as done, and the
/// cookie stays, so the person can try again.
#[test]
fn a_failed_logout_keeps_the_cookie() {
    let host = host_with(FakeBus::default().fail(&IDENTITY_LOGOUT.subject(), KitError::Timeout));
    let res = logout(&host, Some(SESSION_COOKIE));
    assert_error(&res, 504, "timeout");
    assert!(set_cookies(&res).is_empty(), "{:?}", set_cookies(&res));
    assert_eq!(res.header("clear-site-data"), None);
}

#[test]
fn logout_is_post_only() {
    let host = host();
    let res = send_to(
        &host,
        req(
            Method::GET,
            "/auth/logout",
            &own_write(Some(SESSION_COOKIE)),
        ),
    );
    assert_eq!(res.status, 405);
    assert!(
        host.kit.bus.calls().is_empty(),
        "{:?}",
        host.kit.bus.calls()
    );
}

// ---------------------------------------------------------------------------
// The handle never leaves the cookie and the `Lf-Session` header

#[test]
fn the_handle_never_reaches_a_log_line_a_url_or_a_body() {
    let host = host();
    let answers = [
        login(&host, "%2Fchat"),
        callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE)),
        logout(&host, Some(SESSION_COOKIE)),
        send_to(
            &host,
            req(
                Method::GET,
                "/api/v1/session",
                &own_write(Some(SESSION_COOKIE)),
            ),
        ),
    ];
    // It was there to be leaked: the callback set it.
    assert!(set_cookies(&answers[1])[0].contains(HANDLE));

    for answer in &answers {
        assert_no_handle_in(answer);
    }
    let lines = host.lines();
    assert_eq!(lines.len(), answers.len());
    for line in &lines {
        assert!(!line.contains(HANDLE), "{line}");
        assert!(!line.contains("owner-0001"), "{line}");
    }
    assert_handle_only_in_lf_session(&host);
}

/// The answer's body and its headers but `Set-Cookie` do not hold the
/// handle.
fn assert_no_handle_in(answer: &Answer) {
    assert!(!answer.text().contains(HANDLE), "{}", answer.text());
    for (name, value) in &answer.headers {
        if name != "set-cookie" {
            assert!(!value.to_str().unwrap().contains(HANDLE), "{name}");
        }
    }
}

/// No bus call holds the handle but in its `Lf-Session` header.
fn assert_handle_only_in_lf_session(host: &TestHost) {
    for call in host.kit.bus.calls() {
        assert!(!call.subject.contains(HANDLE), "{}", call.subject);
        assert!(!String::from_utf8_lossy(&call.body).contains(HANDLE));
        for (name, value) in &call.headers {
            assert!(name == "Lf-Session" || !value.contains(HANDLE), "{name}");
        }
    }
}

// ---------------------------------------------------------------------------
// The `return_to` fuzz

/// What a browser does with a `Location` that is a safe `return_to`: it
/// resolves it against the console's origin, so it must be an absolute
/// path that no browser reads as `//authority`. WHATWG URL parsing drops
/// tabs and newlines, trims C0 controls and spaces, and reads `\` as `/`
/// for `https`; none of those may appear.
fn stays_on_this_origin(location: &str) -> bool {
    let bytes = location.as_bytes();
    bytes.first() == Some(&b'/')
        && !matches!(bytes.get(1), Some(b'/' | b'\\'))
        && bytes
            .iter()
            .all(|b| (0x21..=0x7e).contains(b) && *b != b'\\')
}

fn percent_encode(raw: &str) -> String {
    raw.bytes().fold(String::new(), |mut out, b| {
        write!(out, "%{b:02X}").unwrap();
        out
    })
}

/// Strings made of the characters that matter to a URL parser, plus any.
fn tricky() -> impl Strategy<Value = String> {
    let atoms = prop::sample::select(vec![
        "/",
        "//",
        "\\",
        ".",
        "..",
        "%",
        "%2f",
        "%2F",
        "%5c",
        "%2e",
        "?",
        "#",
        ":",
        "@",
        " ",
        "\t",
        "\n",
        "\r",
        "\u{0}",
        "\u{7f}",
        "auth",
        "api",
        "login",
        "evil.example",
        "https:",
        "javascript:",
        "a",
        "Z",
        "9",
        "-",
        "~",
        "ü",
        "\u{2028}",
        "\u{feff}",
    ]);
    prop_oneof![
        prop::collection::vec(atoms, 0..12).prop_map(|parts| parts.concat()),
        any::<String>(),
        "/[ -~]{0,40}",
    ]
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 512,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    /// Whatever comes in, what goes out is the input unchanged or `/`, and
    /// it stays on this origin.
    #[test]
    fn return_to_only_ever_keeps_a_path_on_this_origin(candidate in tricky()) {
        let out = return_to(Some(&candidate));
        prop_assert!(out == candidate || out == HOME, "{candidate:?} -> {out:?}");
        prop_assert!(stays_on_this_origin(&out), "{candidate:?} -> {out:?}");
        prop_assert!(out.len() <= 2048);
        let path = out.split(['?', '#']).next().unwrap_or_default();
        for area in ["/auth", "/api"] {
            prop_assert!(path != area && !path.starts_with(&format!("{area}/")), "{out:?}");
        }
    }

    /// Through the whole frame: the `returnTo` that reaches `identity`
    /// from `GET /auth/login?return_to=…`, however the query is encoded.
    #[test]
    fn the_login_route_sends_identity_only_a_safe_return_to(candidate in tricky(), encoded in any::<bool>()) {
        let host = host();
        let query = if encoded { percent_encode(&candidate) } else { candidate.clone() };
        let uri = format!("/auth/login?return_to={query}");
        let Ok(request) = Request::builder().method(Method::GET).uri(&uri).header("sec-fetch-site", "same-origin").body(Body::empty()) else {
            // Not a URI at all: no request reaches the component.
            return Ok(());
        };
        let res = send_to(&host, request);
        if res.status == 303 {
            let calls = calls_to(&host, &IDENTITY_LOGIN_BEGIN);
            let sent = body(&calls[0])["returnTo"].as_str().unwrap_or_default().to_owned();
            prop_assert!(stays_on_this_origin(&sent), "{uri:?} -> {sent:?}");
            if encoded {
                prop_assert!(sent == candidate || sent == HOME, "{candidate:?} -> {sent:?}");
            }
        } else {
            // A path the frame refuses before routing (never here: the
            // path is fixed) would be 400; anything else is a fault.
            prop_assert!(false, "{uri:?}: {}", res.status);
        }
    }

    /// The callback redirects only to a safe place, whatever `identity`
    /// answers.
    #[test]
    fn the_callback_redirects_only_on_this_origin(candidate in tricky()) {
        let host = host_with(identity(candidate.clone()));
        let res = callback(&host, GOOD_QUERY, Some(LOGIN_COOKIE));
        if res.status == 303 {
            let location = res.header("location").unwrap_or_default();
            prop_assert!(stays_on_this_origin(location), "{candidate:?} -> {location:?}");
            prop_assert!(location == candidate || location == HOME);
        } else {
            prop_assert_eq!(res.status, 502, "{:?}", candidate);
            prop_assert!(res.header("location").is_none());
        }
    }
}
