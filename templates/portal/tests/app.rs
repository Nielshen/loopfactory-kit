//! The portal's routes on plain types: no runtime, no host.

// A failing index in a test is a failing test.
#![allow(clippy::indexing_slicing)]

use portal::assets::Asset;
use portal::kit::http::{Method, Request, Response};
use portal::{CACHE_IMMUTABLE, CACHE_REVALIDATE, CONTENT_SECURITY_POLICY, handle, secured};
use serde_json::{Value, json};

const ASSETS: &[Asset] = &[
    Asset {
        path: "/index.html",
        content_type: "text/html; charset=utf-8",
        body: b"<!doctype html>console",
    },
    Asset {
        path: "/assets/index-abc123.js",
        content_type: "text/javascript; charset=utf-8",
        body: b"js",
    },
    Asset {
        path: "/assets/index-def456.css",
        content_type: "text/css; charset=utf-8",
        body: b"css",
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
];

fn get(path: &str) -> Response {
    handle(ASSETS, Request::new(Method::Get, path))
}

fn json_body(res: &Response) -> Value {
    serde_json::from_slice(&res.body).unwrap_or(Value::Null)
}

fn assert_not_found_json(res: &Response) {
    assert_eq!(res.status, 404);
    assert_eq!(res.header("content-type"), Some("application/json"));
    assert_eq!(json_body(res)["error"]["code"], "not-found");
}

#[test]
fn the_root_serves_index_html() {
    let res = get("/");
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(res.body, b"<!doctype html>console");
}

#[test]
fn files_are_served_with_their_content_type() {
    let res = get("/assets/index-abc123.js");
    assert_eq!(res.status, 200);
    assert_eq!(
        res.header("content-type"),
        Some("text/javascript; charset=utf-8")
    );
    assert_eq!(res.body, b"js");

    let res = get("/favicon.svg");
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-type"), Some("image/svg+xml"));
}

#[test]
fn file_names_are_percent_decoded() {
    let res = get("/read%20me.txt");
    assert_eq!(res.status, 200);
    assert_eq!(res.body, b"spaced");
}

#[test]
fn ui_routes_fall_back_to_index_html() {
    for path in ["/chat", "/projekte/shop/monitoring", "/projekte/", "/index"] {
        let res = get(path);
        assert_eq!(res.status, 200, "{path}");
        assert_eq!(res.body, b"<!doctype html>console", "{path}");
        assert_eq!(
            res.header("cache-control"),
            Some(CACHE_REVALIDATE),
            "{path}"
        );
    }
}

#[test]
fn the_query_does_not_change_the_route() {
    let res = get("/chat?als=jonas");
    assert_eq!(res.status, 200);
    assert_eq!(res.body, b"<!doctype html>console");
}

#[test]
fn a_missing_file_is_a_404_not_the_ui() {
    assert_not_found_json(&get("/missing.js"));
    assert_not_found_json(&get("/robots.txt"));
}

#[test]
fn a_missing_hashed_asset_is_a_404_even_without_an_extension() {
    // An old chunk must not come back as HTML that the browser then caches.
    assert_not_found_json(&get("/assets/index-old999.js"));
    assert_not_found_json(&get("/assets/chunk"));
}

#[test]
fn hashed_assets_are_immutable() {
    for path in ["/assets/index-abc123.js", "/assets/index-def456.css"] {
        assert_eq!(get(path).header("cache-control"), Some(CACHE_IMMUTABLE));
    }
    assert_eq!(CACHE_IMMUTABLE, "public, max-age=31536000, immutable");
}

#[test]
fn everything_else_is_revalidated() {
    for path in ["/", "/index.html", "/favicon.svg", "/chat"] {
        assert_eq!(
            get(path).header("cache-control"),
            Some("no-cache"),
            "{path}"
        );
    }
}

#[test]
fn every_response_carries_the_security_headers() {
    let responses = [
        get("/"),
        get("/assets/index-abc123.js"),
        get("/favicon.svg"),
        get("/missing.js"),
        get("/api/v1/session"),
        get("/%2e%2e/secret"),
        handle(ASSETS, Request::new(Method::Post, "/")),
        secured(Response::error(413, "too-large", "request body too large")),
    ];
    for res in &responses {
        assert_eq!(
            res.header("content-security-policy"),
            Some(CONTENT_SECURITY_POLICY),
            "status {}",
            res.status
        );
        assert_eq!(res.header("x-content-type-options"), Some("nosniff"));
        assert_eq!(
            res.header("referrer-policy"),
            Some("strict-origin-when-cross-origin")
        );
    }
}

#[test]
fn the_csp_allows_only_the_own_origin() {
    let directives: Vec<&str> = CONTENT_SECURITY_POLICY.split(';').map(str::trim).collect();
    for wanted in [
        "default-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ] {
        assert!(directives.contains(&wanted), "missing {wanted}");
    }
    // Scripts fall back to `default-src 'self'`: no inline script, no eval.
    assert!(!CONTENT_SECURITY_POLICY.contains("unsafe-eval"));
    assert!(!CONTENT_SECURITY_POLICY.contains('*'));
    assert!(!directives.iter().any(|d| d.starts_with("script-src")));
    let inline: Vec<&&str> = directives
        .iter()
        .filter(|d| d.contains("'unsafe-inline'"))
        .collect();
    assert_eq!(inline, [&"style-src 'self' 'unsafe-inline'"]);
}

#[test]
fn api_is_reserved_with_a_json_404() {
    for (method, path) in [
        (Method::Get, "/api"),
        (Method::Get, "/api/"),
        (Method::Get, "/api/v1/session"),
        (Method::Get, "/api/no-extension"),
        (Method::Get, "/api/file.json"),
        (Method::Post, "/api/v1/chat"),
        (Method::Delete, "/api/v1/session"),
        (Method::Get, "/%61pi/v1/session"),
    ] {
        let res = handle(ASSETS, Request::new(method.clone(), path));
        assert_not_found_json(&res);
        assert_eq!(
            json_body(&res),
            json!({ "error": { "code": "not-found", "message": "no such route" } }),
            "{method:?} {path}"
        );
        assert_eq!(res.header("cache-control"), Some("no-store"), "{path}");
        assert_ne!(res.body, b"<!doctype html>console", "{path}");
    }
}

#[test]
fn paths_that_only_start_like_api_are_ui_routes() {
    let res = get("/apis");
    assert_eq!(res.status, 200);
    assert_eq!(res.body, b"<!doctype html>console");
}

#[test]
fn head_has_the_headers_without_the_body() {
    let res = handle(
        ASSETS,
        Request::new(Method::Head, "/assets/index-abc123.js"),
    );
    assert_eq!(res.status, 200);
    assert_eq!(res.header("cache-control"), Some(CACHE_IMMUTABLE));
    assert!(res.body.is_empty());
}

#[test]
fn files_accept_only_get_and_head() {
    for method in [
        Method::Post,
        Method::Put,
        Method::Delete,
        Method::Other("PATCH".into()),
    ] {
        let res = handle(ASSETS, Request::new(method.clone(), "/index.html"));
        assert_eq!(res.status, 405, "{method:?}");
        assert_eq!(res.header("allow"), Some("GET, HEAD"));
        assert_eq!(json_body(&res)["error"]["code"], "method");
    }
}

#[test]
fn paths_that_step_outside_are_refused() {
    for path in [
        "/%2e%2e/secret",
        "/assets/%2e%2e/index.html",
        "/a%2fb",
        "/a%5cb",
        "/%00",
        "/%zz",
        "/%c3",
        "/./index.html",
    ] {
        let res = get(path);
        assert_eq!(res.status, 400, "{path}");
        assert_eq!(json_body(&res)["error"]["code"], "path", "{path}");
    }
}
