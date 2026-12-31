//! `GET /api/v1/projects`, `/projects/{id}`, `/projects/{id}/monitoring`
//! and `/projects/{id}/deployments`: each one read op of `delivery` or
//! `insight`, joined with `identity.session.get`, so two bus calls.
//!
//! The `ETag` is the op's `rev` (see [`super::super::etag`]). A matching
//! `If-None-Match` goes to the capability as `ifRev`; its `notModified`
//! becomes `304` without a body. The answers carry what the capability
//! said, mapped field by field into the types of `crates/api`.

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::Request;
use axum::http::request::Parts;
use axum::response::Response;
use portal_api::{self as api, DeploymentsQuery, ErrorCode, MonitoringQuery, is_id};
use serde::Serialize;

use super::super::error::ApiError;
use super::super::etag::{self, Cached, ETag};
use super::super::page::{self, Page};
use super::super::query;
use super::{
    DEPLOYMENTS, MONITORING, PROJECT, PROJECTS, RouteSpec, answer, checked, failed, join, platform,
    respond,
};
use crate::Ambient;
use crate::kit::Host;
use crate::platform::delivery::{self, DeploymentsRequest, ProjectRequest};
use crate::platform::identity::Session;
use crate::platform::insight::{self, MonitoringRequest};
use crate::platform::wire::{
    self, DELIVERY_DEPLOYMENTS, DELIVERY_PROJECT, DELIVERY_PROJECTS, INSIGHT_MONITORING, OpSpec,
    Read, ReadRequest,
};
use crate::platform::{Delivery, Identity, Insight, PlatformError};

/// `GET /api/v1/projects`.
pub async fn list<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let platform = platform(&host, &parts);
    let cached = etag::cached(&parts.headers);
    let mut read = ReadRequest {
        if_rev: cached.as_ref().map(|c| c.rev.clone()),
    };
    let (session, first) = join(platform.session_get(), platform.projects(&read)).await;
    read.if_rev = None;
    respond(
        conclude(
            &parts,
            (&PROJECTS, &DELIVERY_PROJECTS),
            FirstRound {
                cached,
                session,
                first,
            },
            || platform.projects(&read),
            |projects| {
                Ok(api::ProjectList {
                    items: projects.items.into_iter().map(project).collect(),
                })
            },
        )
        .await,
    )
}

/// `GET /api/v1/projects/{id}`.
pub async fn one<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let Some(id) = project_id(id) else {
        return respond(Err(bad_id()));
    };
    let platform = platform(&host, &parts);
    let cached = etag::cached(&parts.headers);
    let mut read = ProjectRequest {
        if_rev: cached.as_ref().map(|c| c.rev.clone()),
        project: id,
    };
    let (session, first) = join(platform.session_get(), platform.project(&read)).await;
    read.if_rev = None;
    respond(
        conclude(
            &parts,
            (&PROJECT, &DELIVERY_PROJECT),
            FirstRound {
                cached,
                session,
                first,
            },
            || platform.project(&read),
            |value| Ok(project(value)),
        )
        .await,
    )
}

/// `GET /api/v1/projects/{id}/monitoring`.
pub async fn monitoring<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let Some(id) = project_id(id) else {
        return respond(Err(bad_id()));
    };
    let query: MonitoringQuery = match query::parse(parts.uri.query()) {
        Ok(query) => query,
        Err(error) => return respond(Err(error)),
    };
    let platform = platform(&host, &parts);
    let cached = etag::cached(&parts.headers);
    let mut read = MonitoringRequest {
        if_rev: cached.as_ref().map(|c| c.rev.clone()),
        project: id,
        env: query.env,
        range: range(query.range),
    };
    let (session, first) = join(platform.session_get(), platform.monitoring(&read)).await;
    read.if_rev = None;
    respond(
        conclude(
            &parts,
            (&MONITORING, &INSIGHT_MONITORING),
            FirstRound {
                cached,
                session,
                first,
            },
            || platform.monitoring(&read),
            |value| {
                Ok(api::Monitoring {
                    panels: value.panels.into_iter().map(panel).collect(),
                    alerts: value.alerts.into_iter().map(alert).collect(),
                })
            },
        )
        .await,
    )
}

/// `GET /api/v1/projects/{id}/deployments`.
pub async fn deployments<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let Some(id) = project_id(id) else {
        return respond(Err(bad_id()));
    };
    let query: DeploymentsQuery = match query::parse(parts.uri.query()) {
        Ok(query) => query,
        Err(error) => return respond(Err(error)),
    };
    let page = match Page::of(query.after.as_ref(), query.limit) {
        Ok(page) => page,
        Err(error) => return respond(Err(error)),
    };
    let platform = platform(&host, &parts);
    let cached = etag::cached(&parts.headers);
    let mut read = DeploymentsRequest {
        if_rev: cached.as_ref().map(|c| c.rev.clone()),
        project: Some(id),
        env: query.env,
        since: None,
        after: page.after,
        limit: Some(page.limit),
    };
    let (session, first) = join(platform.session_get(), platform.deployments(&read)).await;
    read.if_rev = None;
    respond(
        conclude(
            &parts,
            (&DEPLOYMENTS, &DELIVERY_DEPLOYMENTS),
            FirstRound {
                cached,
                session,
                first,
            },
            || platform.deployments(&read),
            deployment_page,
        )
        .await,
    )
}

/// The answer of a route on one read op: the session decides first, then
/// the op's failure, then `304` or the mapped value with the user's tag.
///
/// `first` was asked with the `ifRev` of `cached`. Its `notModified`
/// becomes `304` only for the user the browser cached the answer for and
/// only for that revision; for another user the op is read again without
/// `ifRev` (`again`), so a `304` never confirms another user's body.
pub(super) async fn conclude<V, T, F>(
    parts: &Parts,
    (route, op): (&RouteSpec, &OpSpec),
    FirstRound {
        cached,
        session,
        first,
    }: FirstRound<V>,
    again: impl FnOnce() -> F,
    map: impl FnOnce(V) -> Result<T, ApiError>,
) -> Result<Response, ApiError>
where
    T: Serialize,
    F: Future<Output = Result<Read<V>, PlatformError>>,
{
    let session = checked(session, route.needs)?;
    let user = session.user.id.as_str();
    let read = match first.map_err(|error| failed(op, &error))? {
        Read::NotModified { rev } => match cached {
            Some(cached) if cached.rev == rev && cached.user == user => {
                return Ok(etag::not_modified(&ETag::of_rev(user, &rev)));
            }
            Some(cached) if cached.rev == rev => {
                again().await.map_err(|error| failed(op, &error))?
            }
            _ => return Err(failed(op, &not_asked())),
        },
        fresh @ Read::Fresh { .. } => fresh,
    };
    match read {
        Read::NotModified { .. } => Err(failed(op, &not_asked())),
        Read::Fresh { rev, value } => {
            let etag = ETag::of_rev(user, &rev);
            if etag.matches(&parts.headers) {
                return Ok(etag::not_modified(&etag));
            }
            Ok(answer(&map(value)?, Some(&etag)))
        }
    }
}

/// What the first round of a read route got: the browser's cached
/// answer, the session and the op read with the cached `ifRev`.
pub(super) struct FirstRound<V> {
    pub(super) cached: Option<Cached>,
    pub(super) session: Result<Session, PlatformError>,
    pub(super) first: Result<Read<V>, PlatformError>,
}

/// `notModified` for a revision the route did not send.
fn not_asked() -> PlatformError {
    PlatformError::Malformed("notModified for a revision not asked for".into())
}

/// The project id of the path, if it can be one.
fn project_id(id: String) -> Option<String> {
    is_id(&id).then_some(id)
}

fn bad_id() -> ApiError {
    ApiError::new(ErrorCode::Invalid, "invalid request")
        .with_fields(BTreeMap::from([(
            "id".to_owned(),
            "not a project id".to_owned(),
        )]))
        .with_cause("path")
}

fn deployment_page(value: delivery::Deployments) -> Result<api::DeploymentPage, ApiError> {
    Ok(api::DeploymentPage {
        items: value.items.into_iter().map(deployment).collect(),
        next_cursor: page::next_cursor(value.next_cursor)
            .map_err(|error| error.with_op(&DELIVERY_DEPLOYMENTS))?,
    })
}

// ---------------------------------------------------------------------------
// From the capabilities' wire types to the API's, field by field

pub(super) fn project(value: delivery::Project) -> api::Project {
    api::Project {
        id: value.id.into(),
        kind: match value.kind {
            delivery::ProjectKind::App => api::ProjectKind::App,
            delivery::ProjectKind::Platform => api::ProjectKind::Platform,
        },
        name: value.name,
        health: health(value.health),
        environments: value.environments.into_iter().map(environment).collect(),
        links: value
            .links
            .unwrap_or_default()
            .into_iter()
            .map(link)
            .collect(),
    }
}

fn environment(value: delivery::Environment) -> api::Environment {
    api::Environment {
        name: value.name,
        kind: match value.kind {
            delivery::EnvironmentKind::Sandbox => api::EnvironmentKind::Sandbox,
            delivery::EnvironmentKind::Dev => api::EnvironmentKind::Dev,
            delivery::EnvironmentKind::Prod => api::EnvironmentKind::Prod,
        },
        health: health(value.health),
        status: api::WorkloadStatus {
            ready: value.status.ready,
            reason: value.status.reason,
        },
        version: value.version.map(version),
        site: value.site.map(site),
        deployed_at: value.deployed_at.map(Into::into),
        behind_dev: value.behind_dev,
        url: value.url,
        expires_at: value.expires_at.map(Into::into),
    }
}

fn site(value: delivery::Site) -> api::Site {
    api::Site {
        commit: value.commit,
        title: value.title,
        r#ref: value.reference,
    }
}

fn version(value: delivery::Version) -> api::Version {
    api::Version {
        digest: value.digest,
        commit: value.commit,
        title: value.title,
        r#ref: value.reference,
    }
}

pub(super) fn link(value: wire::Link) -> api::Link {
    api::Link {
        label: value.label,
        url: value.url,
    }
}

pub(super) const fn health(value: wire::Health) -> api::Health {
    match value {
        wire::Health::Ok => api::Health::Ok,
        wire::Health::Warn => api::Health::Warn,
        wire::Health::Bad => api::Health::Bad,
        wire::Health::Off => api::Health::Off,
        wire::Health::Unknown => api::Health::Unknown,
    }
}

const fn range(value: api::MonitoringRange) -> insight::MonitoringRange {
    match value {
        api::MonitoringRange::OneHour => insight::MonitoringRange::Hour,
        api::MonitoringRange::OneDay => insight::MonitoringRange::Day,
        api::MonitoringRange::SevenDays => insight::MonitoringRange::Week,
    }
}

const fn panel_name(value: insight::PanelName) -> api::PanelName {
    match value {
        insight::PanelName::HttpRate => api::PanelName::HttpRate,
        insight::PanelName::Http5xxRate => api::PanelName::Http5xxRate,
        insight::PanelName::HttpP95 => api::PanelName::HttpP95,
        insight::PanelName::HostMemory => api::PanelName::HostMemory,
    }
}

fn panel(value: insight::Panel) -> api::Panel {
    api::Panel {
        name: panel_name(value.name),
        unit: match value.unit {
            insight::PanelUnit::PerSecond => api::PanelUnit::PerSecond,
            insight::PanelUnit::Ratio => api::PanelUnit::Ratio,
            insight::PanelUnit::Seconds => api::PanelUnit::Seconds,
            insight::PanelUnit::Bytes => api::PanelUnit::Bytes,
        },
        start: value.start.into(),
        step_seconds: value.step_seconds,
        values: value.values,
    }
}

pub(super) const fn severity(value: insight::AlertSeverity) -> api::AlertSeverity {
    match value {
        insight::AlertSeverity::Info => api::AlertSeverity::Info,
        insight::AlertSeverity::Warn => api::AlertSeverity::Warn,
        insight::AlertSeverity::Bad => api::AlertSeverity::Bad,
    }
}

fn alert(value: insight::Alert) -> api::Alert {
    api::Alert {
        id: value.id.into(),
        rule: value.rule,
        severity: severity(value.severity),
        state: match value.state {
            insight::AlertState::Pending => api::AlertState::Pending,
            insight::AlertState::Firing => api::AlertState::Firing,
            insight::AlertState::Resolved => api::AlertState::Resolved,
        },
        title: value.title,
        summary: value.summary,
        project: value.project.map(Into::into),
        env: value.env,
        since: value.since.into(),
        resolved_at: value.resolved_at.map(Into::into),
        silenced: value.silenced,
        panel: value.panel.map(panel_name),
    }
}

fn deployment(value: delivery::Deployment) -> api::Deployment {
    api::Deployment {
        id: value.id.into(),
        project: value.project.into(),
        env: value.env,
        at: value.at.into(),
        outcome: match value.outcome {
            delivery::DeploymentOutcome::Succeeded => api::DeploymentOutcome::Succeeded,
            delivery::DeploymentOutcome::Failed => api::DeploymentOutcome::Failed,
            delivery::DeploymentOutcome::Progressing => api::DeploymentOutcome::Progressing,
            delivery::DeploymentOutcome::RolledBack => api::DeploymentOutcome::RolledBack,
        },
        version: version(value.version),
        by: value.by.map(|by| api::ActorRef {
            id: by.id.into(),
            name: by.name,
        }),
    }
}
