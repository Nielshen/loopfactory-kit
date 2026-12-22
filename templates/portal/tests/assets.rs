//! Compressed assets: content negotiation, identical bytes after inflating,
//! and what `build.rs` embedded from `web/dist` when it was there.

mod common;

use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::Path;

use axum::body::{Body, to_bytes};
use axum::http::header::ACCEPT_ENCODING;
use axum::http::{HeaderMap, HeaderValue, Method, Request};
use common::{Answer, FIRST_NONCE, assert_error, host};
use flate2::Compression;
use flate2::write::GzEncoder;
use portal::assets::{ASSETS, Asset, Encoding, InflateError, Inflated};
use portal::http::static_files::{CACHE_IMMUTABLE, CACHE_NO_STORE, CACHE_REVALIDATE, accepts_gzip};
use portal::kit::fake::block_on;

/// A script large enough to compress well.
fn script() -> Vec<u8> {
    "export const greeting = (name) => `Hallo, ${name}!`;\n"
        .repeat(200)
        .into_bytes()
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

fn leak(bytes: Vec<u8>) -> &'static [u8] {
    Box::leak(bytes.into_boxed_slice())
}

const INDEX: &[u8] =
    b"<!doctype html><meta name=\"lf-style-nonce\" content=\"__LF_STYLE_NONCE__\">console";

fn assets() -> &'static [Asset] {
    let stored = leak(gzip(&script()));
    let mut broken = gzip(&script());
    broken.truncate(broken.len() / 2);
    Box::leak(Box::new([
        Asset {
            path: "/index.html",
            content_type: "text/html; charset=utf-8",
            body: leak(gzip(INDEX)),
            encoding: Encoding::Gzip,
            inflated: Inflated::new(),
        },
        Asset {
            path: "/assets/app-abc123.js",
            content_type: "text/javascript; charset=utf-8",
            body: stored,
            encoding: Encoding::Gzip,
            inflated: Inflated::new(),
        },
        Asset {
            path: "/assets/app-abc123.css",
            content_type: "text/css; charset=utf-8",
            body: b"body{}",
            encoding: Encoding::Identity,
            inflated: Inflated::new(),
        },
        Asset {
            path: "/theme.js",
            content_type: "text/javascript; charset=utf-8",
            body: stored,
            encoding: Encoding::Gzip,
            inflated: Inflated::new(),
        },
        Asset {
            path: "/assets/broken-abc123.js",
            content_type: "text/javascript; charset=utf-8",
            body: leak(broken),
            encoding: Encoding::Gzip,
            inflated: Inflated::new(),
        },
    ]))
}

fn send(method: Method, path: &str, accept_encoding: Option<&str>) -> Answer {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(value) = accept_encoding {
        builder = builder.header(ACCEPT_ENCODING, value);
    }
    let request = builder.body(Body::empty()).unwrap();
    block_on(async {
        let response = portal::http::handle(host(), assets(), request).await;
        let (parts, body) = response.into_parts();
        let body = to_bytes(body, usize::MAX).await.unwrap().to_vec();
        Answer {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body,
        }
    })
}

fn get(path: &str, accept_encoding: Option<&str>) -> Answer {
    send(Method::GET, path, accept_encoding)
}

fn inflate(bytes: &[u8]) -> Vec<u8> {
    Asset {
        path: "/x",
        content_type: "application/octet-stream",
        body: leak(bytes.to_vec()),
        encoding: Encoding::Gzip,
        inflated: Inflated::new(),
    }
    .decoded()
    .unwrap()
    .to_vec()
}

#[test]
fn a_client_that_accepts_gzip_gets_the_stored_bytes() {
    let res = get("/assets/app-abc123.js", Some("gzip, deflate, br, zstd"));
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-encoding"), Some("gzip"));
    assert_eq!(res.header("vary"), Some("accept-encoding"));
    assert_eq!(
        res.header("content-type"),
        Some("text/javascript; charset=utf-8")
    );
    assert_eq!(res.header("cache-control"), Some(CACHE_IMMUTABLE));
    assert!(res.body.len() < script().len() / 4, "{}", res.body.len());
    assert_eq!(inflate(&res.body), script());
}

#[test]
fn a_client_without_gzip_gets_identical_bytes_inflated() {
    for accept in [None, Some(""), Some("identity"), Some("br, deflate")] {
        let res = get("/assets/app-abc123.js", accept);
        assert_eq!(res.status, 200, "{accept:?}");
        assert_eq!(res.header("content-encoding"), None, "{accept:?}");
        assert_eq!(res.header("vary"), Some("accept-encoding"), "{accept:?}");
        assert_eq!(res.body, script(), "{accept:?}");
    }
}

#[test]
fn files_outside_assets_negotiate_too() {
    let res = get("/theme.js", Some("gzip"));
    assert_eq!(res.header("content-encoding"), Some("gzip"));
    assert_eq!(res.header("cache-control"), Some(CACHE_REVALIDATE));
    let res = get("/theme.js", None);
    assert_eq!(res.header("content-encoding"), None);
    assert_eq!(res.body, script());
}

#[test]
fn an_identity_file_never_names_an_encoding_or_varies() {
    let res = get("/assets/app-abc123.css", Some("gzip"));
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-encoding"), None);
    assert_eq!(res.header("vary"), None);
    assert_eq!(res.body, b"body{}");
}

#[test]
fn index_html_is_always_inflated_for_its_nonce() {
    for path in ["/", "/chat"] {
        let res = get(path, Some("gzip"));
        assert_eq!(res.status, 200, "{path}");
        assert_eq!(res.header("content-encoding"), None, "{path}");
        assert_eq!(res.header("vary"), None, "{path}");
        assert_eq!(res.header("cache-control"), Some(CACHE_NO_STORE), "{path}");
        assert_eq!(
            res.text(),
            format!(
                "<!doctype html><meta name=\"lf-style-nonce\" content=\"{FIRST_NONCE}\">console"
            ),
            "{path}"
        );
    }
}

#[test]
fn head_names_the_encoding_without_a_body() {
    let res = send(Method::HEAD, "/assets/app-abc123.js", Some("gzip"));
    assert_eq!(res.status, 200);
    assert_eq!(res.header("content-encoding"), Some("gzip"));
    assert_eq!(res.header("vary"), Some("accept-encoding"));
    assert!(res.body.is_empty(), "{:?}", res.body);

    let res = send(Method::HEAD, "/assets/app-abc123.js", None);
    assert_eq!(res.header("content-encoding"), None);
    assert!(res.body.is_empty(), "{:?}", res.body);
}

/// A thousand slow clients without gzip hold one copy, not a thousand.
#[test]
fn every_client_gets_the_same_inflated_bytes() {
    for asset in assets() {
        if let (Ok(first), Ok(second)) = (asset.decoded(), asset.decoded()) {
            assert_eq!(first.as_ptr(), second.as_ptr(), "{}", asset.path);
        }
    }
}

#[test]
fn a_stored_body_that_does_not_inflate_is_a_500() {
    let res = get("/assets/broken-abc123.js", None);
    assert_error(&res, 500, "internal");
    assert_eq!(res.header("content-encoding"), None);
}

#[test]
fn decoded_refuses_truncated_corrupt_and_trailing_bytes() {
    let whole = gzip(b"hello");
    let truncated = whole[..whole.len() - 4].to_vec();
    let mut corrupt = whole.clone();
    if let Some(byte) = corrupt.get_mut(12) {
        *byte ^= 0xff;
    }
    let mut trailing = whole.clone();
    trailing.extend_from_slice(b"junk");
    for (name, body) in [
        ("truncated", truncated),
        ("corrupt", corrupt),
        ("trailing", trailing),
        ("not gzip", b"hello".to_vec()),
    ] {
        let asset = Asset {
            path: "/x.js",
            content_type: "text/javascript; charset=utf-8",
            body: leak(body),
            encoding: Encoding::Gzip,
            inflated: Inflated::new(),
        };
        assert_eq!(asset.decoded().err(), Some(InflateError), "{name}");
    }
    let asset = Asset {
        path: "/x.js",
        content_type: "text/javascript; charset=utf-8",
        body: b"hello",
        encoding: Encoding::Identity,
        inflated: Inflated::new(),
    };
    assert_eq!(asset.decoded().unwrap().as_ref(), b"hello");
}

fn headers(values: &[&str]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for value in values {
        headers.append(ACCEPT_ENCODING, HeaderValue::from_str(value).unwrap());
    }
    headers
}

#[test]
fn accept_encoding_is_read_as_rfc_9110_says() {
    let cases: &[(&[&str], bool)] = &[
        (&[], false),
        (&[""], false),
        (&["gzip"], true),
        (&["GZIP"], true),
        (&["x-gzip"], true),
        (&["deflate, gzip;q=1.0, *;q=0.5"], true),
        (&["gzip;q=0.001"], true),
        (&["gzip ; Q=0.5"], true),
        (&["gzip;q=1.000"], true),
        (&["gzip;q=0"], false),
        (&["gzip;q=0.000"], false),
        (&["gzip;q=1.5"], false),
        (&["gzip;q=0.0001"], false),
        (&["gzip;q=abc"], false),
        (&["gzip;q="], false),
        (&["*"], true),
        (&["*;q=0"], false),
        (&["gzip;q=0, *"], false),
        (&["*;q=0, gzip"], true),
        (&["br", "gzip"], true),
        (&["br", "deflate"], false),
        (&["identity"], false),
        (&["gzipx"], false),
        (&["gzip;q=0", "gzip;q=0.5"], true),
    ];
    for (values, expected) in cases {
        assert_eq!(accepts_gzip(&headers(values)), *expected, "{values:?}");
    }
}

/// When `web/dist` was there at build time: each file once, no source
/// map, the frontend's scripts and styles compressed, and each gzip
/// inflating to the bytes of the file it stands for. The check job runs
/// this after the frontend build, so Bun's zlib is checked against
/// flate2.
#[test]
fn the_embedded_files_are_each_once_compressed_and_identical() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("web/dist");
    let mut paths = BTreeSet::new();
    for asset in ASSETS {
        assert!(paths.insert(asset.path), "{} twice", asset.path);
        assert!(
            Path::new(asset.path.strip_suffix(".gz").unwrap_or(asset.path))
                .extension()
                .is_none_or(|ext| ext != "map"),
            "{} is a source map",
            asset.path
        );
    }
    for asset in ASSETS {
        if let Some(original) = asset.path.strip_suffix(".gz") {
            assert!(
                !paths.contains(original),
                "{} is embedded beside its original",
                asset.path
            );
        }
        let text = [".js", ".css"].iter().any(|e| asset.path.ends_with(e));
        if asset.path.starts_with("/assets/") && text && asset.body.len() > 1024 {
            assert_eq!(asset.encoding, Encoding::Gzip, "{}", asset.path);
        }
        if asset.encoding == Encoding::Gzip {
            let decoded = asset.decoded().unwrap();
            let file = dist.join(asset.path.trim_start_matches('/'));
            if let Ok(original) = std::fs::read(&file) {
                assert!(decoded.as_ref() == original, "{} differs", asset.path);
            }
        }
    }
}
