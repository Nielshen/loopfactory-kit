//! `GET /api/v1/pulse?cursor=`: counts and revisions for one user, the
//! one request an idle tab makes (console plan, section 4.4).
//!
//! **Cost.** `identity.session.get`, then one key-value read of the
//! organisation's pulse record ([`crate::chat::pulse`]). When nothing
//! changed for the user, that is all: the answer's `ETag` is made of the
//! user's view of the record (their channels and last positions, their
//! read counter, their Offen counts, the revisions and the sections, the
//! poll interval), so a matching `If-None-Match` is `304` without another
//! read. Otherwise the answer reads the user's read cursors too (a second
//! key-value read) for the unread counts. No route here reads the stream.
//!
//! Besides, at most:
//!
//! - **the refresh**, when [`REFRESH_MS`](crate::chat::pulse::REFRESH_MS)
//!   have passed since the organisation's last: the request that wins the
//!   compare-and-set of the record's timestamp reads `delivery.projects`
//!   (with `ifRev`), `insight.alerts` and `insight.tasks`, joined, and
//!   stores their revisions and the project list; every other request
//!   answers from the record as it stands;
//! - **the user's Offen counts**, when the Offen revision or an insight
//!   revision moved since they were counted, or an item they marked done
//!   reaches its re-check: the projection of [`super::offen`] on
//!   `insight.alerts`, `insight.tasks` (the refresh's answers when this
//!   request refreshed), the user's actions and the mentions, stored in
//!   the record. While `insight` is down the last counts stand.
//!
//! **The answer.** `channels` are the project channels of the record's
//! projects (the platform's own only with `console.platform.view`) and
//! the general ones, for a session with `console.chat.read`; `waiting`
//! marks a channel where an open item of the user's points. `revs.projects`
//! is `delivery.projects`' revision, `revs.glance` one made of it, the
//! insight revisions and the day; each is absent while its source is
//! `unavailable`. A section is `unavailable` when the last refresh got no
//! answer, `stale` when the last answer is older than
//! [`STALE_MS`]. `cursor` is the version of
//! the view, the same that is in the `ETag`.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::Request;
use axum::http::request::Parts;
use axum::response::Response;
use axum::routing::get;
use portal_api::{self as api, PulseQuery, SectionState};
use portal_domain::ball::{self, Kind, Ledger};
use serde::Serialize;

use super::super::error::ApiError;
use super::super::etag::{self, ETag};
use super::super::query;
use super::chat::{GENERAL_CHANNELS, PLATFORM_VIEW, chat_error, digest, project_channel, store};
use super::offen::{CHAT_READ, Sources, mentions_of, permits, source};
use super::{RouteSpec, allows, answer, checked, join, platform, respond};
use crate::Ambient;
use crate::chat::pulse::{
    COUNTS_MAX_AGE_MS, Counts, ProjectFact, PulseRecord, Refresh, STALE_MS, Seen,
};
use crate::chat::{Jittered, OffenStore};
use crate::kit::Host;
use crate::log::rfc3339_ms;
use crate::platform::delivery::{ProjectKind, Projects};
use crate::platform::identity::Session;
use crate::platform::insight::{Alerts, AlertsRequest, Tasks};
use crate::platform::wire::{
    DELIVERY_PROJECTS, ErrorCode as WireCode, IDENTITY_SESSION_GET, INSIGHT_ALERTS, INSIGHT_TASKS,
    Read, ReadRequest,
};
use crate::platform::{Delivery, Identity, Insight, Platform, PlatformError};
use crate::settings::BUILD;

/// [`get`]: the session, then the refresh's three reads at most every
/// 15 s per organisation, and the user's counts' two when they moved.
pub const PULSE: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/pulse",
    query: Some("PulseQuery"),
    answer: "Pulse",
    calls: &[
        &IDENTITY_SESSION_GET,
        &DELIVERY_PROJECTS,
        &INSIGHT_ALERTS,
        &INSIGHT_TASKS,
    ],
    needs: &[&IDENTITY_SESSION_GET],
    etag: true,
};

/// The route as a router.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new().route(PULSE.path, get(get_pulse::<H>))
}

/// `GET /api/v1/pulse`.
pub async fn get_pulse<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(pulse(&host, &parts).await)
}

/// What a request read of `insight`; `None` for a source the session may
/// not read.
type InsightRead = (
    Option<Result<Read<Alerts>, PlatformError>>,
    Option<Result<Read<Tasks>, PlatformError>>,
);

async fn pulse<H: Host + Ambient>(host: &Arc<H>, parts: &Parts) -> Result<Response, ApiError> {
    let _query: PulseQuery = query::parse(parts.uri.query())?;
    let platform = platform(host, parts);
    let session = checked(platform.session_get().await, PULSE.needs)?;
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let store = store(host);
    let now = host.now_unix_ms();
    let mut record = store
        .pulse_versioned(org)
        .await
        .map_err(|e| chat_error(&e))?;

    let mut insight = None;
    if record.value.refresh_due(now) {
        let (taken, latest) = store
            .take_refresh(org, record, now)
            .await
            .map_err(|e| chat_error(&e))?;
        record = latest;
        if taken {
            let (refresh, read) = refresh(&platform, &session, &record.value).await;
            record = store
                .store_refresh(org, record, &refresh, now)
                .await
                .map_err(|e| chat_error(&e))?;
            insight = Some(read);
        }
    }

    if record.value.counts_of(user, now).is_none() && !record.value.insight.down {
        let read = match insight {
            Some(read) => read,
            None => insight_reads(&platform, &session).await,
        };
        let offen = OffenStore::new(&**host).with_backoff(Jittered(&**host));
        if let Some(counts) = count(&offen, &session, read, &record.value, now).await? {
            record = store
                .store_counts(org, user, record, &counts)
                .await
                .map_err(|e| chat_error(&e))?;
        }
    }

    let view = View::of(&record.value, &session, now);
    let cursor = digest(&serde_json::to_vec(&view).unwrap_or_default());
    let etag = ETag::of(user, &[Some(&cursor)]);
    if etag.matches(&parts.headers) {
        return Ok(etag::not_modified(&etag));
    }
    let reads = store.cursors(org, user).await.map_err(|e| chat_error(&e))?;
    Ok(answer(&view.answer(cursor, &reads), Some(&etag)))
}

// ---------------------------------------------------------------------------
// The refresh

/// Reads what the refresh stores, joined: `delivery.projects` with the
/// record's revision as `ifRev` when the same view read it, `insight.alerts` and `insight.tasks`
/// whole, since the counts may need them. A source the session may not
/// read is not called.
async fn refresh<H: Host + Ambient>(
    platform: &Platform<H>,
    session: &Session,
    record: &PulseRecord,
) -> (Refresh, InsightRead) {
    let sees_platform = permits(session, PLATFORM_VIEW);
    let projects = async {
        if allows(session, &DELIVERY_PROJECTS) {
            let same_view = record.delivery.platform_view == sees_platform;
            let request = ReadRequest {
                if_rev: record.delivery.rev.clone().filter(|_| same_view),
            };
            Some(platform.projects(&request).await)
        } else {
            None
        }
    };
    let (projects, read) = join(projects, insight_reads(platform, session)).await;
    let refresh = Refresh {
        projects: match projects {
            None => Seen::Skipped,
            Some(read) => seen(read, |projects: Projects| {
                projects
                    .items
                    .into_iter()
                    .map(|project| ProjectFact {
                        platform: project.kind == ProjectKind::Platform,
                        id: project.id,
                    })
                    .collect()
            }),
        },
        sees_platform,
        alerts: revision(read.0.as_ref(), record.insight.alerts.as_deref()),
        tasks: revision(read.1.as_ref(), record.insight.tasks.as_deref()),
    };
    (refresh, read)
}

/// `insight.alerts` and `insight.tasks` whole, joined, each only when the
/// session may read it.
async fn insight_reads<H: Host + Ambient>(
    platform: &Platform<H>,
    session: &Session,
) -> InsightRead {
    let alerts = async {
        if allows(session, &INSIGHT_ALERTS) {
            Some(platform.alerts(&AlertsRequest::default()).await)
        } else {
            None
        }
    };
    let tasks = async {
        if allows(session, &INSIGHT_TASKS) {
            Some(platform.tasks(&ReadRequest::default()).await)
        } else {
            None
        }
    };
    join(alerts, tasks).await
}

/// What the refresh makes of a read: a refusal as `forbidden` is the
/// capability's word that the session may not read it.
fn seen<V, T>(read: Result<Read<V>, PlatformError>, keep: impl FnOnce(V) -> T) -> Seen<T> {
    match read {
        Ok(Read::Fresh { rev, value }) => Seen::Fresh {
            rev,
            value: keep(value),
        },
        Ok(Read::NotModified { .. }) => Seen::Same,
        Err(PlatformError::Refused {
            code: WireCode::Forbidden,
            ..
        }) => Seen::Skipped,
        Err(_) => Seen::Failed,
    }
}

/// [`seen`] for a source whose revision alone the record keeps.
fn revision<V>(read: Option<&Result<Read<V>, PlatformError>>, stored: Option<&str>) -> Seen<()> {
    match read {
        None
        | Some(Err(PlatformError::Refused {
            code: WireCode::Forbidden,
            ..
        })) => Seen::Skipped,
        Some(Ok(Read::Fresh { rev, .. })) if Some(rev.as_str()) == stored => Seen::Same,
        Some(Ok(Read::Fresh { rev, .. })) => Seen::Fresh {
            rev: rev.clone(),
            value: (),
        },
        Some(Ok(Read::NotModified { .. })) => Seen::Same,
        Some(Err(_)) => Seen::Failed,
    }
}

// ---------------------------------------------------------------------------
// The counts

/// The user's Offen counts at `now`, by the projection the Offen page
/// uses; `None` when a source failed, so that the last counts stand.
async fn count<H: Host>(
    offen: &OffenStore<H, impl crate::chat::Backoff>,
    session: &Session,
    (alerts, tasks): InsightRead,
    record: &PulseRecord,
    now: u64,
) -> Result<Option<Counts>, ApiError> {
    let alerts = match alerts {
        None => None,
        Some(read) => match source(session, &INSIGHT_ALERTS, read) {
            Ok(alerts) => alerts,
            Err(_) => return Ok(None),
        },
    };
    let tasks = match tasks {
        None => None,
        Some(read) => match source(session, &INSIGHT_TASKS, read) {
            Ok(tasks) => tasks,
            Err(_) => return Ok(None),
        },
    };
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let (ledger, mentions) = join(offen.ledger(org, user), mentions_of(offen, session)).await;
    let ledger = ledger.map_err(|e| chat_error(&e))?;
    let sources = Sources {
        alerts,
        tasks,
        mentions: mentions.map_err(|e| chat_error(&e))?,
    };
    if sources.check_times().is_err() {
        return Ok(None);
    }
    let items = ball::project(sources.findings(user), &ledger, now);
    let mine = items.iter().filter(|item| item.mine()).count();
    // An item marked done comes back at its re-check: count again then.
    let recheck = next_recheck(&ledger, now);
    let until = now.saturating_add(COUNTS_MAX_AGE_MS);
    Ok(Some(Counts {
        mine: u32::try_from(mine).unwrap_or(u32::MAX),
        others: u32::try_from(items.len() - mine).unwrap_or(u32::MAX),
        waiting: waiting(&items, &sources),
        basis: record.basis(),
        at_ms: now,
        until_ms: recheck.map_or(until, |at| at.min(until)),
    }))
}

/// The channels the user's own items wait in, sorted, each once.
fn waiting(items: &[ball::Item], sources: &Sources) -> Vec<String> {
    let mut waiting = Vec::new();
    for item in items.iter().filter(|item| item.mine()) {
        let finding = &item.finding;
        match finding.kind {
            Kind::Mention => waiting.extend(
                sources
                    .mentions
                    .get(finding.lead)
                    .map(|m| m.channel.as_str().to_owned()),
            ),
            Kind::Alert | Kind::Task => {
                waiting.extend(finding.projects.iter().map(|p| project_channel(p)));
            }
        }
    }
    waiting.sort();
    waiting.dedup();
    waiting
}

/// The first re-check after `now` of an action in `ledger` not taken back.
fn next_recheck(ledger: &Ledger, now: u64) -> Option<u64> {
    ledger
        .actions()
        .iter()
        .filter(|action| !action.undone)
        .filter_map(|action| {
            let after = Kind::of_item(&action.item)?.recheck_ms()?;
            let at = action.at_ms.saturating_add(after);
            (at > now).then_some(at)
        })
        .min()
}

// ---------------------------------------------------------------------------
// The view

/// What the user's answer is made of, but the unread counts: its JSON's
/// digest is the `cursor` and the `ETag`.
#[derive(Debug, Serialize)]
struct View {
    channels: Vec<ChannelView>,
    reads: u64,
    mine: u32,
    others: u32,
    offen: u64,
    glance: Option<String>,
    projects: Option<String>,
    sections: api::Sections,
    poll_ms: u32,
}

#[derive(Debug, Serialize)]
struct ChannelView {
    id: String,
    last: Option<u64>,
    waiting: bool,
}

impl View {
    /// The answer, with `cursor` (the view's digest) and the user's
    /// `reads` for the unread counts.
    fn answer(self, cursor: String, reads: &BTreeMap<String, u64>) -> api::Pulse {
        api::Pulse {
            cursor: api::Cursor(cursor),
            build: BUILD.to_owned(),
            offen: api::OffenCounts {
                mine: self.mine,
                others: self.others,
                rev: api::Rev(self.offen.to_string()),
            },
            channels: self
                .channels
                .iter()
                .map(|channel| {
                    let read = reads.get(&channel.id).copied().unwrap_or(0);
                    let unread = channel.last.unwrap_or(0).saturating_sub(read);
                    api::ChannelPulse {
                        id: channel.id.as_str().into(),
                        last_seq: channel.last.map(|seq| api::Seq(seq.to_string())),
                        unread: u32::try_from(unread).unwrap_or(u32::MAX),
                        waiting: channel.waiting,
                    }
                })
                .collect(),
            revs: api::PulseRevs {
                glance: self.glance.map(api::Rev),
                projects: self.projects.map(api::Rev),
            },
            sections: self.sections,
            poll_ms: self.poll_ms,
        }
    }

    fn of(record: &PulseRecord, session: &Session, now: u64) -> Self {
        let person = record.people.get(session.user.id.as_str());
        let counts = person.and_then(|p| p.counts.as_ref());
        let waiting = |id: &str| counts.is_some_and(|c| c.waiting.iter().any(|w| w == id));
        let mut ids = Vec::new();
        if permits(session, CHAT_READ) {
            let sees_platform = permits(session, PLATFORM_VIEW);
            ids.extend(
                record
                    .delivery
                    .projects
                    .iter()
                    .filter(|p| sees_platform || !p.platform)
                    .map(|p| project_channel(&p.id)),
            );
            ids.extend(GENERAL_CHANNELS.iter().map(|id| (*id).to_owned()));
        }
        let delivery = section(record.delivery.down, record.delivery.ok_ms, now);
        let insight = section(record.insight.down, record.insight.ok_ms, now);
        let projects = (delivery != SectionState::Unavailable)
            .then(|| record.delivery.rev.clone())
            .flatten();
        let glance = (delivery != SectionState::Unavailable
            && insight != SectionState::Unavailable)
            .then(|| {
                let parts = (
                    rfc3339_ms(now).get(..10).unwrap_or_default().to_owned(),
                    &record.delivery.rev,
                    &record.insight.alerts,
                    &record.insight.tasks,
                );
                digest(&serde_json::to_vec(&parts).unwrap_or_default())
            });
        Self {
            channels: ids
                .into_iter()
                .map(|id| ChannelView {
                    last: record.channels.get(&id).copied(),
                    waiting: waiting(&id),
                    id,
                })
                .collect(),
            reads: person.map_or(0, |p| p.reads),
            mine: counts.map_or(0, |c| c.mine),
            others: counts.map_or(0, |c| c.others),
            offen: record.offen,
            glance,
            projects,
            sections: api::Sections {
                chat: SectionState::Ok,
                delivery,
                insight,
            },
            poll_ms: session.poll_ms,
        }
    }
}

/// A source's section: `unavailable` when its last read got no answer
/// or none ever did, `stale` when its last answer is older than
/// [`STALE_MS`].
fn section(down: bool, ok_ms: u64, now: u64) -> SectionState {
    if down || ok_ms == 0 {
        SectionState::Unavailable
    } else if now.saturating_sub(ok_ms) > STALE_MS {
        SectionState::Stale
    } else {
        SectionState::Ok
    }
}
