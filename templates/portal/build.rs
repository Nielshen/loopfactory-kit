//! Embeds the built frontend (`web/dist`) into the server.
//!
//! Standard library only, and it reads only `web/dist`. A release build
//! without `web/dist` fails, so no server ships without its frontend; a
//! debug build (`cargo test`, `bun run dev`) embeds what `web/dist` holds,
//! or nothing, and the route tests bring their own files.
//!
//! Each file is embedded once. Where the frontend build left `<file>.gz`
//! beside `<file>` (`web/scripts/compress.ts`), only the gzip is embedded,
//! under `<file>`'s path and content type, as `Encoding::Gzip`. A `.gz`
//! without its original is an ordinary file. Source maps (`.map`) are
//! never embedded.

#![expect(
    clippy::disallowed_macros,
    clippy::disallowed_methods,
    reason = "a build script speaks to cargo on stdout and reads the environment cargo sets"
)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::{env, fs};

fn main() {
    let dist = Path::new("web/dist");
    println!("cargo::rerun-if-changed=web/dist");
    let release = env::var("PROFILE").as_deref() == Ok("release");

    let mut files = Vec::new();
    if dist.is_dir() {
        collect(dist, &mut files);
    } else if release {
        println!("cargo::error=web/dist is missing: run `bun run --cwd web build` first");
        return;
    }
    let Some(rels) = relative_paths(dist, &files) else {
        return;
    };
    let out = assets_source(dist, &rels);

    let Ok(out_dir) = env::var("OUT_DIR") else {
        println!("cargo::error=OUT_DIR is not set");
        return;
    };
    if let Err(e) = fs::write(Path::new(&out_dir).join("assets.rs"), out) {
        println!("cargo::error=cannot write assets.rs: {e}");
    }
}

/// Each file's path below `dist` with `/` as separator; `None` after an
/// error for a non-UTF-8 name.
fn relative_paths(dist: &Path, files: &[PathBuf]) -> Option<BTreeSet<String>> {
    let mut rels = BTreeSet::new();
    for file in files {
        let Ok(rel) = file.strip_prefix(dist) else {
            continue;
        };
        let Some(rel) = rel.to_str() else {
            println!(
                "cargo::error=non-UTF-8 file name in web/dist: {}",
                file.display()
            );
            return None;
        };
        rels.insert(rel.replace('\\', "/"));
    }
    Some(rels)
}

/// The generated `ASSETS` table: every file once, its gzip in its place.
fn assets_source(dist: &Path, rels: &BTreeSet<String>) -> String {
    let mut lines = Vec::new();
    for rel in rels {
        if is_source_map(rel) {
            continue;
        }
        if rel
            .strip_suffix(".gz")
            .is_some_and(|original| rels.contains(original))
        {
            continue;
        }
        let gzip = format!("{rel}.gz");
        let (stored, encoding) = if rels.contains(&gzip) {
            (gzip.as_str(), "Gzip")
        } else {
            (rel.as_str(), "Identity")
        };
        let Ok(abs) = fs::canonicalize(dist.join(stored)) else {
            continue;
        };
        let Some(abs) = abs.to_str() else { continue };
        lines.push(asset_line(&format!("/{rel}"), abs, encoding));
    }
    // A table of its own: a constant expression cannot borrow what fills in
    // later, and a file's inflated bytes do.
    format!(
        "/// Every file of `web/dist` once, sorted by path.\n\
         pub static ASSETS: &[Asset] = &FILES;\n\
         static FILES: [Asset; {}] = [\n{}];\n",
        lines.len(),
        lines.concat()
    )
}

/// A source map, plain or gzipped: never embedded.
fn is_source_map(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    lower
        .strip_suffix(".gz")
        .unwrap_or(&lower)
        .strip_suffix(".map")
        .is_some()
}

/// One entry of the table. `Debug` of a `str` is a Rust string literal with
/// every character escaped, which is what the generated code needs.
fn asset_line(url: &str, abs: &str, encoding: &str) -> String {
    format!(
        "    Asset {{ path: {url:?}, content_type: {:?}, body: include_bytes!({abs:?}), encoding: Encoding::{encoding}, inflated: Inflated::new() }},\n",
        content_type(url)
    )
}

fn collect(dir: &Path, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect(&path, files);
        } else if kind.is_file() {
            files.push(path);
        }
    }
}

fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("txt") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}
