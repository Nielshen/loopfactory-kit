//! The CSRF matrix: method × `Sec-Fetch-Site` × `Origin` × `X-LF-CSRF` ×
//! `Content-Type`, through the whole frame, on `/api` and `/auth/logout`;
//! and the navigation rules of `/auth/login` and `/auth/callback`.
//!
//! The expected answer of each cell comes from [`allowed`], the rule of
//! section 5.1 written out once more, independent of `src/http/csrf.rs`.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request};
use common::{Answer, assert_error, send_to};
use portal::ambient::fake::TestHost;
use portal::kit::fake::{FakeBus, FakeHost};
use portal::platform::wire::{IDENTITY_LOGIN_BEGIN, IDENTITY_LOGOUT};
use serde_json::json;

const ORIGIN: &str = "https://console.example.com";

const METHODS: [&str; 7] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const SITES: [Option<&str>; 6] = [
    None,
    Some("same-origin"),
    Some("same-site"),
    Some("cross-site"),
    Some("none"),
    Some("Same-Origin"),
];
const ORIGINS: [Option<&str>; 6] = [
    None,
    Some(ORIGIN),
    Some("null"),
    Some("https://evil.example"),
    Some("https://console.example.com.evil.example"),
    Some("http://console.example.com"),
];
const CSRF: [Option<&str>; 4] = [None, Some("1"), Some("0"), Some("true")];
const TYPES: [Option<&str>; 6] = [
    None,
    Some("application/json"),
    Some("application/json; charset=utf-8"),
    Some("text/plain"),
    Some("application/x-www-form-urlencoded"),
    Some("multipart/form-data; boundary=x"),
];

/// One cell of the matrix.
#[derive(Debug, Clone, Copy)]
struct Cell {
    method: &'static str,
    site: Option<&'static str>,
    origin: Option<&'static str>,
    csrf: Option<&'static str>,
    content_type: Option<&'static str>,
}

/// The rule, written out: same origin by Fetch Metadata, or by `Origin`
/// when the browser sent no Fetch Metadata and the console's origin is
/// configured; writes also need the header and a JSON body.
fn allowed(cell: Cell, configured: Option<&str>) -> bool {
    let same_origin = match cell.site {
        Some(site) => site == "same-origin",
        None => configured.is_some() && cell.origin == configured,
    };
    let read = matches!(cell.method, "GET" | "HEAD");
    let json = cell
        .content_type
        .is_some_and(|t| t.split(';').next() == Some("application/json"));
    same_origin && (read || (cell.csrf == Some("1") && json))
}

fn cells() -> impl Iterator<Item = Cell> {
    METHODS
        .into_iter()
        .flat_map(|method| SITES.into_iter().map(move |site| (method, site)))
        .flat_map(|(method, site)| {
            ORIGINS
                .into_iter()
                .map(move |origin| (method, site, origin))
        })
        .flat_map(|(method, site, origin)| {
            CSRF.into_iter()
                .map(move |csrf| (method, site, origin, csrf))
        })
        .flat_map(|(method, site, origin, csrf)| {
            TYPES.into_iter().map(move |content_type| Cell {
                method,
                site,
                origin,
                csrf,
                content_type,
            })
        })
}

fn request(path: &str, cell: Cell, cookie: Option<&str>) -> Request<Body> {
    let mut builder = Request::builder()
        .method(Method::from_bytes(cell.method.as_bytes()).unwrap())
        .uri(path);
    for (name, value) in [
        ("sec-fetch-site", cell.site),
        ("origin", cell.origin),
        ("x-lf-csrf", cell.csrf),
        ("content-type", cell.content_type),
        ("cookie", cookie),
    ] {
        if let Some(value) = value {
            builder = builder.header(name, value);
        }
    }
    builder.body(Body::empty()).unwrap()
}

fn identity() -> FakeBus {
    FakeBus::default()
        .on(&IDENTITY_LOGOUT.subject(), |_| {
            Ok(serde_json::to_vec(&json!({ "value": {} })).unwrap())
        })
        .on(&IDENTITY_LOGIN_BEGIN.subject(), |_| {
            Ok(serde_json::to_vec(&json!({ "value": {
                "loginId": "fx-login-default",
                "authorizeUrl": "https://login.example.test/authorize",
                "expiresAt": "2026-12-18T09:40:00Z",
            }}))
            .unwrap())
        })
}

fn host(configured: Option<&str>) -> Arc<TestHost> {
    let kit = FakeHost::new().with_bus(identity());
    let kit = match configured {
        Some(origin) => kit.with_config("origin", origin),
        None => kit,
    };
    Arc::new(TestHost::new(kit))
}

fn assert_refused(answer: &Answer, what: &str) {
    assert_error(answer, 403, "forbidden");
    assert!(answer.headers.get("set-cookie").is_none(), "{what}");
}

/// On a path of `/api` without a route, a request that passes is the
/// fallback's 404, and one that does not is 403, before any routing. (A `HEAD`
/// answer has no body, so the status is what each cell compares.)
#[test]
fn the_api_matrix() {
    for configured in [Some(ORIGIN), None] {
        let mut counted = [0usize; 2];
        for cell in cells() {
            let host = host(configured);
            let res = send_to(&host, request("/api/v1/no-route", cell, None));
            let what = format!("{cell:?} with origin {configured:?}");
            if allowed(cell, configured) {
                counted[0] += 1;
                assert_eq!(res.status, 404, "{what}");
            } else {
                counted[1] += 1;
                assert_eq!(res.status, 403, "{what}");
                let line = &host.lines()[0];
                assert!(line.contains("\"cause\":\"csrf."), "{what}: {line}");
            }
        }
        assert!(counted[0] > 100 && counted[1] > 1000, "{counted:?}");
    }
}

/// The same rules for `/auth/logout`, the one write outside `/api`. A
/// refused logout never reaches `identity`, and keeps the cookie.
#[test]
fn the_logout_matrix() {
    let cookie = Some("__Host-lf_session=fx-default-owner-0001");
    for cell in cells().filter(|cell| cell.method == "POST") {
        let host = host(Some(ORIGIN));
        let res = send_to(&host, request("/auth/logout", cell, cookie));
        if allowed(cell, Some(ORIGIN)) {
            assert_eq!(res.status, 200, "{cell:?}");
            assert_eq!(host.kit.bus.calls().len(), 1, "{cell:?}");
        } else {
            assert_refused(&res, &format!("{cell:?}"));
            assert!(host.kit.bus.calls().is_empty(), "{cell:?}");
        }
    }
}

fn get_with(host: &Arc<TestHost>, path: &str, headers: &[(&str, &str)]) -> Answer {
    let mut builder = Request::builder().method(Method::GET).uri(path);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    send_to(host, builder.body(Body::empty()).unwrap())
}

/// `/auth/login` is a navigation from the console itself, or typed in;
/// never started from another site.
#[test]
fn login_starts_only_from_this_origin_or_the_address_bar() {
    for (headers, started) in [
        (&[("sec-fetch-site", "same-origin")][..], true),
        (&[("sec-fetch-site", "none")][..], true),
        (&[("sec-fetch-site", "cross-site")][..], false),
        (&[("sec-fetch-site", "same-site")][..], false),
        (&[][..], false),
        (&[("origin", ORIGIN)][..], true),
        (&[("origin", "https://evil.example")][..], false),
        (
            &[("sec-fetch-site", "none"), ("sec-fetch-site", "none")][..],
            false,
        ),
    ] {
        let host = host(Some(ORIGIN));
        let res = get_with(&host, "/auth/login?return_to=%2F", headers);
        if started {
            assert_eq!(res.status, 303, "{headers:?}");
        } else {
            assert_refused(&res, &format!("{headers:?}"));
            assert!(host.kit.bus.calls().is_empty(), "{headers:?}");
        }
    }
}

/// `/auth/callback` is the one route another site may send a browser to,
/// as a top-level navigation only. Refused requests never get as far as
/// the login cookie (the 401 shows a request got through to it).
#[test]
fn the_callback_takes_a_cross_site_navigation_and_nothing_else() {
    for (headers, through) in [
        (
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ][..],
            true,
        ),
        (
            &[
                ("sec-fetch-site", "same-site"),
                ("sec-fetch-mode", "navigate"),
            ][..],
            true,
        ),
        (&[][..], true),
        (
            &[("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "cors")][..],
            false,
        ),
        (
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "no-cors"),
            ][..],
            false,
        ),
        (
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "iframe"),
            ][..],
            false,
        ),
        (
            &[
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-mode", "navigate"),
            ][..],
            false,
        ),
    ] {
        let host = host(Some(ORIGIN));
        let res = get_with(&host, "/auth/callback?code=c&state=s", headers);
        if through {
            assert_error(&res, 401, "unauthenticated");
        } else {
            assert_refused(&res, &format!("{headers:?}"));
            let line = &host.lines()[0];
            assert!(line.contains("\"cause\":\"csrf.navigation\""), "{line}");
        }
    }
}

/// The rules follow the decoded path: an encoded `/api` is `/api`.
#[test]
fn an_encoded_path_is_checked_like_the_plain_one() {
    for path in ["/%61pi/v1/session", "/%61%70%69", "/auth/%6cogout"] {
        let res = get_with(
            &host(Some(ORIGIN)),
            path,
            &[("sec-fetch-site", "cross-site")],
        );
        assert_refused(&res, path);
    }
}

/// The UI's files may be linked from anywhere.
#[test]
fn static_files_take_any_site() {
    for site in ["cross-site", "same-site", "none"] {
        let res = get_with(
            &host(Some(ORIGIN)),
            "/chat/offen",
            &[("sec-fetch-site", site)],
        );
        assert_eq!(res.status, 200, "{site}");
    }
}

/// A header sent twice is not trusted, whatever its values.
#[test]
fn a_repeated_header_is_refused() {
    let base = [
        ("sec-fetch-site", "same-origin"),
        ("x-lf-csrf", "1"),
        ("content-type", "application/json"),
    ];
    for repeated in ["sec-fetch-site", "x-lf-csrf", "content-type"] {
        let mut builder = Request::builder().method(Method::POST).uri("/api/v1/offen");
        for (name, value) in base {
            builder = builder.header(name, value);
        }
        let value = base.iter().find(|(n, _)| *n == repeated).unwrap().1;
        builder = builder.header(repeated, value);
        let res = send_to(&host(Some(ORIGIN)), builder.body(Body::empty()).unwrap());
        assert_refused(&res, repeated);
    }
}
