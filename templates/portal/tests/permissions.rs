//! The permission matrix of the read routes, generated from the protocol
//! package's `permissions.v1.json`: every route against every role of the
//! table alone, a session without a role, and no session at all.
//!
//! The fake capabilities enforce the table as the platform's kernel does;
//! the expected status of each cell comes from the table and the route's
//! `needs` in the route table, so a new route or a new role is covered
//! without a test written for it.

mod common;

use common::assert_error;
use common::scenario::{
    OWNER, ScenarioHost, allowed, get_as, owner_get, permissions, permissions_for, resolve, send_on,
};
use portal::http::routes::{READ_ROUTES, RouteSpec};
use portal::platform::wire::{IDENTITY_SESSION_GET, INSIGHT_TASKS};
use serde_json::{Value, json};

/// A request path per route.
fn path_of(route: &RouteSpec) -> String {
    route
        .path
        .replace("{id}", "shop")
        .replace("/monitoring", "/monitoring?env=prod&range=1h")
}

/// The table's roles, each alone, and no role.
fn role_sets(table: &Value) -> Vec<Vec<String>> {
    let mut sets: Vec<Vec<String>> = table["roles"]
        .as_object()
        .unwrap()
        .keys()
        .map(|role| vec![role.clone()])
        .collect();
    assert!(sets.len() >= 5, "{sets:?}");
    sets.push(Vec::new());
    sets
}

fn handle_for(roles: &[String]) -> String {
    format!(
        "fx-matrix-{}-0001",
        roles.first().map_or("none", String::as_str)
    )
}

#[test]
fn every_op_a_route_calls_has_a_row() {
    let table = permissions();
    for route in &READ_ROUTES {
        for op in route.calls {
            let id = op.id();
            assert!(
                table["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == id.as_str()),
                "{}: {id} has no row in permissions.v1.json",
                route.path
            );
        }
    }
}

#[test]
fn the_matrix_of_routes_and_roles_follows_the_table() {
    let table = permissions();
    let mut cells = 0;
    for roles in role_sets(&table) {
        let names: Vec<&str> = roles.iter().map(String::as_str).collect();
        let handle = handle_for(&roles);
        for route in &READ_ROUTES {
            let host = ScenarioHost::new("default");
            host.roles(&handle, &names);
            let res = send_on(&host, get_as(Some(&handle), &path_of(route), &[]));
            let may = route
                .needs
                .iter()
                .all(|op| allowed(&table, &op.id(), &names));
            let cell = format!("{} as {names:?}", route.path);
            if may {
                assert_eq!(res.status, 200, "{cell}: {}", res.text());
            } else {
                assert_error(&res, 403, "forbidden");
                // Nothing of the data in a refusal.
                assert!(!res.text().contains("shop"), "{cell}");
            }
            if route.path == "/api/v1/glance" && may {
                let tasks = &res.json()["tasks"];
                if allowed(&table, &INSIGHT_TASKS.id(), &names) {
                    assert_eq!(tasks, &json!({"due": 1, "overdue": 0}), "{cell}");
                } else {
                    assert_eq!(tasks, &json!({"due": 0, "overdue": 0}), "{cell}");
                }
            }
            if route.path == "/api/v1/session" {
                assert_eq!(
                    res.json()["permissions"],
                    json!(permissions_for(&table, &names)),
                    "{cell}"
                );
            }
            cells += 1;
        }
    }
    assert_eq!(cells, READ_ROUTES.len() * role_sets(&table).len());
}

#[test]
fn without_a_session_every_route_is_401() {
    for route in &READ_ROUTES {
        let host = ScenarioHost::new("default");
        let res = send_on(&host, get_as(None, &path_of(route), &[]));
        assert_error(&res, 401, "unauthenticated");
        assert!(host.calls().is_empty(), "{:?}", host.calls());
    }
    // A cookie that cannot be a handle counts as none.
    let host = ScenarioHost::new("default");
    let res = send_on(&host, get_as(Some("x;y"), "/api/v1/projects", &[]));
    assert_error(&res, 401, "unauthenticated");
    assert!(host.calls().is_empty(), "{:?}", host.calls());
}

/// The capability is the first line; the session's permissions are the
/// second: a reply the session may not see is refused all the same.
#[test]
fn a_permission_the_session_lacks_is_403_even_when_the_capability_answers() {
    let table = permissions();
    for route in READ_ROUTES.iter().filter(|r| r.needs.len() > 1) {
        for missing in route
            .needs
            .iter()
            .filter(|op| op.id() != IDENTITY_SESSION_GET.id())
        {
            let host = ScenarioHost::new("default");
            let mut session =
                resolve("default", &IDENTITY_SESSION_GET)["exchanges"][0]["reply"].clone();
            let kept: Vec<String> = permissions_for(&table, &["owner"])
                .into_iter()
                .filter(|p| *p != missing.id())
                .collect();
            session["value"]["permissions"] = json!(kept);
            host.reply(&IDENTITY_SESSION_GET, session);
            let res = owner_get(&host, &path_of(route));
            assert_error(&res, 403, "forbidden");
            let line = &host.lines()[0];
            assert!(line.contains("\"cause\":\"permission\""), "{line}");
            assert!(
                line.contains(&format!("\"op\":\"{}\"", missing.id())),
                "{line}"
            );
        }
    }
    // The owner of `default` reads everything.
    for route in &READ_ROUTES {
        let host = ScenarioHost::new("default");
        assert_eq!(
            send_on(&host, get_as(Some(OWNER), &path_of(route), &[])).status,
            200
        );
    }
}
