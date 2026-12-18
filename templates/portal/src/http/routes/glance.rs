//! `GET /api/v1/glance`: Auf einen Blick, composed from four capability
//! reads joined with `identity.session.get`.
//!
//! | Part | From |
//! |---|---|
//! | projects worst first, counted by health | `delivery.projects` |
//! | open alerts and the worst of them | `insight.alerts` |
//! | owner tasks due and overdue | `insight.tasks`; zero for a session whose roles may not read them |
//! | deploys today and how many failed | `delivery.deployments` since midnight UTC, following `nextCursor` while a page is all of today, at most [`DEPLOY_PAGES`] pages |
//!
//! One round of five joined calls, then one call per further page of
//! today's deploys. `insight.tasks` is in the round for every role, since
//! the roles are known only when the round is back. The `ETag` is made of
//! the user, today's date and the revision of every read, so it changes
//! when any source or the day does, and never confirms another user's
//! body. No `ifRev`
//! goes to the capabilities: an answer from part of them is no answer, and
//! asking the others again would add a round trip. A matching
//! `If-None-Match` still gets `304` without a body.
//!
//! Overdue is the capability's word (`secret-rotation-overdue`), not the
//! component's clock, so the answer is a function of the revisions and
//! the date alone.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::Request;
use axum::http::request::Parts;
use axum::response::Response;
use portal_api::{self as api, MAX_LIMIT};

use super::super::error::ApiError;
use super::super::etag::{self, ETag};
use super::projects::{health, severity};
use super::{GLANCE, allows, answer, checked, failed, join, platform, respond};
use crate::Ambient;
use crate::kit::Host;
use crate::log::rfc3339_ms;
use crate::platform::delivery::{
    Deployment, DeploymentOutcome, Deployments, DeploymentsRequest, Projects,
};
use crate::platform::insight::{Alert, AlertState, Alerts, AlertsRequest, TaskKind, Tasks};
use crate::platform::wire::{
    DELIVERY_DEPLOYMENTS, DELIVERY_PROJECTS, ErrorCode, INSIGHT_ALERTS, INSIGHT_TASKS, OpSpec,
    Read, ReadRequest,
};
use crate::platform::{Delivery, Identity, Insight, Platform, PlatformError};

/// The most pages of today's deploys the glance reads: 500 deploys.
pub const DEPLOY_PAGES: usize = 5;

/// `GET /api/v1/glance`.
pub async fn get<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let Some(today) = rfc3339_ms(host.now_unix_ms()).get(..10).map(str::to_owned) else {
        return respond(Err(ApiError::internal().with_cause("clock")));
    };
    let platform = platform(&host, &parts);
    respond(glance(&platform, &parts, &today).await)
}

async fn glance<H: Host + Ambient>(
    platform: &Platform<H>,
    parts: &Parts,
    today: &str,
) -> Result<Response, ApiError> {
    let since = format!("{today}T00:00:00Z");
    let first_page = deploys_request(&since, None);
    let ((session, projects), (alerts, (tasks, deploys))) = join(
        join(
            platform.session_get(),
            platform.projects(&ReadRequest::default()),
        ),
        join(
            platform.alerts(&AlertsRequest::default()),
            join(
                platform.tasks(&ReadRequest::default()),
                platform.deployments(&first_page),
            ),
        ),
    )
    .await;
    let session = checked(session, GLANCE.needs)?;
    let (projects_rev, projects) = fresh(projects, &DELIVERY_PROJECTS)?;
    let (alerts_rev, alerts) = fresh(alerts, &INSIGHT_ALERTS)?;
    let tasks = if allows(&session, &INSIGHT_TASKS) {
        match tasks {
            // The capability is the authority on who reads tasks.
            Err(PlatformError::Refused {
                code: ErrorCode::Forbidden,
                ..
            }) => None,
            other => Some(fresh(other, &INSIGHT_TASKS)?),
        }
    } else {
        None
    };
    let (deploy_revs, deploys) = today_deploys(platform, today, &since, deploys).await?;

    let mut tag: Vec<Option<&str>> = vec![
        Some(today),
        Some(&projects_rev),
        Some(&alerts_rev),
        tasks.as_ref().map(|(rev, _)| rev.as_str()),
    ];
    tag.extend(deploy_revs.iter().map(|rev| Some(rev.as_str())));
    let etag = ETag::of(&session.user.id, &tag);
    if etag.matches(&parts.headers) {
        return Ok(etag::not_modified(&etag));
    }
    let value = compose(
        projects,
        &alerts,
        tasks.as_ref().map(|(_, tasks)| tasks),
        &deploys,
    );
    Ok(answer(&value, Some(&etag)))
}

fn deploys_request(since: &str, after: Option<String>) -> DeploymentsRequest {
    DeploymentsRequest {
        since: Some(since.to_owned()),
        after,
        limit: Some(MAX_LIMIT),
        ..DeploymentsRequest::default()
    }
}

/// A read's revision and value. No `ifRev` was sent, so `notModified`
/// breaks the protocol.
fn fresh<V>(read: Result<Read<V>, PlatformError>, op: &OpSpec) -> Result<(String, V), ApiError> {
    match read {
        Ok(Read::Fresh { rev, value }) => Ok((rev, value)),
        Ok(Read::NotModified { .. }) => Err(failed(
            op,
            &PlatformError::Malformed("notModified without ifRev".into()),
        )),
        Err(error) => Err(failed(op, &error)),
    }
}

/// Today's deploys from the first page on, with the revision of each page
/// read.
async fn today_deploys<H: Host + Ambient>(
    platform: &Platform<H>,
    today: &str,
    since: &str,
    first: Result<Read<Deployments>, PlatformError>,
) -> Result<(Vec<String>, Vec<Deployment>), ApiError> {
    let (rev, mut page) = fresh(first, &DELIVERY_DEPLOYMENTS)?;
    let mut revs = vec![rev];
    let mut deploys = Vec::new();
    loop {
        let all_today = page.items.iter().all(|d| on(today, &d.at));
        deploys.extend(page.items.into_iter().filter(|d| on(today, &d.at)));
        let next = match page.next_cursor {
            Some(next) if all_today && revs.len() < DEPLOY_PAGES => next,
            _ => break,
        };
        let read = platform
            .deployments(&deploys_request(since, Some(next)))
            .await;
        let (rev, next_page) = fresh(read, &DELIVERY_DEPLOYMENTS)?;
        revs.push(rev);
        page = next_page;
    }
    Ok((revs, deploys))
}

/// Whether the RFC 3339 time `at` falls on the UTC date `day`.
fn on(day: &str, at: &str) -> bool {
    at.get(..10) == Some(day)
}

/// Worse first: bad, warn, unknown, off, ok.
const fn rank(health: api::Health) -> u8 {
    match health {
        api::Health::Bad => 0,
        api::Health::Warn => 1,
        api::Health::Unknown => 2,
        api::Health::Off => 3,
        api::Health::Ok => 4,
    }
}

/// The glance from what the capabilities said; pure, so the rules are
/// tested without a bus.
pub fn compose(
    projects: Projects,
    alerts: &Alerts,
    tasks: Option<&Tasks>,
    deploys: &[Deployment],
) -> api::Glance {
    let (list, counts) = project_health(projects);

    let open: Vec<_> = alerts
        .items
        .iter()
        .filter(|alert| matches!(alert.state, AlertState::Pending | AlertState::Firing))
        .collect();
    let worst = worst_alert(&open);

    let items = tasks.map_or(&[][..], |tasks| tasks.items.as_slice());
    let overdue = count(
        items
            .iter()
            .filter(|t| t.kind == TaskKind::SecretRotationOverdue),
    );

    api::Glance {
        projects: list,
        health: counts,
        alerts: api::GlanceAlerts {
            open: count(open.iter()),
            worst,
        },
        deploys: api::GlanceDeploys {
            today: count(deploys.iter()),
            failed: count(
                deploys
                    .iter()
                    .filter(|d| d.outcome == DeploymentOutcome::Failed),
            ),
        },
        tasks: api::GlanceTasks {
            due: count(items.iter()).saturating_sub(overdue),
            overdue,
        },
    }
}

/// Each project's health, worst first, and how many there are of each.
fn project_health(projects: Projects) -> (Vec<api::ProjectHealth>, api::HealthCounts) {
    let mut counts = api::HealthCounts {
        ok: 0,
        warn: 0,
        bad: 0,
        off: 0,
        unknown: 0,
    };
    let mut list: Vec<api::ProjectHealth> = projects
        .items
        .into_iter()
        .map(|project| {
            let overall = health(project.health);
            let env = (overall != api::Health::Ok)
                .then(|| {
                    project
                        .environments
                        .iter()
                        .find(|env| env.health == project.health)
                        .map(|env| env.name.clone())
                })
                .flatten();
            api::ProjectHealth {
                id: project.id.into(),
                name: project.name,
                health: overall,
                env,
            }
        })
        .collect();
    for project in &list {
        let count = match project.health {
            api::Health::Ok => &mut counts.ok,
            api::Health::Warn => &mut counts.warn,
            api::Health::Bad => &mut counts.bad,
            api::Health::Off => &mut counts.off,
            api::Health::Unknown => &mut counts.unknown,
        };
        *count = count.saturating_add(1);
    }
    list.sort_by_key(|project| rank(project.health));
    (list, counts)
}

/// The most severe of the `open` alerts, the longest firing on a tie.
fn worst_alert(open: &[&Alert]) -> Option<api::WorstAlert> {
    open.iter()
        .copied()
        .reduce(|worst, alert| {
            let (a, w) = (severity(alert.severity), severity(worst.severity));
            if a > w || (a == w && alert.since < worst.since) {
                alert
            } else {
                worst
            }
        })
        .map(|alert| api::WorstAlert {
            id: alert.id.as_str().into(),
            title: alert.title.clone(),
            severity: severity(alert.severity),
            project: alert.project.as_deref().map(Into::into),
            env: alert.env.clone(),
            since: alert.since.as_str().into(),
        })
}

fn count<T>(items: impl Iterator<Item = T>) -> u32 {
    u32::try_from(items.count()).unwrap_or(u32::MAX)
}
