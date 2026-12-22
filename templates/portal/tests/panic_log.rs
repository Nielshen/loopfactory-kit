//! What a panic leaves in the log: its place, never its message. A binary of
//! its own, since a process has one panic hook.

use std::sync::Arc;

use portal::ambient::fake::TestHost;
use portal::kit::fake::FakeHost;
use portal::log;

#[test]
fn a_panic_logs_its_place_and_not_its_message() {
    let host = Arc::new(TestHost::new(FakeHost::new()));
    log::panics(Arc::clone(&host));
    let secret = "a-session-handle";
    let ended = std::panic::catch_unwind(|| panic!("no such session: {secret}"));
    assert!(ended.is_err());

    let lines = host.lines();
    let [line] = lines.as_slice() else {
        panic!("{} lines", lines.len())
    };
    let line: serde_json::Value = serde_json::from_str(line).unwrap();
    assert_eq!(line["event"], "server.panic");
    assert_eq!(line["level"], "error");
    let place = line["detail"].as_str().unwrap();
    assert!(place.starts_with("tests/panic_log.rs:"), "{place}");
    assert!(!line.to_string().contains(secret), "{line}");
}
