//! The API's routes, one module per area, and the one route table.
//!
//! [`READ_ROUTES`] says, per route: method, path, query and answer type
//! (types of `crates/api`), the capability ops it calls, the ops whose
//! permission its answer needs, and whether it answers with an `ETag`.
//! [`read`] builds the router from the same constants, and
//! `tests/routes_read.rs` writes the table to `routes.snapshot.json`, so
//! the snapshot, the router and the permission matrix cannot drift apart.
//!
//! Every read route:
//!
//! 0. refuses a malformed path id or query with `400`, before any call;
//! 1. builds the request's [`Platform`] with the caller of
//!    [`caller`] (the cookie's handle, `Lf-User-Initiated`) and
//!    the handler's [`Budget`];
//! 2. joins `identity.session.get` with its data calls: no data leaves
//!    without a checked session, and a session that fails decides the
//!    answer (`401`, or `503`/`504` when `identity` is down or slow);
//! 3. refuses with `403` when the session's `permissions` lack an op the
//!    answer needs, even if the capability answered (the capability
//!    enforces; this is the second line);
//! 4. answers a type of `crates/api`, never ad-hoc JSON.

pub mod auth;
pub mod chat;
pub mod glance;
pub mod offen;
pub mod projects;
pub mod pulse;
pub mod secrets;
pub mod session;

use std::future::{Future, poll_fn};
use std::pin::pin;
use std::sync::Arc;
use std::task::Poll;

use axum::Router;
use axum::body::Body;
use axum::http::header::CONTENT_TYPE;
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use portal_api::ErrorCode;
use serde::Serialize;

use super::error::ApiError;
use super::etag::{self, ETag};
use super::request_id::RequestId;
use super::session::caller;
use crate::Ambient;
use crate::kit::Host;
use crate::platform::wire::{
    DELIVERY_DEPLOYMENTS, DELIVERY_PROJECT, DELIVERY_PROJECTS, IDENTITY_SESSION_GET,
    INSIGHT_ALERTS, INSIGHT_MONITORING, INSIGHT_TASKS, OpSpec,
};
use crate::platform::{Budget, Platform, PlatformError, identity};

/// One route of the API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteSpec {
    /// The HTTP method, upper case.
    pub method: &'static str,
    /// axum's template, such as `/api/v1/projects/{id}`.
    pub path: &'static str,
    /// The query's type in `crates/api`, if the route takes one.
    pub query: Option<&'static str>,
    /// The answer's type in `crates/api`.
    pub answer: &'static str,
    /// Every capability op the route calls, in the order of the code. The
    /// route tests pin the number of calls per route.
    pub calls: &'static [&'static OpSpec],
    /// The ops whose permission the answer needs: a session without one
    /// of them gets `403`. A call not listed here is optional (glance's
    /// owner tasks).
    pub needs: &'static [&'static OpSpec],
    /// Answers with an `ETag` and `304` on a match.
    pub etag: bool,
}

/// [`session::get`].
pub const SESSION: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/session",
    query: None,
    answer: "Session",
    calls: &[&IDENTITY_SESSION_GET],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// [`glance::get`].
pub const GLANCE: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/glance",
    query: None,
    answer: "Glance",
    calls: &[
        &IDENTITY_SESSION_GET,
        &DELIVERY_PROJECTS,
        &INSIGHT_ALERTS,
        &INSIGHT_TASKS,
        &DELIVERY_DEPLOYMENTS,
    ],
    needs: &[
        &IDENTITY_SESSION_GET,
        &DELIVERY_PROJECTS,
        &INSIGHT_ALERTS,
        &DELIVERY_DEPLOYMENTS,
    ],
    etag: true,
};

/// [`projects::list`].
pub const PROJECTS: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/projects",
    query: None,
    answer: "ProjectList",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECTS],
    needs: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECTS],
    etag: true,
};

/// [`projects::one`].
pub const PROJECT: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/projects/{id}",
    query: None,
    answer: "Project",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECT],
    needs: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECT],
    etag: true,
};

/// [`projects::monitoring`].
pub const MONITORING: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/projects/{id}/monitoring",
    query: Some("MonitoringQuery"),
    answer: "Monitoring",
    calls: &[&IDENTITY_SESSION_GET, &INSIGHT_MONITORING],
    needs: &[&IDENTITY_SESSION_GET, &INSIGHT_MONITORING],
    etag: true,
};

/// [`projects::deployments`].
pub const DEPLOYMENTS: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/projects/{id}/deployments",
    query: Some("DeploymentsQuery"),
    answer: "DeploymentPage",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_DEPLOYMENTS],
    needs: &[&IDENTITY_SESSION_GET, &DELIVERY_DEPLOYMENTS],
    etag: true,
};

/// The read routes, in the order of the console plan's API table.
pub const READ_ROUTES: [RouteSpec; 6] =
    [SESSION, GLANCE, PROJECTS, PROJECT, MONITORING, DEPLOYMENTS];

/// The read routes as a router, from [`READ_ROUTES`]' paths.
pub fn read<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new()
        .route(SESSION.path, get(session::get::<H>))
        .route(GLANCE.path, get(glance::get::<H>))
        .route(PROJECTS.path, get(projects::list::<H>))
        .route(PROJECT.path, get(projects::one::<H>))
        .route(MONITORING.path, get(projects::monitoring::<H>))
        .route(DEPLOYMENTS.path, get(projects::deployments::<H>))
}

fn request_id(parts: &Parts) -> &str {
    parts
        .extensions
        .get::<RequestId>()
        .map_or(RequestId::NONE, RequestId::as_str)
}

/// The capability clients of one request.
pub fn platform<H: Host + Ambient>(host: &Arc<H>, parts: &Parts) -> Platform<H> {
    Platform::new(
        Arc::clone(host),
        caller(&parts.headers, request_id(parts)),
        Budget::handler(host.monotonic_ns()),
    )
}

/// A failed call of `spec` as the browser sees it; the log line names the
/// op and the kind of failure.
pub fn failed(spec: &OpSpec, error: &PlatformError) -> ApiError {
    ApiError::from(error).with_op(spec)
}

/// The session, checked: its failure, or `403` when it lacks the
/// permission of an op in `needs`.
pub fn checked(
    session: Result<identity::Session, PlatformError>,
    needs: &[&OpSpec],
) -> Result<identity::Session, ApiError> {
    let session = session.map_err(|error| failed(&IDENTITY_SESSION_GET, &error))?;
    if let Some(missing) = needs.iter().find(|spec| !allows(&session, spec)) {
        return Err(ApiError::new(ErrorCode::Forbidden, "forbidden")
            .with_cause("permission")
            .with_op(missing));
    }
    Ok(session)
}

/// Whether the session's `permissions` name the op.
pub fn allows(session: &identity::Session, spec: &OpSpec) -> bool {
    session.permissions.contains(&spec.id())
}

/// `200` with `value` as JSON, tagged when `etag` is given. A value that
/// does not serialise is the portal's fault: `500`.
pub fn answer<T: Serialize>(value: &T, etag: Option<&ETag>) -> Response {
    let Ok(body) = serde_json::to_vec(value) else {
        return ApiError::internal().with_cause("serialise").into_response();
    };
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = StatusCode::OK;
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Some(etag) = etag {
        etag::tag(&mut response, etag);
    }
    response
}

/// Either answer as a response.
pub fn respond(result: Result<Response, ApiError>) -> Response {
    result.unwrap_or_else(IntoResponse::into_response)
}

/// Runs two futures at once and waits for both: the calls of a route
/// share the handler's budget instead of adding up.
pub async fn join<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
    let mut a = pin!(a);
    let mut b = pin!(b);
    let mut left = None;
    let mut right = None;
    poll_fn(move |cx| {
        if left.is_none()
            && let Poll::Ready(value) = a.as_mut().poll(cx)
        {
            left = Some(value);
        }
        if right.is_none()
            && let Poll::Ready(value) = b.as_mut().poll(cx)
        {
            right = Some(value);
        }
        match (left.take(), right.take()) {
            (Some(l), Some(r)) => Poll::Ready((l, r)),
            (l, r) => {
                left = l;
                right = r;
                Poll::Pending
            }
        }
    })
    .await
}
