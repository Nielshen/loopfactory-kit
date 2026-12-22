//! The embedded UI through the whole frame: files, the `index.html`
//! fallback, `/api`, caching, methods, and paths that try to step outside.

mod common;

use axum::http::Method;
use common::{FIRST_NONCE, assert_error, from_own_page, get, request, send};
use portal::http::static_files::{CACHE_IMMUTABLE, CACHE_NO_STORE, CACHE_REVALIDATE};

fn index_with_first_nonce() -> String {
    format!("<!doctype html><meta name=\"lf-style-nonce\" content=\"{FIRST_NONCE}\">console")
}

#[test]
fn the_root_serves_index_html_with_the_nonce_and_no_store() {
    let res = get("/");
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(res.text(), index_with_first_nonce());
    assert_eq!(res.header("cache-control"), Some(CACHE_NO_STORE));
    let csp = res.header("content-security-policy").unwrap();
    assert!(csp.contains(&format!("'nonce-{FIRST_NONCE}'")), "{csp}");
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
        assert_eq!(res.text(), index_with_first_nonce(), "{path}");
        assert_eq!(res.header("cache-control"), Some(CACHE_NO_STORE), "{path}");
    }
}

#[test]
fn the_query_does_not_change_the_route() {
    let res = get("/chat?als=jonas");
    assert_eq!(res.status, 200);
    assert_eq!(res.text(), index_with_first_nonce());
}

#[test]
fn a_missing_file_is_a_404_not_the_ui() {
    assert_error(&get("/missing.js"), 404, "not-found");
    assert_error(&get("/robots.txt"), 404, "not-found");
}

#[test]
fn a_missing_hashed_asset_is_a_404_even_without_an_extension() {
    // An old chunk must not come back as HTML that the browser then caches.
    assert_error(&get("/assets/index-old999.js"), 404, "not-found");
    assert_error(&get("/assets/chunk"), 404, "not-found");
}

#[test]
fn hashed_assets_are_immutable() {
    for path in ["/assets/index-abc123.js", "/assets/index-def456.css"] {
        assert_eq!(get(path).header("cache-control"), Some(CACHE_IMMUTABLE));
    }
    assert_eq!(CACHE_IMMUTABLE, "public, max-age=31536000, immutable");
}

#[test]
fn other_files_are_revalidated() {
    for path in ["/favicon.svg", "/theme.js"] {
        assert_eq!(
            get(path).header("cache-control"),
            Some(CACHE_REVALIDATE),
            "{path}"
        );
    }
}

#[test]
fn api_paths_never_get_a_file() {
    for (method, path) in [
        (Method::GET, "/api"),
        (Method::GET, "/api/"),
        (Method::GET, "/api/v1/unrouted"),
        (Method::GET, "/api/no-extension"),
        (Method::GET, "/api/file.json"),
        (Method::POST, "/api/v1/chat"),
        (Method::DELETE, "/api/v1/unrouted"),
        (Method::GET, "/%61pi/v1/session"),
    ] {
        let res = send(from_own_page(request(method.clone(), path)));
        assert_error(&res, 404, "not-found");
        assert_eq!(
            res.json()["error"]["message"],
            "not found",
            "{method} {path}"
        );
    }
}

#[test]
fn paths_that_only_start_like_api_are_ui_routes() {
    let res = get("/apis");
    assert_eq!(res.status, 200);
    assert_eq!(res.text(), index_with_first_nonce());
}

#[test]
fn head_has_the_headers_without_the_body() {
    for path in ["/assets/index-abc123.js", "/", "/missing.js"] {
        let res = send(request(Method::HEAD, path));
        assert!(res.header("cache-control").is_some(), "{path}");
        assert!(res.header("content-security-policy").is_some(), "{path}");
        assert!(res.body.is_empty(), "{path}");
        let whole = get(path).body.len().to_string();
        assert_eq!(res.header("content-length"), Some(whole.as_str()), "{path}");
    }
    assert_eq!(send(request(Method::HEAD, "/")).status, 200);
}

#[test]
fn files_accept_only_get_and_head() {
    for method in [Method::POST, Method::PUT, Method::DELETE, Method::PATCH] {
        let res = send(request(method.clone(), "/index.html"));
        assert_error(&res, 405, "invalid");
        assert_eq!(res.header("allow"), Some("GET, HEAD"), "{method}");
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
        "/../index.html",
        "/assets/../index.html",
        "/api/%2e%2e/index.html",
    ] {
        let res = get(path);
        assert_error(&res, 400, "invalid");
        assert_eq!(res.json()["error"]["message"], "bad path", "{path}");
    }
}
