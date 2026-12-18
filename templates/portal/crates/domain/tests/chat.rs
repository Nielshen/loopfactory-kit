//! Properties of the chat's window and tokens, over random histories.

use portal_domain::chat::{Admission, Keyed, Window, token};
use proptest::prelude::*;

#[derive(Debug, Clone, PartialEq, Eq)]
struct M {
    key: String,
    stream_seq: u64,
    size: usize,
}

impl Keyed for M {
    fn key(&self) -> &str {
        &self.key
    }
    fn stream_seq(&self) -> u64 {
        self.stream_seq
    }
}

/// One step of a history: a send with a key from a small set (so that
/// some repeat), its size, and the caps the window is trimmed to.
fn step() -> impl Strategy<Value = (u8, usize, usize, usize)> {
    (0u8..40, 1usize..50, 1usize..30, 10usize..400)
}

/// The window after `steps`, as the store builds it: a key it holds is
/// not added again.
fn replay(steps: &[(u8, usize, usize, usize)]) -> Window<M> {
    let mut window = Window::default();
    for (stream_seq, &(key, size, max_items, max_bytes)) in (1u64..).zip(steps) {
        let key = format!("k{key}");
        if window.admit(&key, stream_seq, false) == Admission::Join {
            window.push(M {
                key,
                stream_seq,
                size,
            });
            window.trim(max_items, max_bytes, |m| m.size);
        }
    }
    window
}

/// The escaped bytes of a token, back to the name.
fn untoken(token: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = token.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'=' {
            let hex = std::str::from_utf8(tail.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            rest = tail.get(2..)?;
        } else {
            bytes.push(first);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 256,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    /// Positions grow by one per message and stay unique, the newest
    /// message stays, and every key is in the window at most once.
    #[test]
    fn positions_are_contiguous_and_keys_unique(steps in prop::collection::vec(step(), 1..120)) {
        let window = replay(&steps);
        let seqs: Vec<u64> = window.items().iter().map(|p| p.seq).collect();
        prop_assert!(!seqs.is_empty());
        prop_assert_eq!(seqs.last().copied(), Some(window.last()));
        prop_assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1), "{seqs:?}");
        prop_assert_eq!(seqs.first().copied(), Some(window.dropped_through() + 1));
        let mut keys: Vec<&str> = window.items().iter().map(|p| p.item.key()).collect();
        keys.sort_unstable();
        let all = keys.len();
        keys.dedup();
        prop_assert_eq!(keys.len(), all);
    }

    /// Read forward from any cursor, page by page, a reader gets every
    /// message after it once and in order, ends on the last position, and
    /// is told when the window let some go.
    #[test]
    fn reading_forward_misses_nothing_the_window_holds(
        steps in prop::collection::vec(step(), 1..120),
        start in 0u64..140,
        limit in 1usize..20,
    ) {
        let window = replay(&steps);
        let mut cursor = start;
        let mut seen = Vec::new();
        let first = window.forward(Some(cursor), limit);
        prop_assert_eq!(first.truncated, start < window.dropped_through());
        loop {
            let page = window.forward(Some(cursor), limit);
            let next = page.next_cursor;
            prop_assert!(next.is_some());
            let next = next.unwrap_or_default();
            prop_assert!(next >= cursor);
            seen.extend(page.items.iter().map(|p| p.seq));
            if next == cursor {
                break;
            }
            cursor = next;
        }
        let expected: Vec<u64> = window.items().iter().map(|p| p.seq).filter(|&s| s > start).collect();
        prop_assert_eq!(seen, expected);
        prop_assert_eq!(cursor, start.max(window.last()));
    }

    /// Read backward from past the end, page by page, a reader gets the
    /// whole window once, newest page first.
    #[test]
    fn reading_backward_walks_the_window(
        steps in prop::collection::vec(step(), 1..120),
        limit in 1usize..20,
    ) {
        let window = replay(&steps);
        let mut before = window.last() + 1;
        let mut seen = Vec::new();
        loop {
            let page = window.backward(before, limit);
            let mut seqs: Vec<u64> = page.items.iter().map(|p| p.seq).collect();
            seqs.extend(seen);
            seen = seqs;
            let Some(next) = page.next_cursor else {
                prop_assert_eq!(page.truncated, window.dropped_through() > 0);
                break;
            };
            prop_assert!(next < before);
            before = next;
        }
        let all: Vec<u64> = window.items().iter().map(|p| p.seq).collect();
        prop_assert_eq!(seen, all);
    }

    /// A token holds only key- and subject-safe bytes, and decodes back to
    /// its name: no two names share one.
    #[test]
    fn tokens_are_safe_and_reversible(name in "\\PC{0,24}") {
        let t = token(&name);
        prop_assert!(t.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_=".contains(&b)), "{t}");
        prop_assert_eq!(untoken(&t), Some(name));
    }
}
