//! Embeds the built frontend (`web/dist`) into the component.
//!
//! Standard library only, and it reads only `web/dist`. A component build
//! (`wasm32`) without `web/dist` fails, so no component ships without its
//! frontend; a native build (`cargo test`) embeds what `web/dist` holds, or
//! nothing, and the route tests bring their own files.
//!
//! Each file is embedded once. Where the frontend build left `<file>.gz`
//! beside `<file>` (`web/scripts/compress.ts`), only the gzip is embedded,
//! under `<file>`'s path and content type, as `Encoding::Gzip`. A `.gz`
//! without its original is an ordinary file. Source maps (`.map`) are
//! never embedded.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs};

fn main() {
    let dist = Path::new("web/dist");
    println!("cargo::rerun-if-changed=web/dist");
    let wasm = env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32");

    let mut files = Vec::new();
    if dist.is_dir() {
        collect(dist, &mut files);
    } else if wasm {
        println!("cargo::error=web/dist is missing: run `bun run --cwd web build` first");
        return;
    }

    let mut rels = BTreeSet::new();
    for file in &files {
        let Ok(rel) = file.strip_prefix(dist) else {
            continue;
        };
        let Some(rel) = rel.to_str() else {
            println!(
                "cargo::error=non-UTF-8 file name in web/dist: {}",
                file.display()
            );
            return;
        };
        rels.insert(rel.replace('\\', "/"));
    }

    let mut out = String::from(
        "/// Every file of `web/dist` once, sorted by path.\npub static ASSETS: &[Asset] = &[\n",
    );
    for rel in &rels {
        let unzipped = rel.strip_suffix(".gz").unwrap_or(rel);
        if Path::new(unzipped)
            .extension()
            .is_some_and(|ext| ext == "map")
        {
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
        let url = format!("/{rel}");
        let _ = writeln!(
            out,
            "    Asset {{ path: {url:?}, content_type: {:?}, body: include_bytes!({abs:?}), encoding: Encoding::{encoding} }},",
            content_type(&url)
        );
    }
    out.push_str("];\n");

    let Ok(out_dir) = env::var("OUT_DIR") else {
        println!("cargo::error=OUT_DIR is not set");
        return;
    };
    if let Err(e) = fs::write(Path::new(&out_dir).join("assets.rs"), out) {
        println!("cargo::error=cannot write assets.rs: {e}");
    }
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
