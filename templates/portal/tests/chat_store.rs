//! The interim chat store against the kit's fakes: compare-and-set under
//! two writers, replays, cursors, the polled paths' cost, the size cap and
//! the send rate.

use std::fs;
use std::future::Future;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use portal::ambient::fake::TestHost;
use portal::chat::page::StoredMessage;
use portal::chat::{
    BUCKET, Backoff, ChatError, ChatStore, Draft, Jittered, STREAM, Sent, cursor_key, page_key,
    stream_id, subject,
};
use portal::kit::fake::{
    FakeBus, FakeConfig, FakeHost, FakeKv, FakeStream, KvOp, StreamOp, block_on,
};
use portal::kit::{Entry, Host, KitError, Kv, Stream};
use portal_api::{
    Actor, ActorKind, ChannelId, Message, MessageBody, MessageId, MessagePage, Seq, Timestamp,
    UserId,
};
use portal_domain::chat::{
    BACKOFF_BASE_NS, ID_MAX, SEND_WINDOW_MS, SENDS_PER_WINDOW, WINDOW_MESSAGES, backoff_ns,
};

/// 2026-12-18T09:30:00.250Z
const NOW: u64 = 1_797_586_200_250;
const ORG: &str = "o-worldformers";
const SHOP: &str = "c-shop";

fn host() -> FakeHost {
    FakeHost::new().bucket(BUCKET).with_stream(STREAM)
}

fn draft(id: &str, user: &str, text: &str) -> Draft {
    Draft {
        org: ORG.to_owned(),
        channel: ChannelId::from(SHOP),
        id: MessageId::from(id),
        author: Actor {
            id: UserId::from(user),
            kind: ActorKind::Human,
            name: user.to_owned(),
        },
        reply_to: None,
        body: MessageBody::Text {
            text: text.to_owned(),
            mentions: Vec::new(),
        },
    }
}

fn posted(sent: Result<Sent, ChatError>) -> Message {
    match sent {
        Ok(Sent::Posted(message)) => message,
        other => panic!("not posted: {other:?}"),
    }
}

fn text(message: &Message) -> &str {
    match &message.body {
        MessageBody::Text { text, .. } => text,
        other @ (MessageBody::Deploy { .. } | MessageBody::Alert { .. }) => {
            panic!("not text: {other:?}")
        }
    }
}

fn seqs(page: &MessagePage) -> Vec<&str> {
    page.items.iter().map(|m| m.seq.as_str()).collect()
}

fn shop() -> ChannelId {
    ChannelId::from(SHOP)
}

// ---------------------------------------------------------------------------
// Two writers

/// A host whose page writes are overtaken once: right before the first
/// `create` or `update` of a page, another request sends `other` in full.
/// Deterministic, unlike threads: the first writer's compare-and-set loses
/// every time.
#[derive(Debug)]
struct Overtaken {
    kit: Arc<FakeHost>,
    other: Arc<Mutex<Option<Draft>>>,
}

#[derive(Debug, Clone)]
struct OvertakenKv {
    inner: FakeKv,
    kit: Arc<FakeHost>,
    other: Arc<Mutex<Option<Draft>>>,
}

impl OvertakenKv {
    fn overtake(&self, key: &str) {
        if !key.starts_with("page.") {
            return;
        }
        let other = self
            .other
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(other) = other {
            let sent = block_on(ChatStore::new(&*self.kit).send(other, NOW));
            assert!(matches!(sent, Ok(Sent::Posted(_))), "{sent:?}");
        }
    }
}

impl Kv for OvertakenKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        self.inner.get(key).await
    }

    async fn get_revision(&self, key: &str) -> Result<Option<Entry>, KitError> {
        self.inner.get_revision(key).await
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        self.inner.put(key, value).await
    }

    async fn create(&self, key: &str, value: Vec<u8>) -> Result<u64, KitError> {
        self.overtake(key);
        self.inner.create(key, value).await
    }

    async fn update(
        &self,
        key: &str,
        value: Vec<u8>,
        expected_revision: u64,
    ) -> Result<u64, KitError> {
        self.overtake(key);
        self.inner.update(key, value, expected_revision).await
    }

    async fn delete(&self, key: &str) -> Result<(), KitError> {
        self.inner.delete(key).await
    }
}

impl Host for Overtaken {
    type Config = FakeConfig;
    type Bus = FakeBus;
    type Kv = OvertakenKv;
    type Stream = FakeStream;

    fn config(&self) -> &FakeConfig {
        Host::config(&*self.kit)
    }

    fn bus(&self) -> &FakeBus {
        Host::bus(&*self.kit)
    }

    fn kv(&self, name: &str) -> OvertakenKv {
        OvertakenKv {
            inner: Host::kv(&*self.kit, name),
            kit: Arc::clone(&self.kit),
            other: Arc::clone(&self.other),
        }
    }

    fn stream(&self, name: &str) -> FakeStream {
        Host::stream(&*self.kit, name)
    }
}

#[test]
fn a_writer_that_loses_the_compare_and_set_rereads_and_loses_nothing() {
    for existing in [false, true] {
        let kit = Arc::new(host());
        if existing {
            posted(block_on(
                ChatStore::new(&*kit).send(draft("m0", "u-c", "vorher"), NOW),
            ));
        }
        let host = Overtaken {
            kit: Arc::clone(&kit),
            other: Arc::new(Mutex::new(Some(draft("m-b", "u-b", "von B")))),
        };
        let first = posted(block_on(
            ChatStore::new(&host).send(draft("m-a", "u-a", "von A"), NOW),
        ));

        let page = block_on(ChatStore::new(&*kit).page(ORG, &shop(), None, 50)).unwrap();
        let texts: Vec<&str> = page.page.items.iter().map(text).collect();
        let base = usize::from(existing);
        assert_eq!(texts[base..], ["von B", "von A"], "existing: {existing}");
        assert_eq!(first.seq, Seq((base + 2).to_string()));
        let pulse = block_on(ChatStore::new(&*kit).pulse(ORG)).unwrap();
        assert_eq!(pulse.channels[SHOP], u64::try_from(base).unwrap() + 2);

        let page_writes = kit
            .kv_calls()
            .into_iter()
            .filter(|c| c.key == page_key(ORG, SHOP).unwrap())
            .filter(|c| matches!(c.op, KvOp::Create | KvOp::Update { .. }))
            .count();
        assert_eq!(
            page_writes,
            base + 3,
            "A's first write lost and was retried"
        );
    }
}

/// A backoff that records the attempts it paused after.
#[derive(Debug, Default, Clone)]
struct Recorded(Arc<Mutex<Vec<usize>>>);

impl Backoff for Recorded {
    fn pause(&self, attempt: usize) -> impl Future<Output = ()> + Send {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(attempt);
        std::future::ready(())
    }
}

#[test]
fn a_lost_compare_and_set_pauses_before_it_tries_again() {
    let kit = Arc::new(host());
    let host = Overtaken {
        kit: Arc::clone(&kit),
        other: Arc::new(Mutex::new(Some(draft("m-b", "u-b", "von B")))),
    };
    let recorded = Recorded::default();
    let store = ChatStore::new(&host).with_backoff(recorded.clone());
    posted(block_on(store.send(draft("m-a", "u-a", "von A"), NOW)));
    let pauses = recorded.0.lock().unwrap().clone();
    assert_eq!(pauses, [0], "one lost page write, one pause");
}

#[test]
fn the_jittered_backoff_pauses_on_the_hosts_clock() {
    let test_host = TestHost::new(FakeHost::new());
    block_on(Jittered(&test_host).pause(0));
    block_on(Jittered(&test_host).pause(3));
    // The test host's "random" bytes are 0, 1, then 2, 3.
    assert_eq!(
        test_host.pauses(),
        [
            backoff_ns(0, u16::from_le_bytes([0, 1])),
            backoff_ns(3, u16::from_le_bytes([2, 3]))
        ]
    );
    assert!(
        test_host
            .pauses()
            .iter()
            .all(|&ns| ns <= 8 * BACKOFF_BASE_NS)
    );

    let dry = TestHost::new(FakeHost::new()).with_entropy(0);
    block_on(Jittered(&dry).pause(0));
    assert_eq!(dry.pauses(), [backoff_ns(0, u16::MAX / 2)]);
}

/// Sends `draft` until the store holds it: a request that lost too often
/// fails, and the client sends the same message again.
fn send_until_stored<H: Host>(store: &ChatStore<H>, draft: &Draft) {
    loop {
        match block_on(store.send(draft.clone(), NOW)) {
            Ok(Sent::Posted(_) | Sent::Replayed(_)) => return,
            Err(ChatError::Contended) => {}
            other => panic!("{other:?}"),
        }
    }
}

/// Writer `w` sends `each` messages of its own.
fn write_as(host: &FakeHost, w: usize, each: usize) {
    let store = ChatStore::new(host);
    for i in 0..each {
        let draft = draft(&format!("m-{w}-{i}"), &format!("u-{w}"), "x");
        send_until_stored(&store, &draft);
    }
}

#[test]
fn writers_on_threads_lose_nothing() {
    let host = host();
    let (writers, each) = (4, 25);
    std::thread::scope(|scope| {
        for w in 0..writers {
            let host = &host;
            scope.spawn(move || write_as(host, w, each));
        }
    });
    let store = ChatStore::new(&host);
    let read = block_on(store.page(ORG, &shop(), None, 100)).unwrap();
    let expected: Vec<String> = (1..=writers * each).map(|n| n.to_string()).collect();
    assert_eq!(seqs(&read.page), expected);
    let mut ids: Vec<&str> = read.page.items.iter().map(|m| m.id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), writers * each);
    assert_eq!(block_on(store.pulse(ORG)).unwrap().channels[SHOP], 100);
    assert_eq!(host.stream_messages(STREAM).len(), writers * each);
}

// ---------------------------------------------------------------------------
// Replays

#[test]
fn a_replayed_key_posts_once_and_keeps_the_first_text() {
    let host = host();
    let store = ChatStore::new(&host);
    let first = posted(block_on(store.send(draft("m1", "u-a", "Hallo"), NOW)));
    let calls = host.stream_calls().len();

    let again = block_on(store.send(draft("m1", "u-a", "Hallo, nochmal"), NOW + 5));
    assert_eq!(again, Ok(Sent::Replayed(first.clone())));
    assert_eq!(host.stream_calls().len(), calls, "the window answered it");
    assert_eq!(host.stream_messages(STREAM).len(), 1);
    let read = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    assert_eq!(read.page.items, [first]);
}

#[test]
fn a_message_id_of_another_sender_is_taken() {
    let host = host();
    let store = ChatStore::new(&host);
    posted(block_on(store.send(draft("m1", "u-a", "Hallo"), NOW)));
    let other_sender = block_on(store.send(draft("m1", "u-b", "meins"), NOW));
    assert_eq!(other_sender, Err(ChatError::IdTaken));
    assert_eq!(host.stream_messages(STREAM).len(), 1);
}

#[test]
fn one_client_id_in_two_channels_or_organisations_is_two_messages() {
    let host = host();
    let store = ChatStore::new(&host);
    posted(block_on(store.send(draft("m1", "u-a", "bei A"), NOW)));

    let mut elsewhere = draft("m1", "u-a", "anderer Kanal");
    elsewhere.channel = ChannelId::from("c-other");
    let in_channel = posted(block_on(store.send(elsewhere, NOW)));
    assert_eq!(text(&in_channel), "anderer Kanal");

    let mut other_org = draft("m1", "u-a", "bei B");
    other_org.org = "o-other".into();
    let in_org = posted(block_on(store.send(other_org, NOW)));
    assert_eq!(text(&in_org), "bei B", "never org A's text");

    let a = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    let b = block_on(store.page("o-other", &shop(), None, 50)).unwrap();
    assert_eq!(a.page.items.iter().map(text).collect::<Vec<_>>(), ["bei A"]);
    assert_eq!(b.page.items.iter().map(text).collect::<Vec<_>>(), ["bei B"]);
    let ids: Vec<String> = host
        .stream_calls()
        .into_iter()
        .filter_map(|call| match call.op {
            StreamOp::Publish { msg_id, .. } => Some(msg_id),
            StreamOp::Get { .. } => None,
        })
        .collect();
    assert_eq!(
        ids,
        [
            "o-worldformers.c-shop.m1",
            "o-worldformers.c-other.m1",
            "o-other.c-shop.m1"
        ]
    );
}

#[test]
fn a_stream_duplicate_on_another_subject_is_taken() {
    let host = host();
    let store = ChatStore::new(&host);
    // Whatever stored this, it is not this channel's message.
    let stray = serde_json::to_vec(&serde_json::json!({ "x": 1 })).unwrap();
    let msg_id = stream_id(ORG, SHOP, "m1").unwrap();
    block_on(
        host.stream(STREAM)
            .publish("chat.elsewhere.msg", &msg_id, stray),
    )
    .unwrap();
    let sent = block_on(store.send(draft("m1", "u-a", "Hallo"), NOW));
    assert_eq!(sent, Err(ChatError::IdTaken));
    let read = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    assert_eq!(read.page.items, []);
}

#[test]
fn a_message_id_must_be_a_short_token() {
    let host = host();
    let store = ChatStore::new(&host);
    for bad in [String::new(), "a b".into(), "x".repeat(ID_MAX + 1)] {
        let sent = block_on(store.send(draft(&bad, "u-a", "x"), NOW));
        assert_eq!(sent, Err(ChatError::Invalid("message id")), "{bad:?}");
    }
    let mut reply = draft("ok", "u-a", "x");
    reply.reply_to = Some(MessageId::from("a/b"));
    assert_eq!(
        block_on(store.send(reply, NOW)),
        Err(ChatError::Invalid("reply"))
    );
    posted(block_on(
        store.send(draft(&"x".repeat(ID_MAX), "u-a", "x"), NOW),
    ));
    assert_eq!(host.stream_messages(STREAM).len(), 1);
}

#[test]
fn a_replay_restores_a_pulse_its_first_request_did_not_reach() {
    let host = host();
    let store = ChatStore::new(&host);
    posted(block_on(store.send(draft("m1", "u-a", "Hallo"), NOW)));
    block_on(host.kv(BUCKET).delete(&format!("pulse.{ORG}"))).unwrap();
    assert_eq!(block_on(store.pulse(ORG)).unwrap().channels.get(SHOP), None);

    let replay = block_on(store.send(draft("m1", "u-a", "Hallo"), NOW));
    assert!(matches!(replay, Ok(Sent::Replayed(_))), "{replay:?}");
    assert_eq!(block_on(store.pulse(ORG)).unwrap().channels[SHOP], 1);
}

#[test]
fn a_send_that_died_after_its_publish_joins_once_on_its_retry() {
    let host = host();
    let store = ChatStore::new(&host);
    // The first attempt published, then its request died.
    let stored = StoredMessage {
        id: MessageId::from("m1"),
        channel: shop(),
        author: draft("m1", "u-a", "").author,
        at: Timestamp::from("2026-12-18T09:29:59.000Z"),
        reply_to: None,
        body: MessageBody::Text {
            text: "erster Versuch".into(),
            mentions: Vec::new(),
        },
    };
    let bytes = serde_json::to_vec(&stored).unwrap();
    let stream = host.stream(STREAM);
    let msg_id = stream_id(ORG, SHOP, "m1").unwrap();
    block_on(stream.publish(&subject(ORG, SHOP).unwrap(), &msg_id, bytes)).unwrap();

    let retried = posted(block_on(
        store.send(draft("m1", "u-a", "zweiter Versuch"), NOW),
    ));
    assert_eq!(text(&retried), "erster Versuch");
    assert_eq!(retried.at.as_str(), "2026-12-18T09:29:59.000Z");
    assert_eq!(retried.seq, Seq::from("1"));
    assert_eq!(host.stream_messages(STREAM).len(), 1);

    let once_more = block_on(store.send(draft("m1", "u-a", "dritter"), NOW));
    assert_eq!(once_more, Ok(Sent::Replayed(retried)));
    let read = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    assert_eq!(seqs(&read.page), ["1"]);
}

#[test]
fn a_key_retried_after_the_window_let_it_go_does_not_come_back() {
    let host = host();
    let store = ChatStore::new(&host);
    let first = posted(block_on(store.send(draft("old", "u-0", "alt"), NOW)));
    // Enough messages, from enough users, to push it out of the window.
    for i in 0..WINDOW_MESSAGES {
        let user = format!("u-{}", 1 + i / SENDS_PER_WINDOW);
        posted(block_on(
            store.send(draft(&format!("m{i}"), &user, "neu"), NOW),
        ));
    }
    let read = block_on(store.page(ORG, &shop(), None, 100)).unwrap();
    assert!(read.page.items.iter().all(|m| m.id != first.id));

    let retried = block_on(store.send(draft("old", "u-0", "alt"), NOW));
    assert_eq!(retried, Ok(Sent::AgedOut));
    assert_eq!(host.stream_messages(STREAM).len(), WINDOW_MESSAGES + 1);
    let read = block_on(store.page(ORG, &shop(), None, 1)).unwrap();
    assert_eq!(read.last, u64::try_from(WINDOW_MESSAGES).unwrap() + 1);
}

#[test]
fn a_send_whose_join_failed_joins_on_its_retry_after_the_window_moved_on() {
    let host = host();
    let store = ChatStore::new(&host);
    // The first attempt published, then its join failed; meanwhile long
    // messages pushed older ones out of the window.
    let lost = draft("lost", "u-a", "verloren");
    let stored = StoredMessage {
        id: lost.id.clone(),
        channel: shop(),
        author: lost.author.clone(),
        at: Timestamp::from("2026-12-18T09:29:59.000Z"),
        reply_to: None,
        body: lost.body.clone(),
    };
    let stream = host.stream(STREAM);
    block_on(stream.publish(
        &subject(ORG, SHOP).unwrap(),
        &stream_id(ORG, SHOP, "lost").unwrap(),
        serde_json::to_vec(&stored).unwrap(),
    ))
    .unwrap();
    let long = "x".repeat(60 * 1024);
    for i in 0..12 {
        posted(block_on(
            store.send(draft(&format!("l{i}"), "u-b", &long), NOW),
        ));
    }
    let read = block_on(store.page(ORG, &shop(), None, 100)).unwrap();
    assert!(read.page.items.len() < 12, "the window let some go");

    let retried = posted(block_on(store.send(lost, NOW)));
    assert_eq!(text(&retried), "verloren");
    assert_eq!(retried.seq, Seq::from("13"));
}

#[test]
fn two_organisations_with_one_channel_id_share_nothing() {
    let host = host();
    let store = ChatStore::new(&host);
    posted(block_on(store.send(draft("m1", "u-a", "bei A"), NOW)));
    let mut other = draft("m2", "u-a", "bei B");
    other.org = "o-other".into();
    let in_b = posted(block_on(store.send(other, NOW)));
    assert_eq!(in_b.seq, Seq::from("1"));

    let a = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    let b = block_on(store.page("o-other", &shop(), None, 50)).unwrap();
    assert_eq!(a.page.items.iter().map(text).collect::<Vec<_>>(), ["bei A"]);
    assert_eq!(b.page.items.iter().map(text).collect::<Vec<_>>(), ["bei B"]);
    assert_eq!(
        block_on(store.mark_read("o-other", "u-a", &shop(), 1)),
        Ok(1)
    );
    assert_eq!(block_on(store.cursors(ORG, "u-a")).unwrap().get(SHOP), None);
}

#[test]
fn a_failed_publish_leaves_nothing_and_its_retry_posts() {
    let host = host();
    let store = ChatStore::new(&host);
    host.fail_next_stream(KitError::Timeout);
    let failed = block_on(store.send(draft("m1", "u-a", "Hallo"), NOW));
    assert_eq!(failed, Err(ChatError::Host(KitError::Timeout)));
    assert_eq!(host.kv_value(BUCKET, &page_key(ORG, SHOP).unwrap()), None);

    let message = posted(block_on(store.send(draft("m1", "u-a", "Hallo"), NOW)));
    assert_eq!(message.seq, Seq::from("1"));
}

#[test]
fn a_reply_counts_in_its_thread() {
    let host = host();
    let store = ChatStore::new(&host);
    let parent = posted(block_on(store.send(draft("p", "u-a", "Frage"), NOW)));
    let mut reply = draft("r", "u-b", "Antwort");
    reply.reply_to = Some(parent.id.clone());
    let reply = posted(block_on(store.send(reply, NOW)));
    assert_eq!(reply.reply_to, Some(parent.id));
    let read = block_on(store.page(ORG, &shop(), None, 50)).unwrap();
    let replies: Vec<u32> = read.page.items.iter().map(|m| m.replies).collect();
    assert_eq!(replies, [1, 0]);
}

// ---------------------------------------------------------------------------
// Cursors

#[test]
fn positions_and_read_cursors_only_move_forward() {
    let host = host();
    let store = ChatStore::new(&host);
    let mut last = 0;
    for i in 0..5 {
        let message = posted(block_on(
            store.send(draft(&format!("m{i}"), "u-a", "x"), NOW),
        ));
        let seq: u64 = message.seq.as_str().parse().unwrap();
        assert!(seq > last, "{seq} after {last}");
        last = seq;
    }

    assert_pages_after_and_before(&store);
    assert_read_cursors_only_move_forward(&host, &store);
}

/// Pages after a cursor and before a position, over the five messages.
fn assert_pages_after_and_before(store: &ChatStore<FakeHost>) {
    let after = block_on(store.page(ORG, &shop(), Some(2), 2)).unwrap();
    assert_eq!(seqs(&after.page), ["3", "4"]);
    assert_eq!(after.page.next_cursor, Some(Seq::from("4")));
    let rest = block_on(store.page(ORG, &shop(), Some(4), 50)).unwrap();
    assert_eq!(seqs(&rest.page), ["5"]);
    assert_eq!(rest.page.next_cursor, Some(Seq::from("5")));
    let nothing = block_on(store.page(ORG, &shop(), Some(5), 50)).unwrap();
    assert_eq!(seqs(&nothing.page), Vec::<&str>::new());
    assert_eq!(
        nothing.page.next_cursor,
        Some(Seq::from("5")),
        "the cursor given"
    );
    let empty = block_on(store.page(ORG, &ChannelId::from("c-leer"), None, 50)).unwrap();
    assert_eq!(empty.page.next_cursor, Some(Seq::from("0")));

    let history = block_on(store.history(ORG, &shop(), 3, 1)).unwrap();
    assert_eq!(seqs(&history.page), ["2"]);
    assert_eq!(history.page.next_cursor, Some(Seq::from("2")));
    let start = block_on(store.history(ORG, &shop(), 2, 50)).unwrap();
    assert_eq!(start.page.next_cursor, None, "the start of the channel");
}

/// The read cursor of `u-a` over the five messages, and none for a
/// channel without messages.
fn assert_read_cursors_only_move_forward(host: &FakeHost, store: &ChatStore<FakeHost>) {
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 3)), Ok(3));
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 2)), Ok(3));
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 4)), Ok(4));
    assert_eq!(
        block_on(store.mark_read(ORG, "u-a", &shop(), u64::MAX)),
        Ok(5),
        "never past the channel's last position"
    );
    let cursors = block_on(store.cursors(ORG, "u-a")).unwrap();
    assert_eq!(cursors.get(SHOP), Some(&5));
    assert_eq!(block_on(store.pulse(ORG)).unwrap().channels[SHOP], 5);

    let calls = host.kv_calls().len();
    let empty = ChannelId::from("c-leer");
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &empty, 9)), Ok(0));
    let writes = host.kv_calls()[calls..]
        .iter()
        .filter(|c| !matches!(c.op, KvOp::Get | KvOp::GetRevision))
        .count();
    assert_eq!(writes, 0, "no entry for a channel without messages");
    assert_eq!(
        block_on(store.cursors(ORG, "u-a")).unwrap().get("c-leer"),
        None
    );
}

#[test]
fn a_read_cursor_keeps_the_send_count_and_unknown_fields() {
    let host = host();
    let store = ChatStore::new(&host);
    let key = cursor_key(ORG, "u-a").unwrap();
    let kv = host.kv(BUCKET);
    block_on(kv.create(
        &key,
        br#"{"reads":{},"sent":[{"at":1,"id":"m0"}],"later":{"x":1}}"#.to_vec(),
    ))
    .unwrap();
    posted(block_on(store.send(draft("m1", "u-b", "x"), NOW)));
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 1)), Ok(1));
    let stored: serde_json::Value =
        serde_json::from_slice(&host.kv_value(BUCKET, &key).unwrap()).unwrap();
    assert_eq!(
        stored,
        serde_json::json!({
            "reads": { SHOP: 1 },
            "sent": [{ "at": 1, "id": "m0" }],
            "later": { "x": 1 }
        })
    );
}

// ---------------------------------------------------------------------------
// The polled paths

/// One read of a polled path; true when it answered.
type Read<'a> = Box<dyn Fn() -> bool + 'a>;

#[test]
fn the_polled_paths_make_no_stream_call_and_one_key_value_read() {
    let host = host();
    let store = ChatStore::new(&host);
    for i in 0..3 {
        posted(block_on(
            store.send(draft(&format!("m{i}"), "u-a", "x"), NOW),
        ));
    }
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 2)), Ok(2));
    let stream_calls = host.stream_calls().len();

    let reads: [(&str, Read<'_>); 5] = [
        (
            "newest page",
            Box::new(|| block_on(store.page(ORG, &shop(), None, 50)).is_ok()),
        ),
        (
            "page after",
            Box::new(|| block_on(store.page(ORG, &shop(), Some(1), 50)).is_ok()),
        ),
        (
            "history",
            Box::new(|| block_on(store.history(ORG, &shop(), 3, 50)).is_ok()),
        ),
        ("pulse", Box::new(|| block_on(store.pulse(ORG)).is_ok())),
        (
            "cursors",
            Box::new(|| block_on(store.cursors(ORG, "u-a")).is_ok()),
        ),
    ];
    for (name, read) in reads {
        let before = host.kv_calls().len();
        assert!(read(), "{name}");
        let ops: Vec<KvOp> = host.kv_calls()[before..].iter().map(|c| c.op).collect();
        assert_eq!(ops, [KvOp::GetRevision], "{name}");
    }
    // A read mark is no poll, but it reads the page to bound the cursor,
    // and leaves the stream alone too.
    let before = host.kv_calls().len();
    assert_eq!(block_on(store.mark_read(ORG, "u-a", &shop(), 1)), Ok(2));
    let ops: Vec<KvOp> = host.kv_calls()[before..].iter().map(|c| c.op).collect();
    assert_eq!(
        ops,
        [KvOp::GetRevision, KvOp::GetRevision],
        "unchanged: no write"
    );
    assert_eq!(
        host.stream_calls().len(),
        stream_calls,
        "a polled path called the stream"
    );
}

// ---------------------------------------------------------------------------
// Size and rate

#[test]
fn a_message_over_64_kib_is_refused_before_anything_is_stored() {
    let host = host();
    let store = ChatStore::new(&host);
    let refused = block_on(store.send(draft("big", "u-a", &"x".repeat(64 * 1024)), NOW));
    assert!(
        matches!(refused, Err(ChatError::TooLarge { bytes }) if bytes > 64 * 1024),
        "{refused:?}"
    );
    assert_eq!(host.stream_calls(), []);
    assert_eq!(host.kv_calls(), []);

    let fits = block_on(store.send(draft("ok", "u-a", &"x".repeat(63 * 1024)), NOW));
    assert!(matches!(fits, Ok(Sent::Posted(_))), "{fits:?}");
}

#[test]
fn thirty_messages_a_minute_per_user() {
    let host = host();
    let store = ChatStore::new(&host);
    for i in 0..SENDS_PER_WINDOW {
        posted(block_on(
            store.send(draft(&format!("m{i}"), "u-a", "x"), NOW),
        ));
    }
    let published = host.stream_messages(STREAM).len();
    let limited = block_on(store.send(draft("over", "u-a", "x"), NOW + 1_000));
    assert_eq!(
        limited,
        Err(ChatError::RateLimited {
            retry_after_ms: SEND_WINDOW_MS - 1_000
        })
    );
    assert_eq!(
        host.stream_messages(STREAM).len(),
        published,
        "not published"
    );

    let replay = block_on(store.send(draft("m0", "u-a", "x"), NOW + 1_000));
    assert!(
        matches!(replay, Ok(Sent::Replayed(_))),
        "a retry is not a new send"
    );
    posted(block_on(
        store.send(draft("other", "u-b", "x"), NOW + 1_000),
    ));
    posted(block_on(
        store.send(draft("later", "u-a", "x"), NOW + SEND_WINDOW_MS),
    ));
}

// ---------------------------------------------------------------------------
// The manifest

/// The value list of `name = { field = [...] }` under `[capabilities]`.
fn app_toml_list(name: &str, field: &str) -> Vec<String> {
    let text = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("app.toml")).unwrap();
    let line = text
        .lines()
        .skip_while(|line| line.trim() != "[capabilities]")
        .skip(1)
        .take_while(|line| !line.trim_start().starts_with('['))
        .find_map(|line| line.trim().strip_prefix(name))
        .unwrap_or_else(|| panic!("app.toml has no [capabilities] {name}"));
    let list = line.split('#').next().unwrap_or_default();
    let list = list
        .split_once(field)
        .unwrap_or_else(|| panic!("{name} has no {field}"))
        .1;
    list.split('"')
        .skip(1)
        .step_by(2)
        .map(str::to_owned)
        .collect()
}

#[test]
fn app_toml_names_the_bucket_and_the_stream_of_the_code() {
    assert_eq!(app_toml_list("keyvalue", "buckets"), [BUCKET]);
    assert_eq!(app_toml_list("messaging", "streams"), [STREAM]);
}

#[test]
fn the_dev_grant_covers_the_bucket_the_stream_and_its_subjects() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let wash = fs::read_to_string(root.join(".wash/config.yaml")).unwrap();
    assert!(
        wash.contains(&format!("bucket-allow: {BUCKET}\n")),
        "{wash}"
    );
    assert!(
        wash.contains(&format!("stream-allow: {STREAM}\n")),
        "{wash}"
    );
    assert!(wash.contains(",chat.>\n"), "{wash}");
    assert!(subject(ORG, SHOP).unwrap().starts_with("chat."));
}
