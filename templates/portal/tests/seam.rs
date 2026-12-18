//! The host seam (ADR 0014): app and kit code reach the host only through
//! `wasi:*` interfaces and the kit traits. Everything host-specific lives
//! in `src/host.rs`, and the component imports nothing else.

use std::fs;
use std::path::{Path, PathBuf};

/// Host interfaces the platform offers beside built-in WASI. A world may
/// import these, and only `src/host.rs` may bind them.
const HOST_INTERFACES: &[&str] = &["wasmcloud:nats/", "wasmcloud:postgres/"];

/// What marks host bindings in Rust code.
const BINDING_MARKERS: &[&str] = &["wasmcloud::", "wasmcloud:", "generate!(", "wit_bindgen"];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// The code of a file without its comments (line comments and doc
/// comments; the portal writes no block comments).
fn code_of(text: &str) -> String {
    text.lines()
        .map(|line| match line.find("//") {
            Some(at) => line.get(..at).unwrap_or_default(),
            None => line,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn no_host_binding_outside_host_rs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    rust_files(&root.join("src"), &mut files);
    rust_files(&root.join("crates"), &mut files);
    assert!(files.len() > 10, "found only {files:?}");

    let host = root.join("src/host.rs");
    assert!(files.contains(&host), "src/host.rs is missing");
    let mut offenders = Vec::new();
    for file in files.iter().filter(|f| **f != host) {
        let code = code_of(&fs::read_to_string(file).unwrap());
        for marker in BINDING_MARKERS {
            if code.contains(marker) {
                offenders.push(format!("{}: {marker}", file.display()));
            }
        }
    }
    assert_eq!(offenders, Vec::<String>::new());

    // And host.rs is where they are.
    let host = code_of(&fs::read_to_string(host).unwrap());
    assert!(host.contains("generate!("));
}

#[test]
fn the_comment_filter_keeps_code() {
    assert_eq!(code_of("let a = 1; // wasmcloud::x"), "let a = 1; ");
    assert_eq!(code_of("/// wit_bindgen\nuse x;"), "\nuse x;");
}

/// The package of every `import` line in WIT text.
fn imports(wit: &str) -> Vec<String> {
    wit.lines()
        .filter_map(|line| line.trim().strip_prefix("import "))
        .map(|rest| rest.trim_end_matches(';').trim().to_string())
        .collect()
}

fn allowed(import: &str) -> bool {
    import.starts_with("wasi:") || HOST_INTERFACES.iter().any(|h| import.starts_with(h))
}

#[test]
fn the_world_imports_only_wasi_and_listed_host_interfaces() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let world = fs::read_to_string(root.join("wit/world.wit")).unwrap();
    let imports = imports(&world);
    assert!(!imports.is_empty());
    let refused: Vec<&String> = imports.iter().filter(|i| !allowed(i)).collect();
    assert!(refused.is_empty(), "{refused:?}");
}

/// `test/component.wit.snapshot` is what the built component really
/// imports (`wash inspect`; `test/smoke.sh` fails when it differs). The
/// same rule holds for it, and every explicit import of the world is in
/// it.
#[test]
fn the_committed_import_snapshot_holds_the_same_rule() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let snapshot = fs::read_to_string(root.join("test/component.wit.snapshot")).unwrap();
    let real = imports(&snapshot);
    let refused: Vec<&String> = real.iter().filter(|i| !allowed(i)).collect();
    assert!(refused.is_empty(), "{refused:?}");
    assert!(snapshot.contains("export wasi:http/handler@0.3.2;"));

    let world = fs::read_to_string(root.join("wit/world.wit")).unwrap();
    for import in imports(&world) {
        assert!(real.contains(&import), "{import} is not in the snapshot");
    }
}
