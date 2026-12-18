//! `GET /api/v1/pulse` through the whole frame: what it answers, what it
//! costs when nothing changed (counted), `304`, the refresh at most every
//! 15 s per organisation and taken by exactly one of two requests, the
//! Offen counts, the unread counts, and the sections when a source is
//! down.

mod common;

use std::future::Future;
use std::sync::Arc;

use axum::http::Method;
use common::scenario::{OWNER, ScenarioHost, get_as, owner_get, send_on, write_as};
use common::{ASSETS, Answer, assert_error};
use portal::Ambient;
use portal::chat::pulse::{REFRESH_MS, STALE_MS};
use portal::chat::{BUCKET, PulseRecord};
use portal::http::routes::join;
use portal::kit::fake::{KvCall, KvOp, block_on};
use portal::kit::{Host, KitError, Kv};
use portal::platform::wire::{DELIVERY_PROJECTS, INSIGHT_ALERTS};
use portal::settings::BUILD;
use portal_domain::ball::{Kind, item_id};
use serde_json::{Value, json};

const ORG: &str = "nordwerk";
const JONAS: &str = "fx-default-jonas-0001";
const PULSE_KEY: &str = "pulse.nordwerk";

fn pulse(host: &Arc<ScenarioHost>, etag: Option<&str>) -> Answer {
    let headers: Vec<(&str, &str)> = etag.map(|tag| ("if-none-match", tag)).into_iter().collect();
    send_on(host, get_as(Some(OWNER), "/api/v1/pulse", &headers))
}

fn ok(answer: &Answer) -> Value {
    assert_eq!(answer.status, 200, "{}", answer.text());
    answer.json()
}

fn kv_since(host: &ScenarioHost, from: usize) -> Vec<KvCall> {
    host.kit().kv_calls()[from..].to_vec()
}

fn record(host: &ScenarioHost) -> PulseRecord {
    serde_json::from_slice(&host.kit().kv_value(BUCKET, PULSE_KEY).unwrap()).unwrap()
}

fn say(host: &Arc<ScenarioHost>, session: &str, channel: &str, key: &str) {
    let path = format!("/api/v1/chat/channels/{channel}/messages");
    let answer = send_on(
        host,
        write_as(
            Method::POST,
            Some(session),
            &path,
            Some(key),
            &json!({ "text": key }),
        ),
    );
    assert_eq!(answer.status, 201, "{}", answer.text());
}

fn channel<'a>(pulse: &'a Value, id: &str) -> &'a Value {
    pulse["channels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("{id} not in {pulse}"))
}

// ---------------------------------------------------------------------------
// What it answers

#[test]
fn the_first_pulse_refreshes_and_counts_the_owner_s_items() {
    let host = ScenarioHost::new("default");
    let first = pulse(&host, None);
    let value = ok(&first);
    assert_eq!(
        host.ops(),
        [
            "identity.session.get",
            "delivery.projects",
            "insight.alerts",
            "insight.tasks"
        ],
        "the refresh's reads serve the counts too"
    );
    assert_eq!(host.most_in_flight(), 3, "the refresh's reads are joined");
    assert_eq!(value["build"], BUILD);
    assert_eq!(
        value["offen"],
        json!({ "mine": 3, "others": 0, "rev": "0" })
    );
    assert_eq!(
        value["channels"],
        json!([
            { "id": "c-shop", "unread": 0, "waiting": true },
            { "id": "c-lager", "unread": 0, "waiting": false },
            { "id": "c-b2b", "unread": 0, "waiting": true },
            { "id": "plattform", "unread": 0, "waiting": false },
        ])
    );
    assert_eq!(value["revs"]["projects"], "fx-default-projects-1");
    assert!(value["revs"]["glance"].is_string());
    assert_eq!(
        value["sections"],
        json!({ "chat": "ok", "delivery": "ok", "insight": "ok" })
    );
    assert_eq!(value["pollMs"], 4000);
    assert_eq!(
        first.header("etag"),
        Some(format!("\"{BUILD}.u-mara.{}\"", value["cursor"].as_str().unwrap()).as_str())
    );
    // The counts are the Offen page's.
    let offen = owner_get(&host, "/api/v1/offen").json();
    let mine = offen["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["mine"] == true)
        .count();
    assert_eq!(value["offen"]["mine"], mine);
}

// ---------------------------------------------------------------------------
// The cost when nothing changed

#[test]
fn a_pulse_in_which_nothing_changed_costs_one_kv_read_and_one_identity_call() {
    let host = ScenarioHost::new("default");
    let first = pulse(&host, None);
    let etag = first.header("etag").unwrap().to_owned();
    host.advance(REFRESH_MS - 1);
    host.forget();
    let kv = host.kit().kv_calls().len();
    let stream = host.kit().stream_calls().len();

    let again = pulse(&host, Some(&etag));
    assert_eq!(again.status, 304, "{}", again.text());
    assert!(again.body.is_empty(), "a 304 has no body");
    assert_eq!(again.header("etag"), Some(etag.as_str()));
    assert_eq!(host.ops(), ["identity.session.get"]);
    let reads = kv_since(&host, kv);
    assert_eq!(reads.len(), 1, "{reads:?}");
    assert_eq!(reads[0].op, KvOp::GetRevision);
    assert_eq!(reads[0].key, PULSE_KEY);
    assert_eq!(host.kit().stream_calls().len(), stream, "never the stream");

    // Without the tag, the unread counts cost the cursors' read.
    host.forget();
    let kv = host.kit().kv_calls().len();
    let whole = pulse(&host, None);
    assert_eq!(ok(&whole), ok(&first));
    assert_eq!(host.ops(), ["identity.session.get"]);
    let keys: Vec<String> = kv_since(&host, kv).into_iter().map(|c| c.key).collect();
    assert_eq!(keys, [PULSE_KEY, "cursor.nordwerk.u-mara"]);
}

#[test]
fn a_new_message_changes_the_tag_and_the_channel() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let first = pulse(&host, None);
    let etag = first.header("etag").unwrap().to_owned();
    say(&host, JONAS, "c-lager", "j-1");
    say(&host, JONAS, "c-lager", "j-2");
    let moved = pulse(&host, Some(&etag));
    let value = ok(&moved);
    assert_ne!(moved.header("etag"), Some(etag.as_str()));
    assert_ne!(value["cursor"], ok(&first)["cursor"]);
    assert_eq!(
        channel(&value, "c-lager"),
        &json!({ "id": "c-lager", "lastSeq": "2", "unread": 2, "waiting": false })
    );
}

#[test]
fn a_read_mark_in_another_tab_reaches_this_tab_s_pulse() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    say(&host, JONAS, "c-lager", "j-1");
    let first = pulse(&host, None);
    assert_eq!(channel(&ok(&first), "c-lager")["unread"], 1);
    let etag = first.header("etag").unwrap().to_owned();
    let read = send_on(
        &host,
        write_as(
            Method::PUT,
            Some(OWNER),
            "/api/v1/chat/channels/c-lager/read",
            None,
            &json!({ "seq": "1" }),
        ),
    );
    assert_eq!(read.status, 200);
    let after = pulse(&host, Some(&etag));
    assert_eq!(channel(&ok(&after), "c-lager")["unread"], 0);
    // A mark that moves nothing changes nothing.
    let etag = after.header("etag").unwrap().to_owned();
    let same = send_on(
        &host,
        write_as(
            Method::PUT,
            Some(OWNER),
            "/api/v1/chat/channels/c-lager/read",
            None,
            &json!({ "seq": "1" }),
        ),
    );
    assert_eq!(same.status, 200);
    assert_eq!(pulse(&host, Some(&etag)).status, 304);
}

#[test]
fn another_user_s_pulse_and_read_mark_leave_mine_at_304() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    say(&host, JONAS, "c-lager", "j-1");
    let etag = pulse(&host, None).header("etag").unwrap().to_owned();
    let theirs = send_on(&host, get_as(Some(JONAS), "/api/v1/pulse", &[]));
    assert_eq!(theirs.status, 200);
    let read = send_on(
        &host,
        write_as(
            Method::PUT,
            Some(JONAS),
            "/api/v1/chat/channels/c-lager/read",
            None,
            &json!({ "seq": "1" }),
        ),
    );
    assert_eq!(read.status, 200);
    assert_eq!(pulse(&host, Some(&etag)).status, 304);
}

#[test]
fn a_tag_never_confirms_another_user_s_pulse() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["owner"]);
    let etag = pulse(&host, None).header("etag").unwrap().to_owned();
    let theirs = send_on(
        &host,
        get_as(Some(JONAS), "/api/v1/pulse", &[("if-none-match", &etag)]),
    );
    assert_eq!(theirs.status, 200);
}

// ---------------------------------------------------------------------------
// The refresh

#[test]
fn the_refresh_runs_at_most_every_fifteen_seconds_per_organisation() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    pulse(&host, None);
    host.forget();
    host.advance(REFRESH_MS - 1);
    pulse(&host, None);
    send_on(&host, get_as(Some(JONAS), "/api/v1/pulse", &[]));
    assert!(
        !host.ops().iter().any(|op| op == "delivery.projects"),
        "{:?}",
        host.ops()
    );
    host.forget();
    host.advance(1);
    pulse(&host, None);
    let projects = host
        .calls()
        .into_iter()
        .filter(|call| call.op() == "delivery.projects")
        .collect::<Vec<_>>();
    assert_eq!(projects.len(), 1);
    assert_eq!(
        projects[0].body,
        json!({ "ifRev": "fx-default-projects-1" }),
        "the projects only when they changed"
    );
    assert_eq!(
        record(&host).refreshed_ms,
        common::scenario::FIXTURE_NOW_MS + REFRESH_MS
    );
}

/// Runs two requests at once in one task: each yields at every bus and
/// key-value call, so both read the record before either writes.
fn both(host: &Arc<ScenarioHost>, a: &str, b: &str) -> (Answer, Answer) {
    fn one(host: &Arc<ScenarioHost>, session: &str) -> impl Future<Output = Answer> {
        let host = Arc::clone(host);
        let request = get_as(Some(session), "/api/v1/pulse", &[]);
        async move {
            let response = portal::http::handle(host, ASSETS, request).await;
            let (parts, body) = response.into_parts();
            let body = axum::body::to_bytes(body, usize::MAX)
                .await
                .unwrap()
                .to_vec();
            Answer {
                status: parts.status.as_u16(),
                headers: parts.headers,
                body,
            }
        }
    }
    block_on(join(one(host, a), one(host, b)))
}

#[test]
fn the_refresh_is_taken_by_exactly_one_of_two_concurrent_requests() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["owner"]);
    pulse(&host, None);
    send_on(&host, get_as(Some(JONAS), "/api/v1/pulse", &[]));
    host.advance(REFRESH_MS);
    host.kv_yields();
    host.forget();
    let kv = host.kit().kv_calls().len();

    let (a, b) = both(&host, OWNER, JONAS);
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(b.status, 200, "{}", b.text());
    let refreshes = host
        .ops()
        .iter()
        .filter(|op| *op == "delivery.projects")
        .count();
    assert_eq!(refreshes, 1, "{:?}", host.ops());
    // Both read the record, both tried to take the refresh from the same
    // revision, and one lost.
    let takes: Vec<KvOp> = kv_since(&host, kv)
        .into_iter()
        .filter(|call| call.key == PULSE_KEY && matches!(call.op, KvOp::Update { .. }))
        .map(|call| call.op)
        .collect();
    assert!(takes.len() >= 2, "{takes:?}");
    assert_eq!(takes[0], takes[1], "the same revision: a race");
    assert_eq!(
        record(&host).refreshed_ms,
        common::scenario::FIXTURE_NOW_MS + REFRESH_MS
    );
}

// ---------------------------------------------------------------------------
// The Offen counts

#[test]
fn an_offen_action_moves_the_revision_and_the_counts() {
    let host = ScenarioHost::new("default");
    let first = ok(&pulse(&host, None));
    let task = item_id(Kind::Task, &["fx-t-1"]);
    let path = format!("/api/v1/offen/{task}/actions");
    let done = send_on(
        &host,
        write_as(
            Method::POST,
            Some(OWNER),
            &path,
            Some("k-1"),
            &json!({ "action": "done" }),
        ),
    );
    assert_eq!(done.status, 200, "{}", done.text());
    host.forget();
    let after = ok(&pulse(&host, None));
    assert_eq!(after["offen"]["mine"], 2);
    assert_ne!(after["offen"]["rev"], first["offen"]["rev"]);
    assert_eq!(
        host.ops(),
        ["identity.session.get", "insight.alerts", "insight.tasks"],
        "counted again, no refresh"
    );
    // Counted, they stand: the next pulse reads nothing more.
    host.forget();
    pulse(&host, None);
    assert_eq!(host.ops(), ["identity.session.get"]);
}

#[test]
fn a_mention_is_counted_for_its_holder_and_marks_its_channel() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let jonas = format!("u-{JONAS}");
    let before = send_on(&host, get_as(Some(JONAS), "/api/v1/pulse", &[])).json();
    let sent = send_on(
        &host,
        write_as(
            Method::POST,
            Some(OWNER),
            "/api/v1/chat/channels/plattform/messages",
            Some("m-1"),
            &json!({ "text": "@Jonas?", "mentions": [jonas] }),
        ),
    );
    assert_eq!(sent.status, 201);
    let after = send_on(&host, get_as(Some(JONAS), "/api/v1/pulse", &[])).json();
    assert_eq!(
        after["offen"]["mine"],
        before["offen"]["mine"].as_u64().unwrap() + 1
    );
    assert_eq!(channel(&after, "plattform")["waiting"], true);
    let mara = ok(&pulse(&host, None));
    assert_eq!(mara["offen"]["others"], 1, "Bei anderen");
}

#[test]
fn an_item_marked_done_is_counted_again_at_its_recheck() {
    let host = ScenarioHost::new("default");
    let alert = item_id(Kind::Alert, &["HttpLatencyHigh", "Checkout langsam"]);
    let path = format!("/api/v1/offen/{alert}/actions");
    let done = send_on(
        &host,
        write_as(
            Method::POST,
            Some(OWNER),
            &path,
            Some("k-1"),
            &json!({ "action": "done" }),
        ),
    );
    assert_eq!(done.status, 200, "{}", done.text());
    assert_eq!(ok(&pulse(&host, None))["offen"]["mine"], 2);
    // Keep the refresh and the counts' own age out of it: four hours on,
    // the alert is back.
    host.advance(portal_domain::reason::ALERT_RECHECK_MS);
    assert_eq!(ok(&pulse(&host, None))["offen"]["mine"], 3);
}

// ---------------------------------------------------------------------------
// Sections

#[test]
fn insight_down_keeps_the_last_counts_and_drops_the_glance_revision() {
    let host = ScenarioHost::new("default");
    let first = ok(&pulse(&host, None));
    host.fail(&INSIGHT_ALERTS, KitError::Timeout);
    host.advance(REFRESH_MS);
    let down = ok(&pulse(&host, None));
    assert_eq!(down["sections"]["insight"], "unavailable");
    assert_eq!(down["revs"].get("glance"), None);
    assert_eq!(down["revs"]["projects"], "fx-default-projects-1");
    assert_eq!(down["offen"], first["offen"], "the last counts stand");
    // While insight is down, a pulse does not try it for the counts.
    host.forget();
    host.advance(STALE_MS);
    let later = ok(&pulse(&host, None));
    assert_eq!(later["sections"]["insight"], "unavailable");
    let alerts = host
        .ops()
        .iter()
        .filter(|op| *op == "insight.alerts")
        .count();
    assert_eq!(alerts, 1, "the refresh only: {:?}", host.ops());

    host.restore(&INSIGHT_ALERTS);
    host.advance(REFRESH_MS);
    let back = ok(&pulse(&host, None));
    assert_eq!(back["sections"]["insight"], "ok");
    assert!(back["revs"]["glance"].is_string());
}

#[test]
fn delivery_down_keeps_the_channels_and_drops_the_project_revision() {
    let host = ScenarioHost::new("default");
    ok(&pulse(&host, None));
    host.fail(&DELIVERY_PROJECTS, KitError::NoResponders);
    host.advance(REFRESH_MS);
    let down = ok(&pulse(&host, None));
    assert_eq!(down["sections"]["delivery"], "unavailable");
    assert_eq!(down["revs"], json!({}));
    assert_eq!(
        down["channels"].as_array().unwrap().len(),
        4,
        "the last projects"
    );
}

#[test]
fn a_refresh_that_never_finished_shows_as_stale() {
    let host = ScenarioHost::new("default");
    ok(&pulse(&host, None));
    // The refresh was taken a moment ago, but its answers are old.
    let mut stale = record(&host);
    let now = host.now_unix_ms() + STALE_MS + 1;
    host.advance(STALE_MS + 1);
    stale.refreshed_ms = now;
    let kv = Host::kv(&*host, BUCKET);
    block_on(kv.put(PULSE_KEY, serde_json::to_vec(&stale).unwrap())).unwrap();
    let value = ok(&pulse(&host, None));
    assert_eq!(value["sections"]["delivery"], "stale");
    assert_eq!(value["sections"]["insight"], "stale");
}

#[test]
fn the_platform_s_own_project_is_only_for_the_platform_view() {
    let host = ScenarioHost::new("default");
    ok(&pulse(&host, None));
    let mut record = record(&host);
    let mut text = serde_json::to_value(&record).unwrap();
    text["delivery"]["projects"] =
        json!([{ "id": "plattform", "platform": true }, { "id": "shop" }]);
    record = serde_json::from_value(text).unwrap();
    let kv = Host::kv(&*host, BUCKET);
    block_on(kv.put(PULSE_KEY, serde_json::to_vec(&record).unwrap())).unwrap();
    let ids: Vec<String> = ok(&pulse(&host, None))["channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["c-shop", "plattform"]);

    host.roles("fx-default-ops-0001", &["platform-admin"]);
    let admin = send_on(
        &host,
        get_as(Some("fx-default-ops-0001"), "/api/v1/pulse", &[]),
    )
    .json();
    assert_eq!(admin["channels"][0]["id"], "c-plattform");
}

#[test]
fn a_refresh_passes_if_rev_only_from_the_view_that_read_it() {
    // In scenario `demo`, Mara has `console.platform.view` and Jonas not.
    let host = ScenarioHost::new("demo");
    let mara = "fx-demo-mara-000001";
    let jonas = "fx-demo-jonas-00001";
    let pulse_of = |session: &str| {
        let answer = send_on(&host, get_as(Some(session), "/api/v1/pulse", &[]));
        let value = ok(&answer);
        let projects: Vec<Value> = host
            .calls()
            .into_iter()
            .filter(|call| call.op() == "delivery.projects")
            .map(|call| call.body)
            .collect();
        host.forget();
        host.advance(REFRESH_MS);
        (value, projects)
    };
    let ids = |pulse: &Value| -> Vec<String> {
        pulse["channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_owned())
            .collect()
    };
    let (theirs, asked) = pulse_of(jonas);
    assert_eq!(asked, [json!({})]);
    assert!(!ids(&theirs).contains(&"c-plattform".to_owned()));
    let (admin, asked) = pulse_of(mara);
    assert_eq!(asked, [json!({})], "another view's revision is not hers");
    assert!(ids(&admin).contains(&"c-plattform".to_owned()), "{admin}");
    let (_, asked) = pulse_of(mara);
    assert_eq!(asked, [json!({ "ifRev": "fx-demo-projects-full-1" })]);
    let (theirs, asked) = pulse_of(jonas);
    assert_eq!(asked, [json!({})]);
    assert!(!ids(&theirs).contains(&"c-plattform".to_owned()));
    let (admin, _) = pulse_of(mara);
    assert!(
        ids(&admin).contains(&"c-plattform".to_owned()),
        "kept for her view"
    );
}

#[test]
fn without_a_session_the_pulse_reads_nothing() {
    let host = ScenarioHost::new("default");
    assert_error(
        &send_on(&host, get_as(None, "/api/v1/pulse", &[])),
        401,
        "unauthenticated",
    );
    assert!(host.kit().kv_calls().is_empty(), "nothing read");
    assert_error(
        &send_on(&host, get_as(Some(OWNER), "/api/v1/pulse?cursor=", &[])),
        400,
        "invalid",
    );
    assert_eq!(ORG, "nordwerk");
}

#[test]
fn the_store_down_is_unavailable() {
    let host = ScenarioHost::new("default");
    host.kit()
        .fail_next_kv(KitError::Unavailable("down".into()));
    assert_error(&pulse(&host, None), 503, "unavailable");
}
