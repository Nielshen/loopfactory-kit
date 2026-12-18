//! Offen through the whole frame, on the fake capabilities of the protocol
//! package's scenarios and the kit's fake bucket: the projection of the
//! default scenario, done and "wieder offen", Rückgängig, replays,
//! missing data, mentions, roles and malformed requests.

mod common;

use std::sync::Arc;

use axum::http::Method;
use common::assert_error;
use common::scenario::{FIXTURE_NOW_MS, OWNER, ScenarioHost, get_as, owner_get, send_on, write_as};
use portal::chat::offen::MENTIONS_MAX;
use portal::chat::{Act, BUCKET, Mention, OffenStore, PulseRecord};
use portal::http::routes::offen::{OFFEN, OFFEN_ACTION, OFFEN_ROUTES, OFFEN_UNDO};
use portal::kit::fake::{KvOp, block_on};
use portal::kit::{Host, KitError, Kv};
use portal::platform::wire::{INSIGHT_ALERTS, INSIGHT_TASKS};
use portal_api::{Actor, ActorKind, OffenActionAccepted, OffenPage};
use portal_domain::ball::{Kind, Verb, item_id};
use portal_domain::reason::{ALERT_RECHECK_MS, TASK_RECHECK_MS};
use serde_json::{Value, json};

const ORG: &str = "nordwerk";
const MARA: &str = "u-mara";
const JONAS: &str = "fx-default-jonas-0001";

fn error_rate() -> String {
    item_id(Kind::Alert, &["HttpErrorRateHigh", "Fehlerquote erhöht"])
}

fn latency() -> String {
    item_id(Kind::Alert, &["HttpLatencyHigh", "Checkout langsam"])
}

fn task() -> String {
    item_id(Kind::Task, &["fx-t-1"])
}

fn page(host: &Arc<ScenarioHost>, path: &str) -> OffenPage {
    let answer = owner_get(host, path);
    assert_eq!(answer.status, 200, "{}", answer.text());
    serde_json::from_slice(&answer.body).unwrap()
}

fn offen(host: &Arc<ScenarioHost>) -> Value {
    let answer = owner_get(host, "/api/v1/offen");
    assert_eq!(answer.status, 200, "{}", answer.text());
    answer.json()
}

fn ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

fn item<'a>(page: &'a Value, id: &str) -> &'a Value {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id)
        .unwrap_or_else(|| panic!("{id} not in {page}"))
}

fn post_as(
    host: &Arc<ScenarioHost>,
    session: &str,
    id: &str,
    key: Option<&str>,
    body: &Value,
) -> common::Answer {
    let path = format!("/api/v1/offen/{id}/actions");
    send_on(
        host,
        write_as(Method::POST, Some(session), &path, key, body),
    )
}

fn post(host: &Arc<ScenarioHost>, id: &str, key: &str, action: &str) -> common::Answer {
    post_as(host, OWNER, id, Some(key), &json!({ "action": action }))
}

fn accepted(answer: &common::Answer) -> OffenActionAccepted {
    assert_eq!(answer.status, 200, "{}", answer.text());
    serde_json::from_slice(&answer.body).unwrap()
}

fn delete(host: &Arc<ScenarioHost>, id: &str, action: &str) -> common::Answer {
    let path = format!("/api/v1/offen/{id}/actions/{action}");
    send_on(
        host,
        write_as(Method::DELETE, Some(OWNER), &path, None, &Value::Null),
    )
}

fn kv_writes(host: &ScenarioHost) -> usize {
    host.kit()
        .kv_calls()
        .iter()
        .filter(|call| !matches!(call.op, KvOp::Get | KvOp::GetRevision))
        .count()
}

fn alert(id: &str, rule: &str, project: &str, severity: &str, since: &str) -> Value {
    json!({
        "id": id, "rule": rule, "severity": severity, "state": "firing",
        "title": "Fehlerquote erhöht", "project": project, "env": "prod",
        "since": since, "silenced": false
    })
}

fn alerts(host: &ScenarioHost, items: &[Value]) {
    host.reply(
        &INSIGHT_ALERTS,
        json!({ "rev": format!("r-{}", items.len()), "value": { "items": items } }),
    );
}

fn actor(id: &str, name: &str) -> Actor {
    Actor {
        id: id.into(),
        kind: ActorKind::Human,
        name: name.to_owned(),
    }
}

fn mention(holder: &str, message: &str) -> Mention {
    Mention {
        channel: "c-shop".into(),
        message: message.into(),
        holder: actor(holder, holder),
        from: actor("a-ops", "ops-agent"),
        title: "Gutscheine auch für Firmenkunden?".into(),
        at_ms: FIXTURE_NOW_MS - 60_000,
        projects: vec!["shop".into()],
        platform: false,
        settled: None,
    }
}

fn record(host: &ScenarioHost, mention: Mention) -> bool {
    block_on(OffenStore::new(host).mention(ORG, mention)).unwrap()
}

fn offen_rev(host: &ScenarioHost) -> u64 {
    let bytes = host
        .kit()
        .kv_value(BUCKET, &format!("pulse.{ORG}"))
        .unwrap_or_default();
    serde_json::from_slice::<PulseRecord>(&bytes).map_or(0, |pulse| pulse.offen)
}

// ---------------------------------------------------------------------------
// The projection

#[test]
fn the_default_scenario_shows_the_owner_s_firing_alerts_and_task() {
    let host = ScenarioHost::new("default");
    let page = offen(&host);
    // Oldest first: the error rate since 08:15, the latency since 08:40,
    // the task due on 7 March. The resolved alert is no item.
    assert_eq!(ids(&page), [error_rate(), latency(), task()]);
    assert_error_rate_item(item(&page, &error_rate()));
    assert_task_item(item(&page, &task()));
    assert!(page.get("nextCursor").is_none());
    // A plain read writes nothing.
    assert_eq!(kv_writes(&host), 0);
    let typed: OffenPage = serde_json::from_value(page).unwrap();
    assert_eq!(typed.items.len(), 3);
}

/// The default scenario's error-rate alert, as Mara sees it.
fn assert_error_rate_item(rate: &Value) {
    assert_eq!(rate["source"]["type"], "alert");
    assert_eq!(rate["source"]["alert"], "fx-a-2");
    assert_eq!(rate["source"]["severity"], "bad");
    assert_eq!(rate["source"]["env"], "prod");
    assert_eq!(rate["reason"], "firing");
    assert_eq!(rate["holder"]["id"], MARA);
    assert_eq!(rate["mine"], true);
    assert_eq!(rate["projects"], json!(["b2b"]));
    assert_eq!(rate["at"], "2026-03-02T08:15:00.000Z");
    assert_eq!(rate["doneTitle"], "Ausblenden, bis der Alarm wieder feuert");
    assert_eq!(rate["actions"], json!(["done", "ignore"]));
}

/// The default scenario's task, as Mara sees it.
fn assert_task_item(task: &Value) {
    assert_eq!(task["reason"], "due");
    assert_eq!(task["source"]["kind"], "secret-rotation-due");
    assert_eq!(task["actions"], json!(["done"]));
    assert_eq!(
        task["link"]["url"],
        "https://dashboard.payments.example/keys"
    );
}

#[test]
fn one_finding_across_projects_is_one_item() {
    let host = ScenarioHost::new("default");
    alerts(
        &host,
        &[
            alert(
                "x-1",
                "ImageVulnerable",
                "shop",
                "warn",
                "2026-03-02T08:00:00Z",
            ),
            alert(
                "x-2",
                "ImageVulnerable",
                "lager",
                "bad",
                "2026-03-02T08:30:00Z",
            ),
            alert(
                "x-3",
                "ImageVulnerable",
                "b2b",
                "warn",
                "2026-03-02T07:00:00Z",
            ),
        ],
    );
    let page = offen(&host);
    let id = item_id(Kind::Alert, &["ImageVulnerable", "Fehlerquote erhöht"]);
    assert_eq!(ids(&page), [id.clone(), task()]);
    let one = item(&page, &id);
    assert_eq!(one["projects"], json!(["b2b", "lager", "shop"]));
    assert_eq!(one["source"]["alert"], "x-2", "the worst leads");
    assert_eq!(
        one["at"], "2026-03-02T07:00:00.000Z",
        "open since the first"
    );
}

#[test]
fn a_state_change_updates_the_item_in_place() {
    let host = ScenarioHost::new("default");
    let rate = |severity| {
        alert(
            "fx-a-2",
            "HttpErrorRateHigh",
            "b2b",
            severity,
            "2026-03-02T08:15:00Z",
        )
    };
    alerts(&host, &[rate("warn")]);
    let before = offen(&host);
    alerts(&host, &[rate("bad")]);
    let after = offen(&host);
    assert_eq!(ids(&before), ids(&after));
    assert_eq!(item(&before, &error_rate())["source"]["severity"], "warn");
    assert_eq!(item(&after, &error_rate())["source"]["severity"], "bad");
    assert_eq!(
        item(&before, &error_rate())["at"],
        item(&after, &error_rate())["at"]
    );
}

#[test]
fn held_info_and_resolved_alerts_are_no_items() {
    let host = ScenarioHost::new("default");
    let mut held = alert("h", "Held", "shop", "bad", "2026-03-02T08:00:00Z");
    held["silenced"] = json!(true);
    let mut info = alert("i", "Info", "shop", "info", "2026-03-02T08:00:00Z");
    info["rule"] = json!("Info");
    let mut pending = alert("p", "Pending", "shop", "bad", "2026-03-02T08:00:00Z");
    pending["state"] = json!("pending");
    alerts(&host, &[held, info, pending]);
    assert_eq!(ids(&offen(&host)), [task()]);
}

#[test]
fn pages_follow_the_cursor_to_the_end() {
    let host = ScenarioHost::new("default");
    let mut seen = Vec::new();
    let mut path = "/api/v1/offen?limit=1".to_owned();
    loop {
        let page = page(&host, &path);
        assert!(page.items.len() <= 1);
        seen.extend(page.items.iter().map(|item| item.id.0.clone()));
        let Some(next) = page.next_cursor else { break };
        path = format!("/api/v1/offen?limit=1&after={}", next.0);
    }
    assert_eq!(seen, [error_rate(), latency(), task()]);
    for bad in ["?after=nope", "?limit=0", "?limit=101", "?other=1"] {
        let answer = owner_get(&host, &format!("/api/v1/offen{bad}"));
        assert_error(&answer, 400, "invalid");
    }
}

// ---------------------------------------------------------------------------
// Done, wieder offen, Rückgängig

#[test]
fn done_hides_the_item_until_the_recheck_then_it_is_wieder_offen() {
    let host = ScenarioHost::new("default");
    let rev = offen_rev(&host);
    let done = accepted(&post(&host, &latency(), "k-1", "done"));
    assert_eq!(done.item.0, latency());
    assert!(offen_rev(&host) > rev, "the pulse learns of it");
    assert_eq!(ids(&offen(&host)), [error_rate(), task()]);

    host.advance(ALERT_RECHECK_MS - 1);
    assert_eq!(ids(&offen(&host)), [error_rate(), task()]);
    host.advance(1);
    let page = offen(&host);
    // Open again since the re-check: before the task, due on 7 March.
    assert_eq!(ids(&page), [error_rate(), latency(), task()]);
    let back = item(&page, &latency());
    assert_eq!(back["reason"], "reopened");
    assert_eq!(back["actions"], json!(["done", "ignore"]));
}

#[test]
fn an_alert_that_fires_again_is_wieder_offen_at_once() {
    let host = ScenarioHost::new("default");
    let rate = |since| alert("fx-a-2", "HttpErrorRateHigh", "b2b", "bad", since);
    alerts(&host, &[rate("2026-03-02T08:15:00Z")]);
    accepted(&post(&host, &error_rate(), "k-1", "ignore"));
    assert_eq!(ids(&offen(&host)), [task()]);
    host.advance(ALERT_RECHECK_MS * 10);
    assert_eq!(ids(&offen(&host)), [task()], "ignored has no re-check");
    alerts(&host, &[rate("2026-03-02T19:00:00Z")]);
    let page = offen(&host);
    assert_eq!(item(&page, &error_rate())["reason"], "reopened");
    assert_eq!(item(&page, &error_rate())["at"], "2026-03-02T19:00:00.000Z");
}

#[test]
fn a_task_done_returns_while_insight_still_reports_it() {
    let host = ScenarioHost::new("default");
    accepted(&post(&host, &task(), "k-1", "done"));
    assert!(!ids(&offen(&host)).contains(&task()));
    host.advance(TASK_RECHECK_MS);
    assert_eq!(item(&offen(&host), &task())["reason"], "reopened");
}

#[test]
fn rueckgaengig_restores_the_item_and_is_idempotent() {
    let host = ScenarioHost::new("default");
    let before = offen(&host);
    let done = accepted(&post(&host, &error_rate(), "k-1", "done"));
    let rev = offen_rev(&host);
    let undone = accepted(&delete(&host, &error_rate(), &done.action_id.0));
    assert_eq!(undone, done);
    assert!(offen_rev(&host) > rev);
    assert_eq!(offen(&host), before);
    assert_eq!(
        accepted(&delete(&host, &error_rate(), &done.action_id.0)),
        done
    );
    assert_error(&delete(&host, &error_rate(), "a99"), 404, "not-found");
    assert_error(
        &delete(&host, &latency(), &done.action_id.0),
        404,
        "not-found",
    );
    assert_error(&delete(&host, "nope", "a0"), 400, "invalid");
}

// ---------------------------------------------------------------------------
// Replays

#[test]
fn a_replayed_action_is_one_action() {
    let host = ScenarioHost::new("default");
    let first = accepted(&post(&host, &latency(), "k-1", "done"));
    for _ in 0..3 {
        assert_eq!(accepted(&post(&host, &latency(), "k-1", "done")), first);
    }
    let ledger = block_on(OffenStore::new(&*host).ledger(ORG, MARA)).unwrap();
    assert_eq!(ledger.actions().len(), 1);
    // Another action under the same key changes nothing.
    assert_error(&post(&host, &latency(), "k-1", "ignore"), 409, "conflict");
    assert_error(&post(&host, &error_rate(), "k-1", "done"), 409, "conflict");
    // A replay needs no source: it answers while insight is down.
    host.fail(&INSIGHT_ALERTS, KitError::Timeout);
    assert_eq!(accepted(&post(&host, &latency(), "k-1", "done")), first);
    let ledger = block_on(OffenStore::new(&*host).ledger(ORG, MARA)).unwrap();
    assert_eq!(ledger.actions().len(), 1);
}

#[test]
fn a_hidden_item_takes_no_new_action() {
    let host = ScenarioHost::new("default");
    accepted(&post(&host, &latency(), "k-1", "done"));
    assert_error(&post(&host, &latency(), "k-2", "ignore"), 404, "not-found");
}

// ---------------------------------------------------------------------------
// Missing data

#[test]
fn missing_insight_data_creates_or_closes_nothing() {
    let host = ScenarioHost::new("default");
    accepted(&post(&host, &latency(), "k-1", "done"));
    let before = offen(&host);
    let ledger = block_on(OffenStore::new(&*host).ledger(ORG, MARA)).unwrap();
    let writes = kv_writes(&host);

    host.fail(&INSIGHT_ALERTS, KitError::Timeout);
    assert_error(&owner_get(&host, "/api/v1/offen"), 504, "timeout");
    assert_error(&post(&host, &error_rate(), "k-2", "done"), 504, "timeout");
    host.restore(&INSIGHT_ALERTS);
    host.fail(&INSIGHT_TASKS, KitError::NoResponders);
    assert_error(&owner_get(&host, "/api/v1/offen"), 503, "unavailable");
    assert_error(&post(&host, &task(), "k-3", "done"), 503, "unavailable");
    host.restore(&INSIGHT_TASKS);

    // Nothing was written, and the items are as they were: the done alert
    // stays hidden, nothing new is there.
    assert_eq!(kv_writes(&host), writes);
    let after = block_on(OffenStore::new(&*host).ledger(ORG, MARA)).unwrap();
    assert_eq!(after, ledger);
    host.advance(ALERT_RECHECK_MS - 1);
    assert_eq!(offen(&host), before);
}

#[test]
fn the_degraded_insight_scenario_answers_no_items_at_all() {
    let host = ScenarioHost::new("degraded-insight");
    assert_eq!(owner_get(&host, "/api/v1/offen").status, 504);
    assert_eq!(kv_writes(&host), 0);
}

#[test]
fn a_time_that_is_not_rfc_3339_breaks_the_protocol() {
    let host = ScenarioHost::new("default");
    alerts(&host, &[alert("x", "R", "shop", "bad", "yesterday")]);
    assert_error(&owner_get(&host, "/api/v1/offen"), 502, "unavailable");
    assert_eq!(kv_writes(&host), 0);
}

#[test]
fn a_source_that_answers_empty_closes_its_items() {
    let host = ScenarioHost::new("default");
    alerts(&host, &[]);
    assert_eq!(ids(&offen(&host)), [task()]);
}

// ---------------------------------------------------------------------------
// Mentions

/// Mara's own mention of `m-1` in `c-shop`, from the ops agent.
fn assert_own_mention(row: &Value) {
    assert_eq!(row["reason"], "mentioned");
    assert_eq!(row["from"]["id"], "a-ops");
    assert_eq!(
        row["anchor"],
        json!({ "channel": "c-shop", "message": "m-1" })
    );
    assert_eq!(row["actions"], json!(["done", "ignore"]));
    assert_eq!(row["doneTitle"], "Als beantwortet markieren");
}

#[test]
fn mentions_are_mine_or_with_others_until_their_holder_settles_them() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    alerts(&host, &[]);
    assert!(record(&host, mention(MARA, "m-1")));
    assert!(!record(&host, mention(MARA, "m-1")), "once");
    let jonas = format!("u-{JONAS}");
    assert!(record(&host, mention(&jonas, "m-1")));
    let mut own = mention(MARA, "m-2");
    own.from = actor(MARA, "Mara");
    assert!(!record(&host, own), "a mention of oneself is no item");

    let mine = item_id(Kind::Mention, &["c-shop", "m-1", MARA]);
    let theirs = item_id(Kind::Mention, &["c-shop", "m-1", &jonas]);
    let page = offen(&host);
    assert_eq!(ids(&page), [mine.clone(), task(), theirs.clone()]);
    assert_own_mention(item(&page, &mine));
    let other = item(&page, &theirs);
    assert_eq!(other["mine"], false);
    assert_eq!(other["holder"]["id"], jonas.as_str());
    assert_eq!(other["actions"], json!([]));
    assert_error(&post(&host, &theirs, "k-1", "done"), 403, "forbidden");

    // Jonas settles his: it leaves Bei anderen; Rückgängig brings it back.
    let settled = accepted(&post_as(
        &host,
        JONAS,
        &theirs,
        Some("j-1"),
        &json!({ "action": "done" }),
    ));
    assert_eq!(ids(&offen(&host)), [mine.clone(), task()]);
    let path = format!("/api/v1/offen/{theirs}/actions/{}", settled.action_id.0);
    let undo = send_on(
        &host,
        write_as(Method::DELETE, Some(JONAS), &path, None, &Value::Null),
    );
    assert_eq!(undo.status, 200, "{}", undo.text());
    assert_eq!(ids(&offen(&host)), [mine.clone(), task(), theirs.clone()]);

    // Mine, done, stays done: a mention has no re-check.
    accepted(&post(&host, &mine, "k-2", "done"));
    host.advance(TASK_RECHECK_MS * 30);
    assert_eq!(ids(&offen(&host)), [task(), theirs]);
}

#[test]
fn a_retry_settles_a_mention_its_first_request_did_not_reach() {
    let host = ScenarioHost::new("default");
    host.roles(JONAS, &["entwickler"]);
    let jonas = format!("u-{JONAS}");
    record(&host, mention(&jonas, "m-1"));
    let theirs = item_id(Kind::Mention, &["c-shop", "m-1", &jonas]);
    let key = format!("mentions.{ORG}");
    let unsettled = host.kit().kv_value(BUCKET, &key).unwrap();
    let body = json!({ "action": "done" });
    let first = accepted(&post_as(&host, JONAS, &theirs, Some("j-1"), &body));
    // The first request died after the ledger's write: the mention is
    // not settled, and Mara still sees it with Jonas.
    block_on(host.kv(BUCKET).put(&key, unsettled)).unwrap();
    assert!(ids(&offen(&host)).contains(&theirs));
    let rev = offen_rev(&host);
    assert_eq!(
        accepted(&post_as(&host, JONAS, &theirs, Some("j-1"), &body)),
        first
    );
    assert!(
        !ids(&offen(&host)).contains(&theirs),
        "the retry settled it"
    );
    assert!(offen_rev(&host) > rev);
}

#[test]
fn a_long_mention_keeps_the_start_of_its_text() {
    let host = ScenarioHost::new("default");
    let mut long = mention(MARA, "m-1");
    long.title = "ä".repeat(500);
    record(&host, long);
    let page = offen(&host);
    let row = item(&page, &item_id(Kind::Mention, &["c-shop", "m-1", MARA]));
    assert_eq!(row["title"].as_str().unwrap().chars().count(), 140);
}

#[test]
fn the_mentions_keep_the_unsettled_ones_longest() {
    let host = ScenarioHost::new("default");
    let store = OffenStore::new(&*host);
    for i in 0..MENTIONS_MAX {
        assert!(record(&host, mention(MARA, &format!("m-{i}"))));
    }
    let act = Act {
        key: "k-1".into(),
        item: item_id(Kind::Mention, &["c-shop", "m-1", MARA]),
        verb: Verb::Done,
        at_ms: FIXTURE_NOW_MS,
        since_ms: 0,
    };
    block_on(store.act(ORG, MARA, &act)).unwrap();
    let kept = || -> Vec<String> {
        block_on(store.mentions(ORG))
            .unwrap()
            .into_iter()
            .map(|m| m.message.0)
            .collect()
    };
    record(&host, mention(MARA, "m-new"));
    let first = kept();
    assert_eq!(first.len(), MENTIONS_MAX);
    assert!(!first.contains(&"m-1".to_owned()), "the settled one left");
    assert_eq!(first.first().map(String::as_str), Some("m-0"));
    record(&host, mention(MARA, "m-newer"));
    assert_eq!(
        kept().first().map(String::as_str),
        Some("m-2"),
        "then the oldest"
    );
}

// ---------------------------------------------------------------------------
// Requests and roles

#[test]
fn a_session_without_roles_sees_and_does_nothing() {
    let host = ScenarioHost::new("default");
    let handle = "fx-default-norole-0001";
    host.roles(handle, &[]);
    let answer = send_on(&host, get_as(Some(handle), "/api/v1/offen", &[]));
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.json()["items"], json!([]));
    let answer = post_as(
        &host,
        handle,
        &latency(),
        Some("k-1"),
        &json!({ "action": "done" }),
    );
    assert_error(&answer, 403, "forbidden");
}

#[test]
fn lesen_may_act_on_its_own_view() {
    let host = ScenarioHost::new("default");
    let handle = "fx-default-lesen-0001";
    host.roles(handle, &["lesen"]);
    let answer = post_as(
        &host,
        handle,
        &latency(),
        Some("k-1"),
        &json!({ "action": "done" }),
    );
    assert_eq!(answer.status, 200, "{}", answer.text());
    // Only the reader's view changed.
    assert!(ids(&offen(&host)).contains(&latency()));
}

#[test]
fn malformed_actions_are_refused_before_any_write() {
    let host = ScenarioHost::new("default");
    let done = json!({ "action": "done" });
    let long = "k".repeat(129);
    let cases: Vec<(String, Option<&str>, Value, u16)> = vec![
        (latency(), None, done.clone(), 400),
        (latency(), Some("a b"), done.clone(), 400),
        (latency(), Some(&long), done.clone(), 400),
        ("alert-nothex".into(), Some("k-1"), done.clone(), 400),
        (
            latency(),
            Some("k-1"),
            json!({ "action": "done", "extra": 1 }),
            400,
        ),
        (latency(), Some("k-1"), json!({ "action": "choose" }), 400),
        (
            latency(),
            Some("k-1"),
            json!({ "action": "choose", "choice": "ja" }),
            400,
        ),
        (
            latency(),
            Some("k-1"),
            json!({ "action": "done", "choice": "ja" }),
            400,
        ),
        (task(), Some("k-1"), json!({ "action": "ignore" }), 400),
        (
            item_id(Kind::Alert, &["Nothing", "here"]),
            Some("k-1"),
            done.clone(),
            404,
        ),
    ];
    for (id, key, body, status) in cases {
        let answer = post_as(&host, OWNER, &id, key, &body);
        assert_eq!(
            answer.status,
            status,
            "{id} {key:?} {body}: {}",
            answer.text()
        );
    }
    let two_keys = write_as(
        Method::POST,
        Some(OWNER),
        &format!("/api/v1/offen/{}/actions", latency()),
        Some("k-1"),
        &done,
    );
    let mut two_keys = two_keys;
    two_keys
        .headers_mut()
        .append("idempotency-key", "k-2".parse().unwrap());
    assert_error(&send_on(&host, two_keys), 400, "invalid");
    assert_eq!(kv_writes(&host), 0);
}

#[test]
fn without_a_session_nothing_is_read_or_written() {
    let host = ScenarioHost::new("default");
    let answer = send_on(&host, get_as(None, "/api/v1/offen", &[]));
    assert_error(&answer, 401, "unauthenticated");
    let path = format!("/api/v1/offen/{}/actions", latency());
    let answer = send_on(
        &host,
        write_as(
            Method::POST,
            None,
            &path,
            Some("k-1"),
            &json!({ "action": "done" }),
        ),
    );
    assert_error(&answer, 401, "unauthenticated");
    assert_eq!(kv_writes(&host), 0);
    assert!(
        host.kit().kv_calls().is_empty(),
        "no store read before the session"
    );
}

#[test]
fn the_store_s_failure_is_unavailable() {
    let host = ScenarioHost::new("default");
    host.kit()
        .fail_next_kv(KitError::Unavailable("down".into()));
    assert_error(&owner_get(&host, "/api/v1/offen"), 503, "unavailable");
}

#[test]
fn the_route_table_names_each_route_once() {
    let paths: Vec<(&str, &str)> = OFFEN_ROUTES.iter().map(|r| (r.method, r.path)).collect();
    assert_eq!(
        paths,
        [
            ("GET", OFFEN.path),
            ("POST", OFFEN_ACTION.path),
            ("DELETE", OFFEN_UNDO.path)
        ]
    );
    let host = ScenarioHost::new("default");
    assert_eq!(owner_get(&host, OFFEN.path).status, 200);
}
