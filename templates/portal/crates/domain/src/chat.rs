//! The interim chat's rules: the window of a channel's newest messages,
//! the cursors read from it, the send rate, and the names of keys.
//!
//! A channel's messages are numbered by **position**: 1, 2, 3, … in the
//! order they joined the channel's window, which a compare-and-set write
//! decides. The position is the API's `seq`. It is not the stream's
//! sequence: that one is shared by every channel and is fixed when the
//! message is published, so two writers can store 5 and 6 and join the
//! window as 6 and 5. A reader who has seen 6 would then never see 5. A
//! position is given only under the window's compare-and-set, so a cursor
//! never jumps over a message that joins later, and "how many after my
//! cursor" is a subtraction.

/// The most messages a channel's window keeps.
pub const WINDOW_MESSAGES: usize = 200;

/// The largest message, encoded, as stored in the stream and the window:
/// the request body's cap.
pub const MESSAGE_MAX_BYTES: usize = 64 * 1024;

/// The largest window, encoded: half of NATS's default `max_payload`
/// (1 MiB), so that a window of long messages still fits one key-value
/// write. The window drops its oldest messages until it fits, keeping at
/// least the newest one.
pub const WINDOW_MAX_BYTES: usize = 512 * 1024;

/// Messages one user may send per [`SEND_WINDOW_MS`].
pub const SENDS_PER_WINDOW: usize = 30;

/// The send rate's window: a minute, sliding.
pub const SEND_WINDOW_MS: u64 = 60_000;

/// What a message in a window must tell about itself.
pub trait Keyed {
    /// The client's message id: one send, however often retried.
    fn key(&self) -> &str;
    /// The stream sequence it was published at.
    fn stream_seq(&self) -> u64;
}

/// A message at its position in its channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed<T> {
    /// The message's position: the API's `seq`.
    pub seq: u64,
    /// The message.
    pub item: T,
}

/// What a window makes of a message that was published.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    /// The window holds it already, at this position: a retry, or another
    /// request with the same key was quicker.
    Present(u64),
    /// It joins at the next position.
    Join,
    /// The stream knew it already, the window does not, and the window let
    /// go of newer messages: it was in the window once and aged out. It
    /// must not come back.
    AgedOut,
}

/// The newest messages of one channel, oldest first.
///
/// `last` is the last position given out; the window keeps it when it
/// drops messages, so positions never repeat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Window<T> {
    items: Vec<Placed<T>>,
    last: u64,
    dropped_through: u64,
    dropped_stream_seq: u64,
}

impl<T> Default for Window<T> {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            last: 0,
            dropped_through: 0,
            dropped_stream_seq: 0,
        }
    }
}

/// The state a window is stored as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowParts<T> {
    /// The messages, in any order.
    pub items: Vec<Placed<T>>,
    /// The last position given out.
    pub last: u64,
    /// The newest position the window let go of; 0 for none.
    pub dropped_through: u64,
    /// The newest stream sequence the window let go of; 0 for none.
    pub dropped_stream_seq: u64,
}

/// A part of a window, as a page of the API.
#[derive(Debug, PartialEq, Eq)]
pub struct Slice<'a, T> {
    /// The messages, oldest first.
    pub items: &'a [Placed<T>],
    /// Where to go on in the same direction. Read forward (newest, or
    /// after a cursor) it is always there: the position of the newest
    /// message included, or the cursor given when there is nothing newer
    /// (`portal_api::MessagePage`). Read backward (before a cursor) it is
    /// the position of the oldest message included, while the window holds
    /// older ones.
    pub next_cursor: Option<u64>,
    /// Messages in the direction read are gone from the window: after a
    /// cursor, some that came after it; before a cursor, older ones.
    pub truncated: bool,
}

impl<T: Keyed> Window<T> {
    /// The window of stored parts. Positions above `last` raise it, and of
    /// two messages at one position or with one key, the first is kept.
    pub fn from_parts(parts: WindowParts<T>) -> Self {
        let WindowParts {
            mut items,
            last,
            dropped_through,
            dropped_stream_seq,
        } = parts;
        items.sort_by_key(|placed| placed.seq);
        let mut kept: Vec<Placed<T>> = Vec::with_capacity(items.len());
        for placed in items {
            let taken = kept
                .iter()
                .any(|k| k.seq == placed.seq || k.item.key() == placed.item.key());
            if !taken {
                kept.push(placed);
            }
        }
        let newest = kept.last().map_or(0, |placed| placed.seq);
        Self {
            items: kept,
            last: last.max(newest).max(dropped_through),
            dropped_through,
            dropped_stream_seq,
        }
    }

    /// The parts to store.
    pub fn into_parts(self) -> WindowParts<T> {
        WindowParts {
            items: self.items,
            last: self.last,
            dropped_through: self.dropped_through,
            dropped_stream_seq: self.dropped_stream_seq,
        }
    }

    /// The messages, oldest first.
    pub fn items(&self) -> &[Placed<T>] {
        &self.items
    }

    /// The last position given out: the channel's last `seq`, 0 before the
    /// first message.
    pub fn last(&self) -> u64 {
        self.last
    }

    /// The newest position the window let go of; 0 for none.
    pub fn dropped_through(&self) -> u64 {
        self.dropped_through
    }

    /// The newest stream sequence the window let go of; 0 for none.
    pub fn dropped_stream_seq(&self) -> u64 {
        self.dropped_stream_seq
    }

    /// The message with the client's id `key`.
    pub fn find(&self, key: &str) -> Option<&Placed<T>> {
        self.items.iter().find(|placed| placed.item.key() == key)
    }

    /// The message with the client's id `key`, to change in place.
    pub fn find_mut(&mut self, key: &str) -> Option<&mut Placed<T>> {
        self.items
            .iter_mut()
            .find(|placed| placed.item.key() == key)
    }

    /// Whether a message the stream acknowledged joins the window.
    /// `duplicate` is the stream's word that it had the message already.
    pub fn admit(&self, key: &str, stream_seq: u64, duplicate: bool) -> Admission {
        if let Some(placed) = self.find(key) {
            return Admission::Present(placed.seq);
        }
        if duplicate && stream_seq <= self.dropped_stream_seq {
            return Admission::AgedOut;
        }
        Admission::Join
    }

    /// Adds `item` at the next position and returns it; the caller has
    /// [admitted](Self::admit) it. Saturates at `u64::MAX`, which a channel
    /// does not reach.
    pub fn push(&mut self, item: T) -> u64 {
        self.last = self.last.saturating_add(1);
        self.items.push(Placed {
            seq: self.last,
            item,
        });
        self.last
    }

    /// Drops the oldest messages until at most `max_items` are left and
    /// their sizes, by `size_of`, add up to at most `max_bytes`; the newest
    /// message stays whatever its size.
    pub fn trim(&mut self, max_items: usize, max_bytes: usize, size_of: impl Fn(&T) -> usize) {
        let mut bytes: usize = self.items.iter().map(|p| size_of(&p.item)).sum();
        let mut drop = 0;
        for placed in &self.items {
            let left = self.items.len() - drop;
            if left <= 1 || (left <= max_items && bytes <= max_bytes) {
                break;
            }
            bytes = bytes.saturating_sub(size_of(&placed.item));
            drop += 1;
        }
        for placed in self.items.drain(..drop) {
            self.dropped_through = self.dropped_through.max(placed.seq);
            self.dropped_stream_seq = self.dropped_stream_seq.max(placed.item.stream_seq());
        }
    }

    /// The newest `limit` messages, or with `after` the first `limit` after
    /// it. See [`Slice::next_cursor`] for the cursor.
    pub fn forward(&self, after: Option<u64>, limit: usize) -> Slice<'_, T> {
        let Some(after) = after else {
            let start = self.items.len().saturating_sub(limit);
            let items = self.items.get(start..).unwrap_or_default();
            return Slice {
                items,
                next_cursor: Some(items.last().map_or(self.last, |p| p.seq)),
                truncated: false,
            };
        };
        let start = self.items.partition_point(|p| p.seq <= after);
        let end = start.saturating_add(limit).min(self.items.len());
        let items = self.items.get(start..end).unwrap_or_default();
        Slice {
            items,
            next_cursor: Some(items.last().map_or(after, |p| p.seq)),
            truncated: after < self.dropped_through,
        }
    }

    /// The `limit` messages before `before`, oldest first.
    pub fn backward(&self, before: u64, limit: usize) -> Slice<'_, T> {
        let end = self.items.partition_point(|p| p.seq < before);
        let start = end.saturating_sub(limit);
        let items = self.items.get(start..end).unwrap_or_default();
        let older_kept = start > 0;
        let oldest = items.first().map_or(before, |p| p.seq);
        Slice {
            items,
            next_cursor: older_kept.then_some(oldest),
            truncated: !older_kept && self.dropped_through > 0 && oldest > 1,
        }
    }
}

/// The later of a read cursor and a new one: a cursor only moves forward.
pub fn later(current: Option<u64>, new: u64) -> u64 {
    current.map_or(new, |current| current.max(new))
}

/// One send in a [`SendLog`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Send {
    /// When, in Unix milliseconds.
    pub at_ms: u64,
    /// The client's message id.
    pub key: String,
}

/// The sends of one user in the last [`SEND_WINDOW_MS`], oldest first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SendLog(Vec<Send>);

impl SendLog {
    /// The log of stored sends, in any order.
    pub fn new(mut sends: Vec<Send>) -> Self {
        sends.sort_by_key(|send| send.at_ms);
        Self(sends)
    }

    /// The sends, oldest first.
    pub fn sends(&self) -> &[Send] {
        &self.0
    }

    /// Records a send of `key` at `now_ms`, or refuses it with the
    /// milliseconds until one is allowed: at most [`SENDS_PER_WINDOW`] in
    /// any [`SEND_WINDOW_MS`]. A key the log holds is a retry and counts
    /// once. Forgets what is older than the window. A time after `now_ms`
    /// (another instance's clock ahead) counts as now.
    pub fn record(&mut self, now_ms: u64, key: &str) -> Result<(), u64> {
        let since = now_ms.saturating_sub(SEND_WINDOW_MS);
        self.0.retain(|send| send.at_ms > since);
        if self.0.iter().any(|send| send.key == key) {
            return Ok(());
        }
        if self.0.len() >= SENDS_PER_WINDOW {
            let oldest = self.0.first().map_or(now_ms, |send| send.at_ms.min(now_ms));
            return Err(oldest
                .saturating_add(SEND_WINDOW_MS)
                .saturating_sub(now_ms)
                .max(1));
        }
        let at = self.0.partition_point(|send| send.at_ms <= now_ms);
        self.0.insert(
            at,
            Send {
                at_ms: now_ms,
                key: key.to_string(),
            },
        );
        Ok(())
    }
}

/// `name` as one token of a NATS subject and a key-value key: letters,
/// digits, `-` and `_` as they are, every other byte as `=` and two
/// upper-case hex digits. No two names give the same token, and a token
/// holds no `.`, `*`, `>` or space.
pub fn token(name: &str) -> String {
    let hex = |nibble: u8| {
        char::from_digit(u32::from(nibble), 16).map_or('0', |c| c.to_ascii_uppercase())
    };
    let mut out = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_' {
            out.push(char::from(byte));
        } else {
            out.push('=');
            out.push(hex(byte >> 4));
            out.push(hex(byte & 0xf));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn m(key: &str, stream_seq: u64) -> M {
        M {
            key: key.to_string(),
            stream_seq,
            size: 10,
        }
    }

    fn window(n: u64) -> Window<M> {
        let mut w = Window::default();
        for i in 1..=n {
            w.push(m(&format!("k{i}"), i));
        }
        w
    }

    fn seqs(slice: &Slice<'_, M>) -> Vec<u64> {
        slice.items.iter().map(|p| p.seq).collect()
    }

    #[test]
    fn positions_count_from_one_and_never_repeat() {
        let mut w = window(3);
        assert_eq!(w.last(), 3);
        w.trim(1, usize::MAX, |m| m.size);
        assert_eq!(w.items().len(), 1);
        assert_eq!(w.push(m("k4", 9)), 4);
        let parts = w.clone().into_parts();
        assert_eq!(parts.dropped_through, 2);
        assert_eq!(parts.dropped_stream_seq, 2);
        assert_eq!(Window::from_parts(parts), w);
    }

    #[test]
    fn the_newest_page_carries_its_newest_position_or_the_last() {
        let empty: Window<M> = Window::default();
        let page = empty.forward(None, 50);
        assert_eq!(page.items, []);
        assert_eq!(page.next_cursor, Some(0));

        let w = window(5);
        let page = w.forward(None, 2);
        assert_eq!(seqs(&page), [4, 5]);
        assert_eq!(page.next_cursor, Some(5));
    }

    #[test]
    fn a_page_after_a_cursor_carries_the_newest_included_or_the_cursor() {
        let w = window(5);
        let page = w.forward(Some(1), 2);
        assert_eq!(seqs(&page), [2, 3]);
        assert_eq!(page.next_cursor, Some(3));
        let page = w.forward(Some(5), 50);
        assert_eq!(page.items, []);
        assert_eq!(page.next_cursor, Some(5));
        let page = w.forward(Some(9), 50);
        assert_eq!(page.next_cursor, Some(9), "a cursor ahead stays");
        assert!(!page.truncated);
    }

    #[test]
    fn a_cursor_behind_the_window_is_truncated() {
        let mut w = window(10);
        w.trim(4, usize::MAX, |m| m.size);
        let page = w.forward(Some(2), 50);
        assert_eq!(seqs(&page), [7, 8, 9, 10]);
        assert!(page.truncated);
        assert!(!w.forward(Some(6), 50).truncated);
    }

    #[test]
    fn history_goes_back_while_the_window_holds_older_messages() {
        let mut w = window(10);
        let page = w.backward(8, 3);
        assert_eq!(seqs(&page), [5, 6, 7]);
        assert_eq!(page.next_cursor, Some(5));
        let page = w.backward(3, 5);
        assert_eq!(seqs(&page), [1, 2]);
        assert_eq!(page.next_cursor, None);
        assert!(!page.truncated, "the start of the channel");

        w.trim(4, usize::MAX, |m| m.size);
        let page = w.backward(9, 5);
        assert_eq!(seqs(&page), [7, 8]);
        assert_eq!(page.next_cursor, None);
        assert!(page.truncated, "older messages left the window");
    }

    #[test]
    fn trim_keeps_the_newest_message_whatever_its_size() {
        let mut w = window(3);
        w.trim(200, 25, |m| m.size);
        assert_eq!(w.items().len(), 2);
        w.trim(200, 1, |m| m.size);
        assert_eq!(w.items().len(), 1);
        assert_eq!(w.items().first().map(|p| p.seq), Some(3));
    }

    #[test]
    fn a_key_in_the_window_is_present_and_an_aged_out_duplicate_stays_out() {
        let mut w = window(3);
        assert_eq!(w.admit("k2", 2, true), Admission::Present(2));
        assert_eq!(w.admit("k2", 2, false), Admission::Present(2));
        assert_eq!(w.admit("new", 7, false), Admission::Join);
        w.trim(1, usize::MAX, |m| m.size);
        assert_eq!(w.admit("k1", 1, true), Admission::AgedOut);
        assert_eq!(
            w.admit("lost", 1, false),
            Admission::Join,
            "a first publish always joins, however old its stream sequence"
        );
        assert_eq!(w.admit("late", 5, true), Admission::Join);
    }

    #[test]
    fn stored_parts_are_put_in_order_and_cleaned() {
        let parts = WindowParts {
            items: vec![
                Placed {
                    seq: 3,
                    item: m("c", 3),
                },
                Placed {
                    seq: 1,
                    item: m("a", 1),
                },
                Placed {
                    seq: 1,
                    item: m("dup-seq", 9),
                },
                Placed {
                    seq: 2,
                    item: m("a", 2),
                },
            ],
            last: 0,
            dropped_through: 0,
            dropped_stream_seq: 0,
        };
        let w = Window::from_parts(parts);
        let keys: Vec<&str> = w.items().iter().map(|p| p.item.key()).collect();
        assert_eq!(keys, ["a", "c"]);
        assert_eq!(w.last(), 3);
    }

    #[test]
    fn a_read_cursor_only_moves_forward() {
        assert_eq!(later(None, 4), 4);
        assert_eq!(later(Some(7), 4), 7);
        assert_eq!(later(Some(7), 9), 9);
    }

    #[test]
    fn the_send_log_allows_thirty_in_any_minute() {
        let mut log = SendLog::default();
        for i in 0..30 {
            assert_eq!(log.record(1_000 + i, &format!("k{i}")), Ok(()));
        }
        assert_eq!(log.record(1_030, "new"), Err(59_970));
        assert_eq!(log.record(60_999, "new"), Err(1));
        assert_eq!(
            log.record(61_000, "new"),
            Ok(()),
            "the first one left the window"
        );
        assert_eq!(log.sends().len(), 30);
        assert_eq!(log.record(61_000, "newer"), Err(1));
    }

    #[test]
    fn a_retried_key_counts_once() {
        let mut log = SendLog::default();
        for i in 0..30 {
            assert_eq!(log.record(1_000, &format!("k{i}")), Ok(()));
        }
        assert_eq!(log.record(2_000, "k7"), Ok(()));
        assert_eq!(log.sends().len(), 30);
        assert_eq!(log.record(2_000, "k30"), Err(59_000));
    }

    #[test]
    fn a_time_ahead_counts_as_now() {
        let sends = (0..30)
            .map(|i| Send {
                at_ms: 200_000 + i,
                key: format!("k{i}"),
            })
            .collect();
        let mut log = SendLog::new(sends);
        assert_eq!(log.record(100_000, "new"), Err(SEND_WINDOW_MS));
    }

    #[test]
    fn tokens_keep_safe_names_and_escape_the_rest() {
        assert_eq!(token("c-shop_1"), "c-shop_1");
        assert_eq!(token("a.b"), "a=2Eb");
        assert_eq!(token("user:7"), "user=3A7");
        assert_eq!(token("=2E"), "=3D2E");
        assert_eq!(token("ä"), "=C3=A4");
    }
}
