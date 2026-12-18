//! The chat routes through the whole frame, on the fake capabilities of
//! the protocol package's scenarios and the kit's fake bucket and stream:
//! channels, sending and replays, pages, read cursors, mentions into
//! Offen, roles, the export, and that no direct message exists.

mod common;

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::http::Method;
use common::assert_error;
use common::scenario::{OWNER, ScenarioHost, get_as, owner_get, send_on, write_as};
use portal::chat::export::EXPORT_SCAN;
use portal::chat::{ChatStore, Draft, STREAM, Sent};
use portal::http::routes::chat::{
    CHAT_EXPORT, CHAT_ROUTES, GENERAL_CHANNELS, NDJSON, Place, place,
};
use portal::http::routes::offen::OFFEN_ROUTES;
use portal::http::routes::pulse::PULSE;
use portal::http::routes::{READ_ROUTES, RouteSpec};
use portal::kit::KitError;
use portal::kit::fake::block_on;
use portal::platform::wire::{DELIVERY_PROJECT, DELIVERY_PROJECTS};
use portal_api::{
    Actor, ActorKind, ChannelId, ChannelKind, ChatExportLine, Message, MessageBody, MessageId,
};
use portal_domain::ball::{Kind, item_id};
use serde_json::{Value, json};

const ORG: &str = "nordwerk";
const MARA: &str = "u-mara";
const JONAS: &str = "fx-default-jonas-0001";
const LESEN: &str = "fx-default-lesen-0001";

fn send_as(
    host: &Arc<ScenarioHost>,
    session: &str,
    channel: &str,
    key: Option<&str>,
    body: &Value,
) -> common::Answer {
    let path = format!("/api/v1/chat/channels/{channel}/messages");
    send_on(
        host,
        write_as(Method::POST, Some(session), &path, key, body),
    )
}

fn say(host: &Arc<ScenarioHost>, channel: &str, key: &str, text: &str) -> Message {
    let answer = send_as(host, OWNER, channel, Some(key), &json!({ "text": text }));
    assert_eq!(answer.status, 201, "{}", answer.text());
    serde_json::from_slice(&answer.body).unwrap()
}

fn read_as(host: &Arc<ScenarioHost>, session: &str, channel: &str, seq: &str) -> common::Answer {
    let path = format!("/api/v1/chat/channels/{channel}/read");
    send_on(
        host,
        write_as(
            Method::PUT,
            Some(session),
            &path,
            None,
            &json!({ "seq": seq }),
        ),
    )
}

fn channel<'a>(list: &'a Value, id: &str) -> &'a Value {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("{id} not in {list}"))
}

fn texts(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["body"]["text"].as_str().unwrap().to_owned())
        .collect()
}

// ---------------------------------------------------------------------------
// Channels

#[test]
fn the_channels_are_one_per_project_and_the_general_ones() {
    let host = ScenarioHost::new("default");
    let list = owner_get(&host, "/api/v1/chat/channels");
    assert_eq!(list.status, 200, "{}", list.text());
    assert_eq!(host.ops(), ["identity.session.get", "delivery.projects"]);
    assert_eq!(host.most_in_flight(), 2, "joined");
    assert_eq!(
        list.json(),
        json!({ "items": [
            { "id": "c-shop", "kind": "project", "name": "shop", "project": "shop", "unread": 0 },
            { "id": "c-lager", "kind": "project", "name": "lager", "project": "lager", "unread": 0 },
            { "id": "c-b2b", "kind": "project", "name": "b2b", "project": "b2b", "unread": 0 },
            { "id": "plattform", "kind": "general", "name": "plattform", "unread": 0 },
        ]})
    );
    assert!(list.header("etag").is_some());

    say(&host, "c-shop", "m-1", "Eins");
    say(&host, "c-shop", "m-2", "Zwei");
    let list = owner_get(&host, "/api/v1/chat/channels").json();
    assert_eq!(channel(&list, "c-shop")["lastSeq"], "2");
    assert_eq!(channel(&list, "c-shop")["unread"], 2);
    assert_eq!(channel(&list, "c-shop").get("readSeq"), None);

    assert_eq!(read_as(&host, OWNER, "c-shop", "1").status, 200);
    let list = owner_get(&host, "/api/v1/chat/channels").json();
    assert_eq!(channel(&list, "c-shop")["readSeq"], "1");
    assert_eq!(channel(&list, "c-shop")["unread"], 1);
}

#[test]
fn the_channel_list_answers_304_until_something_moves() {
    let host = ScenarioHost::new("default");
    let first = owner_get(&host, "/api/v1/chat/channels");
    let etag = first.header("etag").unwrap().to_owned();
    let again = send_on(
        &host,
        get_as(
            Some(OWNER),
            "/api/v1/chat/channels",
            &[("if-none-match", &etag)],
        ),
    );
    assert_eq!(again.status, 304);
    assert!(again.body.is_empty(), "a 304 has no body");
    say(&host, "plattform", "m-1", "Hallo");
    let moved = send_on(
        &host,
        get_as(
            Some(OWNER),
            "/api/v1/chat/channels",
            &[("if-none-match", &etag)],
        ),
    );
    assert_eq!(moved.status, 200);
    assert_ne!(moved.header("etag"), Some(etag.as_str()));
}

#[test]
fn delivery_down_fails_the_project_channels_but_not_the_general_ones() {
    let host = ScenarioHost::new("default");
    host.fail(&DELIVERY_PROJECTS, KitError::NoResponders);
    host.fail(&DELIVERY_PROJECT, KitError::NoResponders);
    assert_error(
        &owner_get(&host, "/api/v1/chat/channels"),
        503,
        "unavailable",
    );
    assert_error(
        &owner_get(&host, "/api/v1/chat/channels/c-shop/messages"),
        503,
        "unavailable",
    );
    say(&host, "plattform", "m-1", "geht noch");
    let page = owner_get(&host, "/api/v1/chat/channels/plattform/messages");
    assert_eq!(page.status, 200);
    assert_eq!(texts(&page.json()), ["geht noch"]);
}

// ---------------------------------------------------------------------------
// Sending, pages and read cursors

#[test]
fn a_send_posts_once_and_its_retry_answers_the_first_message() {
    let host = ScenarioHost::new("default");
    let first = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("0190a0b2-0000-7000-8000-000000000002"),
        &json!({ "text": "Ja, ab April." }),
    );
    assert_eq!(first.status, 201, "{}", first.text());
    let message: Message = serde_json::from_slice(&first.body).unwrap();
    assert_eq!(message.id.as_str(), "0190a0b2-0000-7000-8000-000000000002");
    assert_eq!(message.channel.as_str(), "c-shop");
    assert_eq!(message.seq.as_str(), "1");
    assert_eq!(
        message.author,
        Actor {
            id: MARA.into(),
            kind: ActorKind::Human,
            name: "Mara Lindqvist".into()
        }
    );
    assert_eq!(host.ops(), ["identity.session.get", "delivery.project"]);
    assert_eq!(host.most_in_flight(), 2, "joined");

    let retry = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("0190a0b2-0000-7000-8000-000000000002"),
        &json!({ "text": "anders" }),
    );
    assert_eq!(retry.status, 200);
    let again: Message = serde_json::from_slice(&retry.body).unwrap();
    assert_eq!(again, message, "the first send stands");
    assert_eq!(host.kit().stream_messages(STREAM).len(), 1);

    host.roles(JONAS, &["entwickler"]);
    let taken = send_as(
        &host,
        JONAS,
        "c-shop",
        Some("0190a0b2-0000-7000-8000-000000000002"),
        &json!({ "text": "meins" }),
    );
    assert_error(&taken, 409, "conflict");
}

#[test]
fn a_reply_joins_its_thread() {
    let host = ScenarioHost::new("default");
    let root = say(&host, "c-shop", "m-1", "Frage");
    let reply = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("m-2"),
        &json!({ "text": "Antwort", "replyTo": root.id.as_str() }),
    );
    assert_eq!(reply.status, 201);
    assert_eq!(reply.json()["replyTo"], "m-1");
    let page = owner_get(&host, "/api/v1/chat/channels/c-shop/messages").json();
    assert_eq!(page["items"][0]["replies"], 1);
}

#[test]
fn pages_go_forward_from_a_cursor_and_back_into_history() {
    let host = ScenarioHost::new("default");
    for i in 1..=5 {
        say(&host, "c-shop", &format!("m-{i}"), &format!("n{i}"));
    }
    let newest = owner_get(&host, "/api/v1/chat/channels/c-shop/messages?limit=2").json();
    assert_eq!(texts(&newest), ["n4", "n5"]);
    assert_eq!(newest["nextCursor"], "5");
    let after = owner_get(&host, "/api/v1/chat/channels/c-shop/messages?after=3").json();
    assert_eq!(texts(&after), ["n4", "n5"]);
    let nothing = owner_get(&host, "/api/v1/chat/channels/c-shop/messages?after=5").json();
    assert_eq!(nothing, json!({ "items": [], "nextCursor": "5" }));
    let history = owner_get(
        &host,
        "/api/v1/chat/channels/c-shop/messages?before=4&limit=2",
    )
    .json();
    assert_eq!(texts(&history), ["n2", "n3"]);
    assert_eq!(history["nextCursor"], "2");
    let start = owner_get(&host, "/api/v1/chat/channels/c-shop/messages?before=2").json();
    assert_eq!(texts(&start), ["n1"]);
    assert_eq!(start.get("nextCursor"), None);
    // Channels never share messages.
    let other = owner_get(&host, "/api/v1/chat/channels/c-lager/messages").json();
    assert_eq!(other["items"], json!([]));
}

#[test]
fn a_read_cursor_moves_forward_only_and_never_past_the_last_message() {
    let host = ScenarioHost::new("default");
    say(&host, "c-shop", "m-1", "a");
    say(&host, "c-shop", "m-2", "b");
    let read = read_as(&host, OWNER, "c-shop", "2");
    assert_eq!(read.status, 200, "{}", read.text());
    assert_eq!(read.json(), json!({ "channel": "c-shop", "seq": "2" }));
    assert_eq!(
        read_as(&host, OWNER, "c-shop", "1").json(),
        json!({ "channel": "c-shop", "seq": "2" })
    );
    assert_eq!(
        read_as(&host, OWNER, "c-shop", "99").json(),
        json!({ "channel": "c-shop", "seq": "2" })
    );
    assert_eq!(
        read_as(&host, OWNER, "c-lager", "3").json(),
        json!({ "channel": "c-lager", "seq": "0" }),
        "a channel without messages has nothing to read"
    );
}

#[test]
fn thirty_messages_a_minute_then_429_with_retry_after() {
    let host = ScenarioHost::new("default");
    for i in 0..30 {
        say(&host, "c-shop", &format!("m-{i}"), "x");
    }
    let refused = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("m-31"),
        &json!({ "text": "x" }),
    );
    assert_error(&refused, 429, "rate-limited");
    assert_eq!(refused.header("retry-after"), Some("60"));
}

#[test]
fn malformed_requests_are_refused_before_any_write() {
    let host = ScenarioHost::new("default");
    let cases: [(&str, Option<&str>, Value); 6] = [
        ("c-shop", None, json!({ "text": "a" })),
        ("c-shop", Some("a b"), json!({ "text": "a" })),
        ("c-shop", Some("m-1"), json!({ "text": "" })),
        ("c-shop", Some("m-1"), json!({ "text": "a", "x": 1 })),
        (
            "c-shop",
            Some("m-1"),
            json!({ "text": "a", "mentions": (0..21).map(|i| format!("u-{i}")).collect::<Vec<_>>() }),
        ),
        (
            "c-shop",
            Some("m-1"),
            json!({ "text": "a", "mentions": ["a b"] }),
        ),
    ];
    for (channel, key, body) in cases {
        let answer = send_as(&host, OWNER, channel, key, &body);
        assert_error(&answer, 400, "invalid");
    }
    assert_error(
        &owner_get(
            &host,
            "/api/v1/chat/channels/c-shop/messages?after=1&before=3",
        ),
        400,
        "invalid",
    );
    assert_error(
        &owner_get(&host, "/api/v1/chat/channels/c-shop/messages?after=01"),
        400,
        "invalid",
    );
    assert_error(&read_as(&host, OWNER, "c-shop", "x"), 400, "invalid");
    assert!(
        host.kit().stream_messages(STREAM).is_empty(),
        "nothing posted"
    );
    assert!(host.calls().is_empty(), "no call before the input is good");
}

#[test]
fn an_unknown_channel_is_404() {
    let host = ScenarioHost::new("default");
    // Not a project delivery shows: delivery says not-found.
    let unknown = send_as(&host, OWNER, "c-nope", Some("m-1"), &json!({ "text": "a" }));
    assert_error(&unknown, 404, "not-found");
    // Neither kind: no delivery call at all.
    host.forget();
    assert_error(
        &owner_get(&host, "/api/v1/chat/channels/random/messages"),
        404,
        "not-found",
    );
    assert_eq!(host.ops(), ["identity.session.get"]);
    assert!(
        host.kit().stream_messages(STREAM).is_empty(),
        "nothing posted"
    );
}

// ---------------------------------------------------------------------------
// Roles

#[test]
fn lesen_reads_and_marks_but_does_not_send() {
    let host = ScenarioHost::new("default");
    host.roles(LESEN, &["lesen"]);
    say(&host, "c-shop", "m-1", "a");
    let page = send_on(
        &host,
        get_as(Some(LESEN), "/api/v1/chat/channels/c-shop/messages", &[]),
    );
    assert_eq!(page.status, 200);
    assert_eq!(read_as(&host, LESEN, "c-shop", "1").status, 200);
    let refused = send_as(&host, LESEN, "c-shop", Some("m-2"), &json!({ "text": "b" }));
    assert_error(&refused, 403, "forbidden");
    assert_eq!(host.kit().stream_messages(STREAM).len(), 1);
}

#[test]
fn a_session_without_roles_reads_no_channel() {
    let host = ScenarioHost::new("default");
    host.roles("fx-default-none-0001", &[]);
    for path in [
        "/api/v1/chat/channels",
        "/api/v1/chat/channels/plattform/messages",
    ] {
        let answer = send_on(&host, get_as(Some("fx-default-none-0001"), path, &[]));
        assert_error(&answer, 403, "forbidden");
    }
}

#[test]
fn without_a_session_no_chat_route_reads_or_writes() {
    let host = ScenarioHost::new("default");
    assert_error(
        &send_on(&host, get_as(None, "/api/v1/chat/channels", &[])),
        401,
        "unauthenticated",
    );
    let path = "/api/v1/chat/channels/plattform/messages";
    let answer = send_on(
        &host,
        write_as(
            Method::POST,
            None,
            path,
            Some("m-1"),
            &json!({ "text": "a" }),
        ),
    );
    assert_error(&answer, 401, "unauthenticated");
    assert!(
        host.kit().stream_messages(STREAM).is_empty(),
        "nothing posted"
    );
    assert!(host.kit().kv_calls().is_empty(), "nothing read");
}

// ---------------------------------------------------------------------------
// Mentions

#[test]
fn a_mention_reaches_the_mentioned_users_offen_once() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let jonas = format!("u-{JONAS}");
    let sent = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("m-1"),
        &json!({ "text": "@Jonas Gutscheine auch für Firmenkunden?", "mentions": [jonas, jonas, MARA] }),
    );
    assert_eq!(sent.status, 201, "{}", sent.text());
    assert_eq!(
        sent.json()["body"]["mentions"],
        json!([jonas, MARA]),
        "each once"
    );
    // A retry records nothing new.
    let retry = send_as(
        &host,
        OWNER,
        "c-shop",
        Some("m-1"),
        &json!({ "text": "x", "mentions": [jonas] }),
    );
    assert_eq!(retry.status, 200);

    let item = item_id(Kind::Mention, &["c-shop", "m-1", &jonas]);
    let page = send_on(&host, get_as(Some(JONAS), "/api/v1/offen", &[])).json();
    let mine: Vec<&Value> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["source"]["type"] == "mention")
        .collect();
    assert_eq!(mine.len(), 1, "{page}");
    assert_eq!(mine[0]["id"], item.as_str());
    assert_eq!(mine[0]["mine"], true);
    assert_eq!(mine[0]["from"]["name"], "Mara Lindqvist");
    assert_eq!(mine[0]["projects"], json!(["shop"]));
    assert_eq!(mine[0]["title"], "@Jonas Gutscheine auch für Firmenkunden?");
    // Nobody named Jonas in the channel yet: his id stands for his name.
    assert_eq!(mine[0]["holder"]["name"], jonas.as_str());
    // Mara's own mention of herself is no item.
    let own = owner_get(&host, "/api/v1/offen").json();
    assert!(
        own["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i["source"]["type"] != "mention" || i["holder"]["id"] != MARA),
        "{own}"
    );
}

#[test]
fn a_mention_names_its_holder_as_the_channel_knows_them() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let jonas = format!("u-{JONAS}");
    let hello = send_as(
        &host,
        JONAS,
        "plattform",
        Some("j-1"),
        &json!({ "text": "Hallo" }),
    );
    assert_eq!(hello.status, 201);
    let name = hello.json()["author"]["name"].clone();
    let sent = send_as(
        &host,
        OWNER,
        "plattform",
        Some("m-1"),
        &json!({ "text": "@Jonas", "mentions": [jonas] }),
    );
    assert_eq!(sent.status, 201);
    let page = send_on(&host, get_as(Some(JONAS), "/api/v1/offen", &[])).json();
    let row = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["source"]["type"] == "mention")
        .unwrap()
        .clone();
    assert_eq!(row["holder"]["name"], name);
    assert_eq!(row["projects"], json!([]), "a general channel has none");
}

fn mention_rows(page: &Value) -> Vec<Value> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["source"]["type"] == "mention")
        .cloned()
        .collect()
}

#[test]
fn a_mention_in_the_platform_s_channel_reaches_only_the_platform_view() {
    // In scenario `demo`, Mara is owner and platform-admin; Jonas does
    // not see the platform project.
    let host = ScenarioHost::new("demo");
    let mara = "fx-demo-mara-000001";
    let jonas = "fx-demo-jonas-00001";
    let lea = "fx-demo-lea-0000001";
    let platform = send_as(
        &host,
        mara,
        "c-plattform",
        Some("m-1"),
        &json!({ "text": "Cluster-Wartung heute Nacht", "mentions": ["u-jonas", "u-lea"] }),
    );
    assert_eq!(platform.status, 201, "{}", platform.text());
    let shop = send_as(
        &host,
        mara,
        "c-shop",
        Some("m-2"),
        &json!({ "text": "Gutscheine?", "mentions": ["u-jonas"] }),
    );
    assert_eq!(shop.status, 201, "{}", shop.text());

    for session in [jonas, lea] {
        let page = send_on(&host, get_as(Some(session), "/api/v1/offen", &[])).json();
        let rows = mention_rows(&page);
        assert!(
            rows.iter()
                .all(|r| r["title"] != "Cluster-Wartung heute Nacht"),
            "{session}: {page}"
        );
    }
    let jonas_rows =
        mention_rows(&send_on(&host, get_as(Some(jonas), "/api/v1/offen", &[])).json());
    assert_eq!(jonas_rows.len(), 1, "the shop's mention stays");
    assert_eq!(jonas_rows[0]["title"], "Gutscheine?");
    // Its item cannot be acted on either.
    let item = item_id(Kind::Mention, &["c-plattform", "m-1", "u-jonas"]);
    let act = send_on(
        &host,
        write_as(
            Method::POST,
            Some(jonas),
            &format!("/api/v1/offen/{item}/actions"),
            Some("k-1"),
            &json!({ "action": "done" }),
        ),
    );
    assert_error(&act, 404, "not-found");
    // The platform view sees it, held by others.
    let own = mention_rows(&send_on(&host, get_as(Some(mara), "/api/v1/offen", &[])).json());
    assert!(
        own.iter()
            .any(|r| r["title"] == "Cluster-Wartung heute Nacht"),
        "{own:?}"
    );
}

#[test]
fn a_flood_of_mentions_pushes_out_its_own_and_never_another_s() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let real = send_as(
        &host,
        OWNER,
        "plattform",
        Some("m-real"),
        &json!({ "text": "@Jonas schau mal", "mentions": [format!("u-{JONAS}")] }),
    );
    assert_eq!(real.status, 201);
    // 16 sends of 20 made-up ids: more than the record holds, within the
    // send rate.
    for round in 0..16 {
        let mentions: Vec<String> = (0..20).map(|i| format!("u-fake-{round}-{i}")).collect();
        let flood = send_as(
            &host,
            JONAS,
            "plattform",
            Some(&format!("j-{round}")),
            &json!({ "text": "spam", "mentions": mentions }),
        );
        assert_eq!(flood.status, 201, "{}", flood.text());
    }
    let page = send_on(&host, get_as(Some(JONAS), "/api/v1/offen", &[])).json();
    let mine: Vec<Value> = mention_rows(&page)
        .into_iter()
        .filter(|r| r["mine"] == true)
        .collect();
    assert_eq!(mine.len(), 1, "{page}");
    assert_eq!(mine[0]["title"], "@Jonas schau mal");
}

// ---------------------------------------------------------------------------
// No direct messages

#[test]
fn no_direct_message_route_exists() {
    let host = ScenarioHost::new("default");
    for path in [
        "/api/v1/chat/dm",
        "/api/v1/chat/dms",
        "/api/v1/chat/direct/u-jonas/messages",
        "/api/v1/chat/users/u-jonas/messages",
        "/api/v1/chat/channels/dm-u-jonas/messages",
        "/api/v1/chat/channels/u-jonas/messages",
    ] {
        let read = owner_get(&host, path);
        assert_error(&read, 404, "not-found");
        let write = send_on(
            &host,
            write_as(
                Method::POST,
                Some(OWNER),
                path,
                Some("m-1"),
                &json!({ "text": "psst" }),
            ),
        );
        assert_error(&write, 404, "not-found");
    }
    assert!(
        host.kit().stream_messages(STREAM).is_empty(),
        "nothing posted"
    );

    let tables: Vec<&RouteSpec> = READ_ROUTES
        .iter()
        .chain(&CHAT_ROUTES)
        .chain(&OFFEN_ROUTES)
        .chain([&PULSE, &CHAT_EXPORT])
        .collect();
    for route in tables {
        for word in ["dm", "direct", "user", "private"] {
            assert!(
                !route.path.split('/').any(|part| part.contains(word)),
                "{}",
                route.path
            );
        }
    }
    // A channel is a project's or the organisation's, nobody else's.
    assert!(serde_json::from_value::<ChannelKind>(json!("direct")).is_err());
    assert_eq!(place("c-shop"), Some(Place::Project("shop")));
    assert_eq!(place("plattform"), Some(Place::General("plattform")));
    assert_eq!(place("u-jonas"), None);
    assert!(GENERAL_CHANNELS.iter().all(|id| !id.starts_with("c-")));
}

// ---------------------------------------------------------------------------
// The export

fn export(host: &Arc<ScenarioHost>, session: &str, after: Option<&str>) -> common::Answer {
    let path = after.map_or_else(
        || "/api/v1/chat/export".to_owned(),
        |after| format!("/api/v1/chat/export?after={after}"),
    );
    send_on(host, get_as(Some(session), &path, &[]))
}

fn lines(answer: &common::Answer) -> Vec<ChatExportLine> {
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.header("content-type"), Some(NDJSON));
    answer
        .text()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn seed(host: &Arc<ScenarioHost>, org: &str, channel: &str, id: &str, at: u64) -> Message {
    let store = ChatStore::new(&**host);
    let draft = Draft {
        org: org.into(),
        channel: ChannelId::from(channel),
        id: MessageId::from(id),
        author: Actor {
            id: MARA.into(),
            kind: ActorKind::Human,
            name: "Mara".into(),
        },
        reply_to: None,
        body: MessageBody::Text {
            text: id.into(),
            mentions: Vec::new(),
        },
    };
    match block_on(store.send(draft, at)).unwrap() {
        Sent::Posted(message) => message,
        other @ (Sent::Replayed(_) | Sent::AgedOut) => panic!("{other:?}"),
    }
}

#[test]
fn the_export_is_complete_in_stream_order_and_only_the_organisation_s() {
    let host = ScenarioHost::new("default");
    let mut expected = Vec::new();
    // More than a page of the stream and more than a channel's window,
    // in two channels, with another organisation's messages between.
    let total = usize::try_from(EXPORT_SCAN).unwrap() + 120;
    let mut at = 1_000_000;
    for i in 0..total {
        // 30 a minute per user: move the clock on.
        at += 2_500;
        let channel = if i % 3 == 0 { "plattform" } else { "c-shop" };
        expected.push(seed(&host, ORG, channel, &format!("m-{i}"), at).id);
        if i % 50 == 0 {
            seed(&host, "andere", "c-shop", &format!("x-{i}"), at);
        }
    }

    let mut seen = Vec::new();
    let mut after: Option<String> = None;
    let mut pages = 0;
    loop {
        pages += 1;
        let page = lines(&export(&host, OWNER, after.as_deref()));
        let (last, messages) = page.split_last().unwrap();
        for line in messages {
            match line {
                ChatExportLine::Message { id, author, .. } => {
                    assert_eq!(author.id.as_str(), MARA);
                    seen.push(id.clone());
                }
                other @ (ChatExportLine::Unreadable { .. }
                | ChatExportLine::Next { .. }
                | ChatExportLine::End) => panic!("{other:?}"),
            }
        }
        match last {
            ChatExportLine::Next { cursor } => after = Some(cursor.0.clone()),
            ChatExportLine::End => break,
            other @ (ChatExportLine::Message { .. } | ChatExportLine::Unreadable { .. }) => {
                panic!("{other:?}")
            }
        }
        assert!(pages < 10);
    }
    assert!(pages >= 2, "{pages}");
    assert_eq!(seen, expected, "every message once, in the stream's order");

    // The window holds the newest 200 of c-shop only; the export had all.
    let shop = total - total.div_ceil(3);
    let oldest = shop - 199;
    let path = format!("/api/v1/chat/channels/c-shop/messages?before={oldest}");
    assert_eq!(owner_get(&host, &path).json()["items"], json!([]));
}

#[test]
fn an_empty_history_exports_its_end() {
    let host = ScenarioHost::new("default");
    assert_eq!(lines(&export(&host, OWNER, None)), [ChatExportLine::End]);
    assert_error(&export(&host, OWNER, Some("x")), 400, "invalid");
}

#[test]
fn only_the_owner_exports() {
    let host = ScenarioHost::new("default");
    say(&host, "c-shop", "m-1", "geheim");
    for role in ["admin", "entwickler", "lesen", "platform-admin"] {
        let handle = format!("fx-default-{role}-0001");
        host.roles(&handle, &[role]);
        assert_error(&export(&host, &handle, None), 403, "forbidden");
    }
    assert_error(
        &send_on(&host, get_as(None, "/api/v1/chat/export", &[])),
        401,
        "unauthenticated",
    );
    host.roles("fx-default-boss-0001", &["owner"]);
    let lines = lines(&export(&host, "fx-default-boss-0001", None));
    assert_eq!(lines.len(), 2);
}

#[test]
fn a_message_this_build_cannot_read_is_named_not_skipped() {
    let host = ScenarioHost::new("default");
    seed(&host, ORG, "c-shop", "m-1", 1);
    // Another build's message on the organisation's subject.
    let stream = portal::kit::Host::stream(&*host, STREAM);
    let published = block_on(portal::kit::Stream::publish(
        &stream,
        "chat.nordwerk.c-shop.msg",
        "nordwerk.c-shop.v9",
        br#"{"v":9}"#.to_vec(),
    ))
    .unwrap();
    seed(&host, ORG, "c-shop", "m-2", 2);
    let page = lines(&export(&host, OWNER, None));
    let kinds: BTreeSet<String> = page
        .iter()
        .map(|line| {
            serde_json::to_value(line).unwrap()["type"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert!(kinds.contains("unreadable"), "{page:?}");
    assert!(page.contains(&ChatExportLine::Unreadable {
        stream_seq: published.seq.to_string().into()
    }));
    assert_eq!(page.last(), Some(&ChatExportLine::End));
}
