//! The host seam (ADR 0014): app and kit code reach the host only through
//! `wasi:*` interfaces and the kit traits. Everything host-specific lives
//! in `src/host.rs`, and the component imports nothing else.

use std::fs;
use std::path::{Path, PathBuf};

/// Host interfaces the platform offers beside built-in WASI. A world may
/// import these, and only `src/host.rs` may bind them.
const HOST_INTERFACES: &[&str] = &["wasmcloud:nats/", "wasmcloud:postgres/"];

/// What marks host bindings, or code pulled in from elsewhere, in Rust
/// code. Matched against the code without comments and without
/// whitespace, so `generate! (` and `# [path` count too. A macro is
/// matched by its name and `!` alone: any of `(`, `[` or `{` may follow.
/// In dense code `include!` is no part of `include_str!` or
/// `include_bytes!`.
///
/// A lexical check cannot see what a macro expands to (a `macro_rules!`
/// that builds `#[path]`, say). The backstop for that is the import
/// snapshot below: whatever the code binds, the component's real imports
/// must match `test/component.wit.snapshot`.
const BINDING_MARKERS: &[&str] = &[
    "wasmcloud::",
    "wasmcloud:",
    "generate!",
    "wit_bindgen",
    "include!",
    "#[path",
];

/// What marks a `#[path]` hidden in a `cfg_attr`.
const CFG_ATTR_PATH: &str = "cfg_attr(…path=";

/// The one `include!` outside `src/host.rs`: the file list `build.rs`
/// writes, which the test below checks too.
const ASSETS_INCLUDE: (&str, &str) = (
    "src/assets.rs",
    r#"include!(concat!(env!("OUT_DIR"),"/assets.rs"));"#,
);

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

/// The code of a file without its comments: line, doc and (nested) block
/// comments go; string, raw string and char literals stay, so a `//` in a
/// string hides nothing and a marker in a string still counts.
fn code_of(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let at = |i: usize| chars.get(i).copied();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(c) = at(i) {
        let next = at(i + 1);
        i = if c == '/' && next == Some('/') {
            line_comment_end(&chars, i)
        } else if c == '/' && next == Some('*') {
            block_comment(&chars, i, &mut out)
        } else if let Some(end) = raw_string_end(&chars, i) {
            out.extend(chars.get(i..end).unwrap_or_default());
            end
        } else if c == '"' {
            string_literal(&chars, i, &mut out)
        } else if c == '\'' && (next == Some('\\') || at(i + 2) == Some('\'')) {
            // A char literal such as '"' or '\''; else a lifetime.
            char_literal(&chars, i, &mut out)
        } else {
            out.push(c);
            i + 1
        };
    }
    out
}

/// Where the line comment at `start` ends: at its newline, which stays.
fn line_comment_end(chars: &[char], start: usize) -> usize {
    let mut i = start;
    while chars.get(i).is_some_and(|c| *c != '\n') {
        i += 1;
    }
    i
}

/// Drops the (nested) block comment at `start` but its newlines, and
/// leaves a space; where it ends.
fn block_comment(chars: &[char], start: usize, out: &mut String) -> usize {
    let at = |i: usize| chars.get(i).copied();
    let mut i = start;
    let mut depth = 0;
    while let Some(c) = at(i) {
        if c == '/' && at(i + 1) == Some('*') {
            depth += 1;
            i += 2;
        } else if c == '*' && at(i + 1) == Some('/') {
            depth -= 1;
            i += 2;
            if depth == 0 {
                break;
            }
        } else {
            if c == '\n' {
                out.push('\n');
            }
            i += 1;
        }
    }
    out.push(' ');
    i
}

/// Copies the string literal at `start`, escapes and all; where it ends.
fn string_literal(chars: &[char], start: usize, out: &mut String) -> usize {
    let at = |i: usize| chars.get(i).copied();
    out.push('"');
    let mut i = start + 1;
    while let Some(c) = at(i) {
        out.push(c);
        i += 1;
        if c == '"' {
            break;
        }
        if c == '\\'
            && let Some(escaped) = at(i)
        {
            out.push(escaped);
            i += 1;
        }
    }
    i
}

/// Copies the char literal at `start`, an escaped one too; where it ends.
fn char_literal(chars: &[char], start: usize, out: &mut String) -> usize {
    let at = |i: usize| chars.get(i).copied();
    out.push('\'');
    let mut i = start + 1;
    if at(i) == Some('\\') {
        out.push('\\');
        i += 1;
        if let Some(escaped) = at(i) {
            out.push(escaped);
            i += 1;
        }
    }
    while let Some(c) = at(i) {
        out.push(c);
        i += 1;
        if c == '\'' {
            break;
        }
    }
    i
}

/// Where the raw string starting at `start` ends (`r"…"`, `r#"…"#`, also
/// after `b` or `c`), or `None` if none starts there.
fn raw_string_end(chars: &[char], start: usize) -> Option<usize> {
    let ident = |i: usize| {
        chars
            .get(i)
            .is_some_and(|c| c.is_alphanumeric() || *c == '_')
    };
    let mut i = start;
    if start > 0 && ident(start - 1) {
        return None;
    }
    if matches!(chars.get(i), Some('b' | 'c')) {
        i += 1;
    }
    if chars.get(i) != Some(&'r') {
        return None;
    }
    i += 1;
    let mut hashes = 0;
    while chars.get(i) == Some(&'#') {
        hashes += 1;
        i += 1;
    }
    if chars.get(i) != Some(&'"') {
        return None;
    }
    i += 1;
    while i < chars.len() {
        if chars.get(i) == Some(&'"') && (1..=hashes).all(|k| chars.get(i + k) == Some(&'#')) {
            return Some(i + 1 + hashes);
        }
        i += 1;
    }
    Some(chars.len())
}

/// The markers in `code`, ignoring whitespace.
fn markers_in(code: &str) -> Vec<&'static str> {
    let dense: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    let mut found: Vec<&'static str> = BINDING_MARKERS
        .iter()
        .copied()
        .filter(|marker| dense.contains(marker))
        .collect();
    let path_in_cfg_attr = dense.match_indices("cfg_attr(").any(|(at, open)| {
        let args = outside_strings_until_close(dense.get(at + open.len()..).unwrap_or_default());
        args.contains(",path=") || args.contains("(path=")
    });
    if path_in_cfg_attr {
        found.push(CFG_ATTR_PATH);
    }
    found
}

/// The text up to the `)` that closes an already open `(`, with string
/// contents left out, so neither a `]` nor a `)` in a string ends it early.
fn outside_strings_until_close(rest: &str) -> String {
    let mut out = String::new();
    let mut depth = 1;
    let mut in_string = false;
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        if in_string {
            match c {
                '\\' => {
                    chars.next();
                }
                '"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match c {
            '"' => in_string = true,
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        out.push(c);
    }
    out
}

#[test]
fn no_host_binding_outside_host_rs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    rust_files(&root.join("src"), &mut files);
    rust_files(&root.join("crates"), &mut files);
    files.push(root.join("build.rs"));
    assert!(files.len() > 10, "found only {files:?}");

    let host = root.join("src/host.rs");
    assert!(files.contains(&host), "src/host.rs is missing");
    let mut offenders = Vec::new();
    for file in files.iter().filter(|f| **f != host) {
        let mut code = code_of(&fs::read_to_string(file).unwrap());
        if file.ends_with(ASSETS_INCLUDE.0) {
            let dense: String = code.chars().filter(|c| !c.is_whitespace()).collect();
            assert_eq!(dense.matches(ASSETS_INCLUDE.1).count(), 1, "{dense}");
            code = dense.replace(ASSETS_INCLUDE.1, "");
        }
        for marker in markers_in(&code) {
            offenders.push(format!("{}: {marker}", file.display()));
        }
    }
    assert_eq!(offenders, Vec::<String>::new());

    // And host.rs is where they are.
    let host = code_of(&fs::read_to_string(host).unwrap());
    assert!(host.contains("generate!"));
}

/// What `build.rs` writes for `src/assets.rs` to include: only the file
/// list, with `include_bytes!` of the files, no binding and no other code.
#[test]
fn the_included_file_list_holds_no_binding() {
    let generated = Path::new(env!("OUT_DIR")).join("assets.rs");
    let code = code_of(&fs::read_to_string(generated).unwrap());
    assert!(code.contains("pub static ASSETS: &[Asset]"), "{code}");
    assert_eq!(markers_in(&code), Vec::<&str>::new());
}

#[test]
fn the_comment_filter_keeps_code() {
    assert_eq!(code_of("let a = 1; // wasmcloud::x"), "let a = 1; ");
    assert_eq!(code_of("/// wit_bindgen\nuse x;"), "\nuse x;");
    assert_eq!(code_of("a /* x /* y */ z */ b"), "a   b");
}

#[test]
fn a_comment_marker_in_a_literal_hides_nothing() {
    for line in [
        r#"let u = "https://x"; wit_bindgen::generate!({});"#,
        r##"let u = r#"a "// b"#; wit_bindgen::x();"##,
        r#"let c = '"'; let s = "//"; wit_bindgen::x();"#,
        r"let q = '\''; fn f<'a>(x: &'a str) {} wit_bindgen::x();",
        "let s = \"a\\\"//\"; wit_bindgen::x();",
    ] {
        assert!(
            markers_in(&code_of(line)).contains(&"wit_bindgen"),
            "{line}"
        );
    }
}

#[test]
fn includes_and_path_attributes_are_markers() {
    for (line, marker) in [
        (r#"include!("elsewhere.rs");"#, "include!"),
        (r#"include ! ( "elsewhere.rs" );"#, "include!"),
        (r#"include!{"elsewhere.rs"}"#, "include!"),
        (r#"include!["elsewhere.rs"];"#, "include!"),
        (r#"include ! { "elsewhere.rs" }"#, "include!"),
        ("wb::generate!{ world: \"app\" }", "generate!"),
        ("wb::generate![world]", "generate!"),
        ("#[path = \"x.rs\"] mod a;", "#[path"),
        ("# [ path = \"x.rs\" ] mod a;", "#[path"),
        (
            "#[cfg_attr(target_arch = \"wasm32\", path = \"x.rs\")] mod a;",
            CFG_ATTR_PATH,
        ),
        (
            "#[cfg_attr(all(), doc = \"]\", path = \"x.rs\")] mod a;",
            CFG_ATTR_PATH,
        ),
        (
            "#[cfg_attr(all(), doc = \")\\\"]\", path = \"x.rs\")] mod a;",
            CFG_ATTR_PATH,
        ),
        (
            "#[cfg_attr(a, cfg_attr(b, path = \"x.rs\"))] mod a;",
            CFG_ATTR_PATH,
        ),
        ("wit_bindgen :: generate ! ({})", "generate!"),
    ] {
        assert!(markers_in(&code_of(line)).contains(&marker), "{line}");
    }
    // The builtin includes of data, and a variable named `path`, are fine.
    for line in [
        r#"include_bytes!("a"); include_str!("b");"#,
        "let path = a.path; if path == b {}",
        "#[cfg_attr(test, derive(Debug))] struct S { path: String }",
        "#[cfg_attr(test, doc = \", path = x\")] struct S;",
    ] {
        assert_eq!(markers_in(&code_of(line)), Vec::<&str>::new(), "{line}");
    }
}

/// The test host (`ambient::fake`) reaches the crate's tests through a
/// dev-dependency on the crate itself with `test-support`. Only resolver 2
/// or 3 keeps that feature out of normal builds; resolver 1, the default of
/// a virtual workspace without the key, would build the fake into the
/// component. So the workspace this crate belongs to, here or in a product
/// repo, sets it.
#[test]
fn the_workspace_resolver_keeps_the_test_host_out_of_builds() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let workspace = root
        .ancestors()
        .map(|dir| dir.join("Cargo.toml"))
        .filter_map(|file| fs::read_to_string(file).ok())
        .find(|text| text.lines().any(|line| line.trim() == "[workspace]"))
        .expect("no workspace Cargo.toml above the crate");
    let in_workspace_table = workspace
        .lines()
        .skip_while(|line| line.trim() != "[workspace]")
        .skip(1)
        .take_while(|line| !line.trim_start().starts_with('['));
    let resolver: Vec<String> = in_workspace_table
        .filter_map(|line| line.trim().strip_prefix("resolver"))
        .map(|rest| rest.trim().trim_start_matches('=').trim().to_owned())
        .collect();
    assert!(
        resolver == ["\"3\""] || resolver == ["\"2\""],
        "the workspace must set resolver = \"3\" (or \"2\"), found {resolver:?}"
    );
}

/// The package of every `import` line in WIT text.
fn imports(wit: &str) -> Vec<String> {
    wit.lines()
        .filter_map(|line| line.trim().strip_prefix("import "))
        .map(|rest| rest.trim_end_matches(';').trim().to_owned())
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
    assert!(!imports.is_empty(), "no import found");
    let refused: Vec<&String> = imports.iter().filter(|i| !allowed(i)).collect();
    assert!(refused.is_empty(), "{refused:?}");
}

/// Imports of the world that no code calls yet. The linker drops an
/// import nothing calls, so the built component, and with it the
/// snapshot, does not have it. Each entry names the code that will call
/// it, and leaves this list in the pull request that does: the test below
/// fails as soon as the snapshot has it.
const NOT_CALLED_YET: &[(&str, &str)] = &[];

/// `test/component.wit.snapshot` is what the built component really
/// imports (`wash inspect`; `test/smoke.sh` fails when it differs). The
/// same rule holds for it, and every explicit import of the world is in
/// it, unless it is listed in `NOT_CALLED_YET`.
#[test]
fn the_committed_import_snapshot_holds_the_same_rule() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let snapshot = fs::read_to_string(root.join("test/component.wit.snapshot")).unwrap();
    let real = imports(&snapshot);
    let refused: Vec<&String> = real.iter().filter(|i| !allowed(i)).collect();
    assert!(refused.is_empty(), "{refused:?}");
    assert!(snapshot.contains("export wasi:http/handler@0.3.2;"));

    let world = imports(&fs::read_to_string(root.join("wit/world.wit")).unwrap());
    for import in &world {
        if NOT_CALLED_YET.iter().any(|(name, _)| name == import) {
            assert!(
                !real.contains(import),
                "{import} is called now: remove it from NOT_CALLED_YET"
            );
        } else {
            assert!(real.contains(import), "{import} is not in the snapshot");
        }
    }
    for (name, _) in NOT_CALLED_YET {
        assert!(
            world.iter().any(|i| i == name),
            "{name} is not in the world"
        );
    }
}
