//! The read routes on the fake capabilities of the protocol package's
//! scenarios: fixtures in, fixtures out; `ETag` and `304`; the failure
//! mapping of the console plan's section 4.8; the bus calls per route; and
//! the route table's snapshot.
//!
//! The snapshot `routes.snapshot.json` is written from the route table:
//! the read routes, the chat's ([`CHAT_ROUTES`], tested in
//! `tests/chat_routes.rs`) and the pulse (`tests/pulse.rs`).
//! After changing the table:
//!
//! ```sh
//! ROUTES_GEN=write cargo test --test routes_read
//! ```

mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;

use common::assert_error;
use common::scenario::{
    FIXTURE_NOW_MS, OWNER, ScenarioHost, get_as, json_eq, owner_get, read_json, send_on,
};
use portal::http::etag::CACHE_REVALIDATE_PRIVATE;
use portal::http::routes::chat::CHAT_ROUTES;
use portal::http::routes::pulse::PULSE;
use portal::http::routes::{
    DEPLOYMENTS, GLANCE, MONITORING, PROJECT, PROJECTS, READ_ROUTES, RouteSpec, SESSION,
};
use portal::kit::KitError;
use portal::platform::wire::{
    DELIVERY_DEPLOYMENTS, DELIVERY_PROJECTS, IDENTITY_SESSION_GET, INSIGHT_ALERTS,
    INSIGHT_MONITORING, INSIGHT_TASKS,
};
use portal::settings::BUILD;
use serde_json::{Value, json};

/// Each route with a request of the default scenario and the golden
/// answer in `fixtures/api/v1/default/`.
const GOLDEN: [(&RouteSpec, &str, &str); 6] = [
    (&SESSION, "/api/v1/session", "session.json"),
    (&GLANCE, "/api/v1/glance", "glance.json"),
    (&PROJECTS, "/api/v1/projects", "projects.json"),
    (&PROJECT, "/api/v1/projects/shop", "project.json"),
    (
        &MONITORING,
        "/api/v1/projects/shop/monitoring?env=prod&range=1h",
        "monitoring.json",
    ),
    (
        &DEPLOYMENTS,
        "/api/v1/projects/shop/deployments",
        "deployments.json",
    ),
];

/// The bus calls of each route in the default scenario, pinned: the
/// session check joined with the reads, and for the glance one more page
/// of today's deploys.
const CALLS: [(&RouteSpec, &[&str]); 6] = [
    (&SESSION, &["identity.session.get"]),
    (
        &GLANCE,
        &[
            "identity.session.get",
            "delivery.projects",
            "insight.alerts",
            "insight.tasks",
            "delivery.deployments",
            "delivery.deployments",
        ],
    ),
    (&PROJECTS, &["identity.session.get", "delivery.projects"]),
    (&PROJECT, &["identity.session.get", "delivery.project"]),
    (&MONITORING, &["identity.session.get", "insight.monitoring"]),
    (
        &DEPLOYMENTS,
        &["identity.session.get", "delivery.deployments"],
    ),
];

fn golden(file: &str) -> Value {
    read_json(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures/api/v1/default")
            .join(file),
    )
}

fn path_of(route: &RouteSpec) -> &'static str {
    GOLDEN.iter().find(|(r, _, _)| *r == route).unwrap().1
}

fn assert_json_eq(actual: &Value, expected: &Value, what: &str) {
    assert!(
        json_eq(actual, expected),
        "{what}\n  got:  {actual}\n  want: {expected}"
    );
}

// ---------------------------------------------------------------------------
// Fixtures in, fixtures out

#[test]
fn every_route_answers_its_golden_fixture_in_scenario_default() {
    for (route, path, file) in GOLDEN {
        let host = ScenarioHost::new("default");
        let res = owner_get(&host, path);
        assert_eq!(res.status, 200, "{path}: {}", res.text());
        assert_eq!(res.header("content-type"), Some("application/json"));
        let mut expected = golden(file);
        if route == &SESSION {
            // The build is the server's, not the fixture's.
            expected["build"] = json!(BUILD);
        }
        assert_json_eq(&res.json(), &expected, path);
        if route.etag {
            assert!(res.header("etag").is_some(), "{path}");
            assert_eq!(
                res.header("cache-control"),
                Some(CACHE_REVALIDATE_PRIVATE),
                "{path}"
            );
        } else {
            assert_eq!(res.header("etag"), None, "{path}");
            assert_eq!(res.header("cache-control"), Some("no-store"), "{path}");
        }
    }
}

/// An app that sleeps, one that wakes, one switched off and a static
/// website reach the browser as the capability said them.
#[test]
fn the_states_of_scenario_asleep_pass_through_whole() {
    let host = ScenarioHost::new("asleep");
    let said =
        common::scenario::resolve("asleep", &DELIVERY_PROJECTS)["exchanges"][0]["reply"]["value"]["items"].clone();
    let res = owner_get(&host, "/api/v1/projects");
    assert_eq!(res.status, 200, "{}", res.text());
    for (project, said) in res.json()["items"]
        .as_array()
        .unwrap()
        .iter()
        .zip(said.as_array().unwrap())
    {
        assert_json_eq(&project["environments"], &said["environments"], "project");
    }
    // The glance counts the sleeping app and the website as healthy.
    let glance = owner_get(&host, "/api/v1/glance");
    assert_json_eq(
        &glance.json()["health"],
        &json!({"ok": 2, "warn": 0, "bad": 0, "off": 1, "unknown": 1}),
        "glance",
    );
}

#[test]
fn every_route_is_in_the_golden_table_and_the_router() {
    assert_eq!(READ_ROUTES.len(), GOLDEN.len());
    for route in &READ_ROUTES {
        assert!(GOLDEN.iter().any(|(r, _, _)| *r == route), "{}", route.path);
        assert!(CALLS.iter().any(|(r, _)| *r == route), "{}", route.path);
        // The router serves the table's paths: a wrong method is 405,
        // not the fallback's 404.
        let host = ScenarioHost::new("default");
        let mut request = get_as(Some(OWNER), path_of(route), &[]);
        *request.method_mut() = axum::http::Method::DELETE;
        request
            .headers_mut()
            .insert("x-lf-csrf", "1".parse().unwrap());
        request
            .headers_mut()
            .insert("content-type", "application/json".parse().unwrap());
        assert_error(&send_on(&host, request), 405, "invalid");
        assert!(host.calls().is_empty(), "{}", route.path);
    }
}

// ---------------------------------------------------------------------------
// Bus calls per route

#[test]
fn the_bus_calls_per_route_are_pinned_and_joined() {
    for (route, expected) in CALLS {
        let host = ScenarioHost::new("default");
        let res = owner_get(&host, path_of(route));
        assert_eq!(res.status, 200, "{}", route.path);
        assert_eq!(host.ops(), *expected, "{}", route.path);
        // The table names every op the route calls.
        for op in host.ops() {
            assert!(route.calls.iter().any(|spec| spec.id() == op), "{op}");
        }
        // The first round goes out at once: the session check with every
        // read (the glance's later page alone after it).
        assert_eq!(host.most_in_flight(), route.calls.len(), "{}", route.path);
        // Every call carries the request id and the session.
        let request_id = res.header("lf-request-id").unwrap();
        for call in host.calls() {
            assert_eq!(call.header("Lf-Request-Id"), Some(request_id));
            assert_eq!(call.header("Lf-Session"), Some(OWNER));
        }
    }
}

#[test]
fn the_glance_follows_todays_deploys_across_pages_only() {
    let host = ScenarioHost::new("default");
    owner_get(&host, "/api/v1/glance");
    let deploys: Vec<Value> = host
        .calls()
        .into_iter()
        .filter(|call| call.op() == "delivery.deployments")
        .map(|call| call.body)
        .collect();
    assert_eq!(
        deploys,
        [
            json!({"since": "2026-03-02T00:00:00Z", "limit": 100}),
            json!({"since": "2026-03-02T00:00:00Z", "after": "fx-deploys-2", "limit": 100}),
        ]
    );
}

#[test]
fn without_a_session_no_route_calls_the_bus() {
    for route in &READ_ROUTES {
        let host = ScenarioHost::new("default");
        let res = send_on(&host, get_as(None, path_of(route), &[]));
        assert_error(&res, 401, "unauthenticated");
        assert!(host.calls().is_empty(), "{}", route.path);
    }
}

#[test]
fn a_person_s_click_is_forwarded_and_a_poll_is_not() {
    let host = ScenarioHost::new("default");
    send_on(
        &host,
        get_as(
            Some(OWNER),
            "/api/v1/projects",
            &[("lf-user-initiated", "1")],
        ),
    );
    for call in host.calls() {
        assert_eq!(call.header("Lf-User-Initiated"), Some("1"));
    }
    host.forget();
    owner_get(&host, "/api/v1/projects");
    for call in host.calls() {
        assert_eq!(call.header("Lf-User-Initiated"), None);
    }
}

// ---------------------------------------------------------------------------
// ETag and 304

#[test]
fn a_current_etag_goes_to_the_capability_as_if_rev_and_answers_304() {
    for route in READ_ROUTES.iter().filter(|r| r.etag) {
        let path = path_of(route);
        let host = ScenarioHost::new("default");
        let first = owner_get(&host, path);
        let etag = first.header("etag").unwrap().to_owned();
        assert!(etag.starts_with(&format!("\"{BUILD}.u-mara.")), "{etag}");

        host.forget();
        let again = send_on(
            &host,
            get_as(Some(OWNER), path, &[("if-none-match", &etag)]),
        );
        assert_eq!(again.status, 304, "{path}: {}", again.text());
        assert!(again.body.is_empty(), "{path}");
        assert_eq!(again.header("etag"), Some(etag.as_str()), "{path}");
        assert_eq!(
            again.header("cache-control"),
            Some(CACHE_REVALIDATE_PRIVATE)
        );
        // The session is checked on a 304 too.
        assert_eq!(host.ops()[0], "identity.session.get", "{path}");

        let reads: Vec<_> = host
            .calls()
            .into_iter()
            .filter(|call| call.op() != "identity.session.get")
            .collect();
        if route == &GLANCE {
            // Composed: no ifRev, the tag compared after the calls.
            assert!(
                reads.iter().all(|c| c.body.get("ifRev").is_none()),
                "{path}"
            );
        } else {
            assert_eq!(reads.len(), 1, "{path}");
            let rev = reads[0].body["ifRev"].as_str().unwrap();
            assert_eq!(etag, format!("\"{BUILD}.u-mara.{rev}\""), "{path}");
        }
    }
}

#[test]
fn another_build_s_or_an_old_tag_gets_the_whole_answer() {
    let host = ScenarioHost::new("default");
    for tag in ["\"old-build.u-mara.fx-default-projects-1\"", "\"x\"", "*"] {
        host.forget();
        let res = send_on(
            &host,
            get_as(Some(OWNER), "/api/v1/projects", &[("if-none-match", tag)]),
        );
        assert_eq!(res.status, 200, "{tag}");
        let read = &host.calls()[1];
        assert_eq!(read.body.get("ifRev"), None, "{tag}");
    }
}

/// A browser keeps its cache when a session merely expires; the next
/// user's request then carries the last user's tag. It gets a whole answer
/// of its own, never a `304` for the other user's body.
#[test]
fn a_304_never_crosses_users() {
    const OTHER: &str = "fx-matrix-other-0001";
    for route in READ_ROUTES.iter().filter(|r| r.etag) {
        let path = path_of(route);
        let host = ScenarioHost::new("default");
        host.roles(OTHER, &["entwickler"]);
        let mine = owner_get(&host, path).header("etag").unwrap().to_owned();

        host.forget();
        let theirs = send_on(
            &host,
            get_as(Some(OTHER), path, &[("if-none-match", &mine)]),
        );
        assert_eq!(theirs.status, 200, "{path}: {}", theirs.text());
        assert!(!theirs.body.is_empty(), "{path}");
        let tag = theirs.header("etag").unwrap();
        assert_ne!(tag, mine, "{path}");
        assert!(tag.contains("u-fx-matrix-other-0001"), "{tag}");
        assert_eq!(theirs.header("vary"), Some("cookie"), "{path}");
        if route != &GLANCE {
            // The capability said notModified for the other user's tag;
            // the route read again without ifRev.
            let reads: Vec<_> = host
                .calls()
                .into_iter()
                .filter(|c| c.op() != "identity.session.get")
                .collect();
            assert_eq!(reads.len(), 2, "{path}");
            assert!(reads[0].body.get("ifRev").is_some(), "{path}");
            assert!(reads[1].body.get("ifRev").is_none(), "{path}");
        }
    }
}

#[test]
fn not_modified_for_another_revision_breaks_the_protocol() {
    let host = ScenarioHost::new("default");
    let etag = owner_get(&host, "/api/v1/projects")
        .header("etag")
        .unwrap()
        .to_owned();
    host.reply(
        &DELIVERY_PROJECTS,
        json!({"rev": "other", "notModified": true}),
    );
    let res = send_on(
        &host,
        get_as(Some(OWNER), "/api/v1/projects", &[("if-none-match", &etag)]),
    );
    assert_error(&res, 502, "unavailable");
    // And without an ifRev sent at all.
    let res = owner_get(&host, "/api/v1/projects");
    assert_error(&res, 502, "unavailable");
}

#[test]
fn a_capability_that_ignores_if_rev_still_gives_304_on_the_same_rev() {
    let host = ScenarioHost::new("default");
    let etag = owner_get(&host, "/api/v1/projects")
        .header("etag")
        .unwrap()
        .to_owned();
    let value =
        common::scenario::resolve("default", &DELIVERY_PROJECTS)["exchanges"][0]["reply"].clone();
    host.reply(&DELIVERY_PROJECTS, value);
    let res = send_on(
        &host,
        get_as(Some(OWNER), "/api/v1/projects", &[("if-none-match", &etag)]),
    );
    assert_eq!(res.status, 304);
}

#[test]
fn the_glance_tag_changes_with_any_source_and_with_the_day() {
    let tag_with = |change: &dyn Fn(&ScenarioHost)| {
        let host = ScenarioHost::new("default");
        change(&host);
        owner_get(&host, "/api/v1/glance")
            .header("etag")
            .unwrap()
            .to_owned()
    };
    let base = tag_with(&|_| {});
    assert!(base.contains("2026-03-02"), "{base}");
    let alerts = tag_with(&|host| {
        host.reply(
            &INSIGHT_ALERTS,
            json!({"rev": "other", "value": {"items": []}}),
        );
    });
    assert_ne!(base, alerts);
    assert_eq!(FIXTURE_NOW_MS % 86_400_000, 32_400_000, "09:00 UTC");
}

// ---------------------------------------------------------------------------
// When something is down: section 4.8

fn status_of(scenario: &str, route: &RouteSpec) -> (u16, Value, Arc<ScenarioHost>) {
    let host = ScenarioHost::new(scenario);
    let res = owner_get(&host, path_of(route));
    let body = res.json();
    (res.status, body, host)
}

#[test]
fn identity_down_fails_every_route_closed() {
    for route in &READ_ROUTES {
        let (status, body, _) = status_of("identity-down", route);
        assert_eq!(status, 503, "{}: {body}", route.path);
        assert_eq!(body["error"]["code"], "unavailable");
        assert!(body.get("items").is_none() && body.get("projects").is_none());
    }
}

#[test]
fn an_expired_session_is_401_everywhere() {
    for route in &READ_ROUTES {
        let (status, body, _) = status_of("expired", route);
        assert_eq!(status, 401, "{}: {body}", route.path);
        assert_eq!(body["error"]["code"], "unauthenticated");
    }
}

#[test]
fn delivery_down_is_503_where_delivery_is_read() {
    for route in &READ_ROUTES {
        let (status, body, _) = status_of("degraded-delivery", route);
        let reads_delivery = route.calls.iter().any(|op| op.cap.as_str() == "delivery");
        let expected = if reads_delivery { 503 } else { 200 };
        assert_eq!(status, expected, "{}: {body}", route.path);
        if reads_delivery {
            assert_eq!(body["error"]["code"], "unavailable");
        }
    }
}

#[test]
fn insight_timing_out_is_504_where_insight_is_read() {
    for route in &READ_ROUTES {
        let (status, body, _) = status_of("degraded-insight", route);
        let reads_insight = route.calls.iter().any(|op| op.cap.as_str() == "insight");
        let expected = if reads_insight { 504 } else { 200 };
        assert_eq!(status, expected, "{}: {body}", route.path);
        if reads_insight {
            assert_eq!(body["error"]["code"], "timeout");
        }
    }
}

#[test]
fn the_log_line_names_the_failed_op_and_its_kind_never_its_text() {
    let host = ScenarioHost::new("default");
    host.fail(
        &INSIGHT_MONITORING,
        KitError::Unavailable("nats://secret-host:4222 refused".into()),
    );
    let res = owner_get(&host, path_of(&MONITORING));
    assert_error(&res, 503, "unavailable");
    assert!(!res.text().contains("secret-host"));
    let lines = host.lines();
    assert_eq!(lines.len(), 1);
    let line: Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(line["cause"], "platform.unavailable");
    assert_eq!(line["op"], "insight.monitoring");
    assert_eq!(line["route"], MONITORING.path);
    assert!(!lines[0].contains("secret-host"), "{}", lines[0]);

    // A capability's refusal: its message stays out of both.
    let host = ScenarioHost::new("default");
    host.reply(
        &DELIVERY_PROJECTS,
        json!({"error": {"code": "internal", "message": "db at 10.0.0.7 down"}}),
    );
    let res = owner_get(&host, "/api/v1/projects");
    assert_error(&res, 500, "internal");
    let line = &host.lines()[0];
    assert!(line.contains("\"cause\":\"platform.refused\""), "{line}");
    assert!(line.contains("\"op\":\"delivery.projects\""), "{line}");
    assert!(!line.contains("10.0.0.7") && !res.text().contains("10.0.0.7"));
}

#[test]
fn a_session_failure_is_logged_as_identity_s() {
    let host = ScenarioHost::new("identity-down");
    owner_get(&host, "/api/v1/projects");
    let line = &host.lines()[0];
    assert!(line.contains("\"op\":\"identity.session.get\""), "{line}");
    assert!(
        line.contains("\"cause\":\"platform.unavailable\""),
        "{line}"
    );
}

#[test]
fn every_bus_failure_maps_per_the_table() {
    let cases = [
        (KitError::Timeout, 504, "timeout", "platform.timeout"),
        (
            KitError::NoResponders,
            503,
            "unavailable",
            "platform.unavailable",
        ),
        (
            KitError::Unavailable("x".into()),
            503,
            "unavailable",
            "platform.unavailable",
        ),
        (
            KitError::Denied("x".into()),
            500,
            "internal",
            "platform.denied",
        ),
    ];
    for (error, status, code, cause) in cases {
        let host = ScenarioHost::new("default");
        host.fail(&DELIVERY_PROJECTS, error);
        let res = owner_get(&host, "/api/v1/projects");
        assert_error(&res, status, code);
        assert!(host.lines()[0].contains(cause), "{}", host.lines()[0]);
    }
    // A reply that breaks the protocol: 502.
    let host = ScenarioHost::new("default");
    host.reply(&DELIVERY_PROJECTS, json!({"value": {"items": []}}));
    let res = owner_get(&host, "/api/v1/projects");
    assert_error(&res, 502, "unavailable");
    assert!(host.lines()[0].contains("platform.malformed"));
}

#[test]
fn rate_limited_sends_retry_after_in_whole_seconds() {
    for (ms, seconds) in [(1, "1"), (1000, "1"), (1001, "2"), (30_000, "30")] {
        let host = ScenarioHost::new("default");
        host.reply(
            &DELIVERY_PROJECTS,
            json!({"error": {"code": "rate-limited", "message": "slow down", "retryAfterMs": ms}}),
        );
        let res = owner_get(&host, "/api/v1/projects");
        assert_error(&res, 429, "rate-limited");
        assert_eq!(res.header("retry-after"), Some(seconds), "{ms}");
    }
    let host = ScenarioHost::new("default");
    host.fail(&DELIVERY_PROJECTS, KitError::Timeout);
    assert_eq!(
        owner_get(&host, "/api/v1/projects").header("retry-after"),
        None
    );
}

#[test]
fn the_session_decides_before_the_data() {
    // The data fails, the session too: the session's answer wins.
    let host = ScenarioHost::new("default");
    host.fail(&IDENTITY_SESSION_GET, KitError::Timeout);
    host.fail(&DELIVERY_PROJECTS, KitError::NoResponders);
    assert_error(&owner_get(&host, "/api/v1/projects"), 504, "timeout");
    // Forbidden tasks do not fail the glance.
    let host = ScenarioHost::new("lesen");
    let res = send_on(
        &host,
        get_as(Some("fx-lesen-reader-0001"), "/api/v1/glance", &[]),
    );
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(res.json()["tasks"], json!({"due": 0, "overdue": 0}));
    // Failing tasks do, for a role that may read them.
    let host = ScenarioHost::new("default");
    host.fail(&INSIGHT_TASKS, KitError::Timeout);
    assert_error(&owner_get(&host, "/api/v1/glance"), 504, "timeout");
}

// ---------------------------------------------------------------------------
// Inputs

#[test]
fn a_bad_path_or_query_is_400_without_a_call() {
    for path in [
        "/api/v1/projects/a%20b",
        "/api/v1/projects/a%20b/monitoring?env=prod&range=1h",
        "/api/v1/projects/shop/monitoring?env=prod",
        "/api/v1/projects/shop/monitoring?env=Prod&range=1h",
        "/api/v1/projects/shop/monitoring?env=prod&range=1h&x=1",
        "/api/v1/projects/shop/deployments?limit=101",
        "/api/v1/projects/shop/deployments?limit=0",
        "/api/v1/projects/shop/deployments?after=",
        "/api/v1/projects/shop/deployments?after=a&after=b",
    ] {
        let host = ScenarioHost::new("default");
        let res = owner_get(&host, path);
        assert_error(&res, 400, "invalid");
        assert!(host.calls().is_empty(), "{path}");
    }
}

#[test]
fn a_page_passes_the_cursor_and_the_limit_through() {
    let host = ScenarioHost::new("default");
    let res = owner_get(
        &host,
        "/api/v1/projects/shop/deployments?env=dev&after=opaque%3D%3D&limit=7",
    );
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(
        host.calls()[1].body,
        json!({"project": "shop", "env": "dev", "after": "opaque==", "limit": 7})
    );
    // The capability's nextCursor reaches the browser unchanged.
    let host = ScenarioHost::new("default");
    host.reply(
        &DELIVERY_DEPLOYMENTS,
        json!({"rev": "r", "value": {"items": [], "nextCursor": "c/2+=="}}),
    );
    let res = owner_get(&host, "/api/v1/projects/shop/deployments");
    assert_eq!(res.json()["nextCursor"], "c/2+==");
    // One the browser could not send back is a broken protocol.
    let host = ScenarioHost::new("default");
    host.reply(
        &DELIVERY_DEPLOYMENTS,
        json!({"rev": "r", "value": {"items": [], "nextCursor": "a b"}}),
    );
    assert_error(
        &owner_get(&host, "/api/v1/projects/shop/deployments"),
        502,
        "unavailable",
    );
}

#[test]
fn an_unknown_project_is_404() {
    let host = ScenarioHost::new("default");
    assert_error(&owner_get(&host, "/api/v1/projects/nope"), 404, "not-found");
}

// ---------------------------------------------------------------------------
// Answers are crates/api types, and the route table's snapshot

#[test]
fn http_builds_no_ad_hoc_json() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/http");
    let mut files = vec![dir.clone()];
    let mut offenders = Vec::new();
    while let Some(path) = files.pop() {
        if path.is_dir() {
            files.extend(fs::read_dir(&path).unwrap().map(|e| e.unwrap().path()));
            continue;
        }
        let text = fs::read_to_string(&path).unwrap();
        let code = text.split("#[cfg(test)]").next().unwrap_or_default();
        for word in ["serde_json::Value", "json!(", "serde_json::json"] {
            if code.contains(word) {
                offenders.push(format!("{}: {word}", path.display()));
            }
        }
    }
    assert!(offenders.is_empty(), "{offenders:?}");
}

fn snapshot() -> String {
    let routes: Vec<Value> = READ_ROUTES
        .iter()
        .chain(&CHAT_ROUTES)
        .chain([&PULSE])
        .map(|route| {
            json!({
                "method": route.method,
                "path": route.path,
                "query": route.query,
                "answer": route.answer,
                "calls": route.calls.iter().map(|op| op.id()).collect::<Vec<_>>(),
                "needs": route.needs.iter().map(|op| op.id()).collect::<Vec<_>>(),
                "etag": route.etag,
            })
        })
        .collect();
    let mut text = serde_json::to_string_pretty(&json!({
        "generated": "from src/http/routes/mod.rs by tests/routes_read.rs; ROUTES_GEN=write cargo test --test routes_read",
        "routes": routes,
    }))
    .unwrap();
    text.push('\n');
    text
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "a test, not the server: ROUTES_GEN is the switch that rewrites the snapshot"
)]
fn the_route_snapshot_is_the_route_table() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("routes.snapshot.json");
    if std::env::var("ROUTES_GEN").as_deref() == Ok("write") {
        fs::write(&path, snapshot()).unwrap();
        return;
    }
    let committed = fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == snapshot(),
        "routes.snapshot.json differs from the route table: ROUTES_GEN=write cargo test --test routes_read"
    );
}
