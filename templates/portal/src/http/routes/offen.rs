//! Offen: `GET /api/v1/offen`, `POST /api/v1/offen/{id}/actions` and
//! `DELETE /api/v1/offen/{id}/actions/{actionId}`.
//!
//! Every request projects the items afresh ([`portal_domain::ball`]) from
//! its sources and the user's own actions ([`OffenStore`]):
//!
//! | Source | Read | Items |
//! |---|---|---|
//! | `insight.alerts` | joined with `identity.session.get` | alerts at warn or bad that fire and nobody holds, one per rule and title across projects; the user's, with ✓ and Ignorieren |
//! | `insight.tasks` | the same | owner tasks; the user's, with ✓ |
//! | mentions | `mentions.<org>`, for a role that reads the chat | the user's, with ✓ and Ignorieren; others' (Bei anderen) until their holder settles them, without actions |
//!
//! A source the session's permissions do not name, or that the capability
//! refuses as `forbidden`, gives no items. **A source that fails gives no
//! answer** (`503`/`504`, as on the read routes): a missing source is not
//! an empty one, so the projection never runs on it, and the client keeps
//! its last page as stale. Nothing is written from a read, so missing data
//! creates or closes nothing.
//!
//! **An action** needs `console.offen.act` and an `Idempotency-Key` (1 to
//! 128 of `A-Z a-z 0-9 . _ : -`). A key the user used for the same action
//! answers that action again, whatever the source answers (`200`, the same
//! `actionId`); for another item or verb it is `409`. Otherwise the item
//! must be open and the user's (`404`, `403`), and offer the action
//! (`400`). Done is not resolved: it hides the item for the user, and the
//! item returns as `reopened` when its source fires again, or still fires
//! after its re-check. Two requests with different keys on one open item
//! may both take an action; the later one is the mark. **Rückgängig** answers the action it took back,
//! also when it was taken back before; an action the user does not have
//! on the item is `404`.
//!
//! These routes are in [`OFFEN_ROUTES`], not in `READ_ROUTES` and so not
//! in `routes.snapshot.json`: the read routes' tests hold every route in
//! that table to one golden answer, an `ETag` and a `403` per missing
//! permission, and Offen has none of the three (a page is computed per
//! user and time, and a permission it lacks empties a source). The
//! browser's route map lists `offen`, `offen.action` and `offen.undo` as
//! pending.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Path, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Request};
use axum::response::Response;
use axum::routing::{delete, get, post};
use garde::Validate;
use portal_api::{self as api, ErrorCode, OffenAction, OffenActionRequest, OffenQuery, is_id};
use portal_domain::ball::{
    self, Action, AlertFact, AlertState, Finding, Item, Kind, Position, Severity, Taken, TaskFact,
    Undo, Verb, unix_ms,
};
use portal_domain::chat::is_message_id;
use portal_domain::page::DEFAULT_LIMIT;
use portal_domain::reason::Reason;

use super::super::error::ApiError;
use super::super::query;
use super::chat::PLATFORM_VIEW;
use super::projects::{link, severity};
use super::{RouteSpec, allows, answer, checked, failed, join, platform, respond};
use crate::chat::{Act, ChatError, Jittered, Mention, OffenStore};
use crate::kit::{Host, KitError};
use crate::log::rfc3339_ms;
use crate::platform::identity::Session;
use crate::platform::insight::{self, Alerts, AlertsRequest, TaskKind, Tasks};
use crate::platform::wire::{
    ErrorCode as WireCode, IDENTITY_SESSION_GET, INSIGHT_ALERTS, INSIGHT_TASKS, OpSpec, Read,
    ReadRequest,
};
use crate::platform::{Identity, Insight, Platform, PlatformError};
use crate::{Ambient, MAX_BODY_BYTES};

/// [`list`].
pub const OFFEN: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/offen",
    query: Some("OffenQuery"),
    answer: "OffenPage",
    calls: &[&IDENTITY_SESSION_GET, &INSIGHT_ALERTS, &INSIGHT_TASKS],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// [`act`]: one of the two `insight` reads, by the item's kind; none for a
/// mention.
pub const OFFEN_ACTION: RouteSpec = RouteSpec {
    method: "POST",
    path: "/api/v1/offen/{id}/actions",
    query: None,
    answer: "OffenActionAccepted",
    calls: &[&IDENTITY_SESSION_GET, &INSIGHT_ALERTS, &INSIGHT_TASKS],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// [`undo`].
pub const OFFEN_UNDO: RouteSpec = RouteSpec {
    method: "DELETE",
    path: "/api/v1/offen/{id}/actions/{actionId}",
    query: None,
    answer: "OffenActionAccepted",
    calls: &[&IDENTITY_SESSION_GET],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// The routes of Offen.
pub const OFFEN_ROUTES: [RouteSpec; 3] = [OFFEN, OFFEN_ACTION, OFFEN_UNDO];

/// The console action of ✓, Ignorieren and Rückgängig.
pub const OFFEN_ACT: &str = "console.offen.act";

/// The console action of reading the chat, mentions included.
pub const CHAT_READ: &str = "console.chat.read";

/// The header that makes an action one action.
pub const IDEMPOTENCY_KEY: &str = "idempotency-key";

/// What ✓ does, per kind.
const DONE_ALERT: &str = "Ausblenden, bis der Alarm wieder feuert";
const DONE_TASK: &str = "Erledigt, die Aufgabe kehrt zurück, falls die Prüfung rot bleibt";
const DONE_MENTION: &str = "Als beantwortet markieren";

/// The routes as a router.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new()
        .route(OFFEN.path, get(list::<H>))
        .route(OFFEN_ACTION.path, post(act::<H>))
        .route(OFFEN_UNDO.path, delete(undo::<H>))
}

/// `GET /api/v1/offen`.
pub async fn list<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(list_page(&host, &parts).await)
}

/// `POST /api/v1/offen/{id}/actions`.
pub async fn act<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    respond(take(&host, &parts, &id, body).await)
}

/// `DELETE /api/v1/offen/{id}/actions/{actionId}`.
pub async fn undo<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path((id, action)): Path<(String, String)>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(take_back(&host, &parts, &id, &action).await)
}

async fn list_page<H: Host + Ambient>(host: &Arc<H>, parts: &Parts) -> Result<Response, ApiError> {
    let query: OffenQuery = query::parse(parts.uri.query())?;
    let limit = usize::try_from(query.limit.unwrap_or(DEFAULT_LIMIT)).unwrap_or(usize::MAX);
    let after = query
        .after
        .as_ref()
        .map(|cursor| {
            Position::decode(cursor.as_str())
                .ok_or_else(|| invalid("after", "not a cursor of Offen", "query"))
        })
        .transpose()?;
    let platform = platform(host, parts);
    let (session, (alerts, tasks)) = join(
        platform.session_get(),
        join(
            platform.alerts(&AlertsRequest::default()),
            platform.tasks(&ReadRequest::default()),
        ),
    )
    .await;
    let session = checked(session, OFFEN.needs)?;
    let mut sources = Sources {
        alerts: source(&session, &INSIGHT_ALERTS, alerts)?,
        tasks: source(&session, &INSIGHT_TASKS, tasks)?,
        mentions: Vec::new(),
    };
    sources.check_times()?;
    let store = OffenStore::new(&**host);
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let (ledger, mentions) = join(store.ledger(org, user), mentions_of(&store, &session)).await;
    let ledger = ledger.map_err(|e| store_error(&e))?;
    sources.mentions = mentions.map_err(|e| store_error(&e))?;
    let items = ball::project(sources.findings(user), &ledger, host.now_unix_ms());
    let (slice, next) = ball::page(&items, after.as_ref(), limit);
    let may_act = permits(&session, OFFEN_ACT);
    let page = api::OffenPage {
        items: slice
            .iter()
            .filter_map(|item| sources.ball_item(item, &session, may_act))
            .collect(),
        next_cursor: next.map(|at| api::Cursor(at.encode())),
    };
    Ok(answer(&page, None))
}

async fn take<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
    id: &str,
    body: Body,
) -> Result<Response, ApiError> {
    let kind = Kind::of_item(id).ok_or_else(|| invalid("id", "not an item id", "path"))?;
    let key = idempotency_key(&parts.headers)?;
    let request = action_request(body).await?;
    let verb = verb(&request);
    let platform = platform(host, parts);
    let (session, read) = join(platform.session_get(), read_source(&platform, kind)).await;
    let session = checked(session, OFFEN_ACTION.needs)?;
    require(&session, OFFEN_ACT)?;
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let store = OffenStore::new(&**host).with_backoff(Jittered(&**host));
    let ledger = store.ledger(org, user).await.map_err(|e| store_error(&e))?;
    if let Some(earlier) = ledger.by_key(&key) {
        return replay(&store, (org, user), earlier, id, &verb).await;
    }
    let sources = Sources::of(read, &session, &store).await?;
    let now = host.now_unix_ms();
    let items = ball::project(sources.findings(user), &ledger, now);
    let item = items
        .iter()
        .find(|item| item.finding.id == id)
        .ok_or_else(|| ApiError::new(ErrorCode::NotFound, "not found").with_cause("offen.item"))?;
    if !item.mine() {
        return Err(ApiError::new(ErrorCode::Forbidden, "forbidden").with_cause("offen.holder"));
    }
    if !offered(kind).contains(&request.action) {
        return Err(invalid(
            "action",
            "the item does not offer it",
            "offen.action",
        ));
    }
    let act = Act {
        key,
        item: id.to_owned(),
        verb,
        at_ms: now,
        since_ms: item.finding.since_ms,
    };
    match store
        .act(org, user, &act)
        .await
        .map_err(|e| store_error(&e))?
    {
        Taken::New(action) | Taken::Replayed(action) => Ok(answer(&accepted(&action, id), None)),
        Taken::KeyReused => Err(key_reused()),
    }
}

async fn take_back<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
    id: &str,
    action: &str,
) -> Result<Response, ApiError> {
    if Kind::of_item(id).is_none() {
        return Err(invalid("id", "not an item id", "path"));
    }
    if !is_id(action) {
        return Err(invalid("actionId", "not an action id", "path"));
    }
    let platform = platform(host, parts);
    let session = checked(platform.session_get().await, OFFEN_UNDO.needs)?;
    require(&session, OFFEN_ACT)?;
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let store = OffenStore::new(&**host).with_backoff(Jittered(&**host));
    match store
        .undo(org, user, id, action)
        .await
        .map_err(|e| store_error(&e))?
    {
        Undo::Undone | Undo::Already => Ok(answer(&accepted(action, id), None)),
        Undo::Unknown => {
            Err(ApiError::new(ErrorCode::NotFound, "not found").with_cause("offen.action"))
        }
    }
}

// ---------------------------------------------------------------------------
// The sources

/// What a request read. A source the session may not read is empty.
#[derive(Debug, Default)]
pub(super) struct Sources {
    pub(super) alerts: Option<Alerts>,
    pub(super) tasks: Option<Tasks>,
    pub(super) mentions: Vec<Mention>,
}

/// The read an action needs, by the item's kind.
enum SourceRead {
    Alerts(Result<Read<Alerts>, PlatformError>),
    Tasks(Result<Read<Tasks>, PlatformError>),
    Chat,
}

async fn read_source<H: Host + Ambient>(platform: &Platform<H>, kind: Kind) -> SourceRead {
    match kind {
        Kind::Alert => SourceRead::Alerts(platform.alerts(&AlertsRequest::default()).await),
        Kind::Task => SourceRead::Tasks(platform.tasks(&ReadRequest::default()).await),
        Kind::Mention => SourceRead::Chat,
    }
}

/// The organisation's mentions `session` may see: none without
/// `console.chat.read`, and one in the platform project's channel only
/// with `console.platform.view`, whoever holds it.
pub(super) async fn mentions_of<H: Host>(
    store: &OffenStore<H, impl crate::chat::Backoff>,
    session: &Session,
) -> Result<Vec<Mention>, ChatError> {
    if !permits(session, CHAT_READ) {
        return Ok(Vec::new());
    }
    let mut mentions = store.mentions(&session.organisation.id).await?;
    if !permits(session, PLATFORM_VIEW) {
        mentions.retain(|mention| !mention.platform);
    }
    Ok(mentions)
}

/// A source's value; `None` when the session may not read it or the
/// capability refuses it as `forbidden` (it is the authority). A failure
/// is the request's.
pub(super) fn source<V>(
    session: &Session,
    op: &OpSpec,
    read: Result<Read<V>, PlatformError>,
) -> Result<Option<V>, ApiError> {
    if !allows(session, op) {
        return Ok(None);
    }
    match read {
        Ok(Read::Fresh { value, .. }) => Ok(Some(value)),
        Err(PlatformError::Refused {
            code: WireCode::Forbidden,
            ..
        }) => Ok(None),
        Ok(Read::NotModified { .. }) => Err(failed(
            op,
            &PlatformError::Malformed("notModified without ifRev".into()),
        )),
        Err(error) => Err(failed(op, &error)),
    }
}

impl Sources {
    async fn of<H: Host>(
        read: SourceRead,
        session: &Session,
        store: &OffenStore<H, impl crate::chat::Backoff>,
    ) -> Result<Self, ApiError> {
        let mut sources = Self::default();
        match read {
            SourceRead::Alerts(read) => sources.alerts = source(session, &INSIGHT_ALERTS, read)?,
            SourceRead::Tasks(read) => sources.tasks = source(session, &INSIGHT_TASKS, read)?,
            SourceRead::Chat => {
                sources.mentions = mentions_of(store, session)
                    .await
                    .map_err(|e| store_error(&e))?;
            }
        }
        sources.check_times()?;
        Ok(sources)
    }

    /// A time the projection cannot read breaks the protocol: an alert's
    /// `since` or a task's `due` that is not RFC 3339 fails the request
    /// as a malformed reply, never becomes 1970.
    pub(super) fn check_times(&self) -> Result<(), ApiError> {
        let malformed = |op: &OpSpec, what: &str| {
            failed(
                op,
                &PlatformError::Malformed(format!("{what} is not RFC 3339")),
            )
        };
        if self.alerts().iter().any(|a| unix_ms(&a.since).is_none()) {
            return Err(malformed(&INSIGHT_ALERTS, "since"));
        }
        if self.tasks().iter().any(|t| unix_ms(&t.due).is_none()) {
            return Err(malformed(&INSIGHT_TASKS, "due"));
        }
        Ok(())
    }

    fn alerts(&self) -> &[insight::Alert] {
        self.alerts.as_ref().map_or(&[], |a| &a.items)
    }

    fn tasks(&self) -> &[insight::Task] {
        self.tasks.as_ref().map_or(&[], |t| &t.items)
    }

    /// The findings of every source, for `viewer`. Each finding's `lead`
    /// is an index into its source's items.
    pub(super) fn findings(&self, viewer: &str) -> Vec<Finding> {
        let alerts: Vec<AlertFact> = self.alerts().iter().map(alert_fact).collect();
        let tasks: Vec<TaskFact> = self.tasks().iter().map(task_fact).collect();
        let mentions: Vec<_> = self.mentions.iter().map(Mention::fact).collect();
        let mut findings = ball::alert_findings(&alerts);
        findings.extend(ball::task_findings(&tasks));
        findings.extend(ball::mention_findings(&mentions, viewer));
        findings
    }

    /// The item as the API shows it; `None` if its lead is gone, which
    /// [`findings`](Self::findings) never gives.
    fn ball_item(&self, item: &Item, session: &Session, may_act: bool) -> Option<api::BallItem> {
        let finding = &item.finding;
        let me = api::Actor {
            id: session.user.id.as_str().into(),
            kind: api::ActorKind::Human,
            name: session.user.name.clone(),
        };
        let row = match finding.kind {
            Kind::Alert => alert_row(self.alerts().get(finding.lead)?, me),
            Kind::Task => task_row(self.tasks().get(finding.lead)?, me),
            Kind::Mention => mention_row(self.mentions.get(finding.lead)?),
        };
        Some(api::BallItem {
            id: finding.id.as_str().into(),
            source: row.source,
            reason: reason(item.reason),
            title: row.title,
            holder: row.holder,
            mine: item.mine(),
            from: row.from,
            projects: finding.projects.iter().map(|p| p.as_str().into()).collect(),
            at: rfc3339_ms(item.at_ms).into(),
            done_title: row.done_title.to_owned(),
            choices: Vec::new(),
            actions: if item.mine() && may_act {
                offered(finding.kind).to_vec()
            } else {
                Vec::new()
            },
            anchor: row.anchor,
            link: row.link,
        })
    }
}

/// What a row takes from its source.
struct Row {
    source: api::ItemSource,
    title: String,
    holder: api::Actor,
    from: Option<api::Actor>,
    done_title: &'static str,
    anchor: Option<api::Anchor>,
    link: Option<api::Link>,
}

fn alert_row(alert: &insight::Alert, me: api::Actor) -> Row {
    Row {
        source: api::ItemSource::Alert {
            alert: alert.id.as_str().into(),
            severity: severity(alert.severity),
            state: match alert.state {
                insight::AlertState::Pending => api::AlertState::Pending,
                insight::AlertState::Firing => api::AlertState::Firing,
                insight::AlertState::Resolved => api::AlertState::Resolved,
            },
            env: alert.env.clone(),
        },
        title: alert.title.clone(),
        holder: me,
        from: None,
        done_title: DONE_ALERT,
        anchor: None,
        link: None,
    }
}

fn task_row(task: &insight::Task, me: api::Actor) -> Row {
    Row {
        source: api::ItemSource::Task {
            task: task.id.as_str().into(),
            kind: match task.kind {
                TaskKind::SecretRotationDue => api::TaskKind::SecretRotationDue,
                TaskKind::SecretRotationOverdue => api::TaskKind::SecretRotationOverdue,
                TaskKind::SecretExceptionRecheck => api::TaskKind::SecretExceptionRecheck,
            },
            due: task.due.as_str().into(),
        },
        title: task.title.clone(),
        holder: me,
        from: None,
        done_title: DONE_TASK,
        anchor: None,
        link: task.link.clone().map(link),
    }
}

fn mention_row(mention: &Mention) -> Row {
    Row {
        source: api::ItemSource::Mention {
            channel: mention.channel.clone(),
            message: mention.message.clone(),
        },
        title: mention.title.clone(),
        holder: mention.holder.clone(),
        from: Some(mention.from.clone()),
        done_title: DONE_MENTION,
        anchor: Some(api::Anchor {
            channel: mention.channel.clone(),
            message: Some(mention.message.clone()),
        }),
        link: None,
    }
}

fn alert_fact(alert: &insight::Alert) -> AlertFact {
    AlertFact {
        id: alert.id.clone(),
        rule: alert.rule.clone(),
        title: alert.title.clone(),
        severity: match alert.severity {
            insight::AlertSeverity::Info => Severity::Info,
            insight::AlertSeverity::Warn => Severity::Warn,
            insight::AlertSeverity::Bad => Severity::Bad,
        },
        state: match alert.state {
            insight::AlertState::Pending => AlertState::Pending,
            insight::AlertState::Firing => AlertState::Firing,
            insight::AlertState::Resolved => AlertState::Resolved,
        },
        project: alert.project.clone(),
        // Checked by `Sources::check_times`.
        since_ms: unix_ms(&alert.since).unwrap_or(0),
        silenced: alert.silenced,
    }
}

fn task_fact(task: &insight::Task) -> TaskFact {
    TaskFact {
        id: task.id.clone(),
        overdue: task.kind == TaskKind::SecretRotationOverdue,
        // Checked by `Sources::check_times`.
        due_ms: unix_ms(&task.due).unwrap_or(0),
        project: task.project.clone(),
    }
}

const fn reason(value: Reason) -> api::Reason {
    match value {
        Reason::Firing => api::Reason::Firing,
        Reason::Due => api::Reason::Due,
        Reason::Overdue => api::Reason::Overdue,
        Reason::Mentioned => api::Reason::Mentioned,
        Reason::Reopened => api::Reason::Reopened,
    }
}

/// The actions an item of `kind` offers its holder, in the row's order.
/// No source gives quick answers yet, so `choose` is offered nowhere.
const fn offered(kind: Kind) -> &'static [OffenAction] {
    match kind {
        Kind::Alert | Kind::Mention => &[OffenAction::Done, OffenAction::Ignore],
        Kind::Task => &[OffenAction::Done],
    }
}

// ---------------------------------------------------------------------------
// Requests and answers

/// Whether the session's permissions name the console action `id`.
pub(super) fn permits(session: &Session, id: &str) -> bool {
    session.permissions.iter().any(|p| p == id)
}

pub(super) fn require(session: &Session, id: &'static str) -> Result<(), ApiError> {
    if permits(session, id) {
        Ok(())
    } else {
        Err(ApiError::new(ErrorCode::Forbidden, "forbidden").with_cause("permission"))
    }
}

pub(super) fn invalid(field: &str, message: &str, cause: &'static str) -> ApiError {
    ApiError::new(ErrorCode::Invalid, "invalid request")
        .with_fields(BTreeMap::from([(field.to_owned(), message.to_owned())]))
        .with_cause(cause)
}

/// The one `Idempotency-Key`, if it is an id token.
pub(super) fn idempotency_key(headers: &HeaderMap) -> Result<String, ApiError> {
    let bad = || {
        invalid(
            "Idempotency-Key",
            "one header of 1 to 128 of A-Z, a-z, 0-9, '.', '_', ':', '-'",
            "idempotency-key",
        )
    };
    let mut values = headers.get_all(IDEMPOTENCY_KEY).iter();
    let (Some(value), None) = (values.next(), values.next()) else {
        return Err(bad());
    };
    match value.to_str() {
        Ok(key) if is_message_id(key) => Ok(key.to_owned()),
        _ => Err(bad()),
    }
}

async fn action_request(body: Body) -> Result<OffenActionRequest, ApiError> {
    let bytes = to_bytes(body, MAX_BODY_BYTES)
        .await
        .map_err(|_unread| ApiError::too_large())?;
    let request: OffenActionRequest = serde_json::from_slice(&bytes)
        .map_err(|_unparsed| invalid("body", "not an action of Offen", "body"))?;
    request.validate().map_err(|report| {
        ApiError::new(ErrorCode::Invalid, "invalid request")
            .with_fields(
                report
                    .iter()
                    .map(|(path, error)| (path.to_string(), error.message().to_owned()))
                    .collect(),
            )
            .with_cause("body")
    })?;
    Ok(request)
}

fn verb(request: &OffenActionRequest) -> Verb {
    match (request.action, &request.choice) {
        (OffenAction::Choose, Some(choice)) => Verb::Choose(choice.as_str().to_owned()),
        (OffenAction::Ignore, _) => Verb::Ignore,
        // A choose without a choice does not pass validation.
        (OffenAction::Done | OffenAction::Choose, _) => Verb::Done,
    }
}

/// The answer to a key used before: that action, or `409` when it was
/// another.
///
/// A matching replay goes through [`OffenStore::act`] once more, which
/// answers it as replayed and repeats the writes after the ledger's (the
/// mention's `settled`, the pulse), in case the first request died between
/// them.
async fn replay<H: Host, B: crate::chat::Backoff>(
    store: &OffenStore<H, B>,
    (org, user): (&str, &str),
    earlier: &Action,
    id: &str,
    verb: &Verb,
) -> Result<Response, ApiError> {
    if earlier.item != id || earlier.verb != *verb {
        return Err(key_reused());
    }
    let act = Act {
        key: earlier.key.clone(),
        item: earlier.item.clone(),
        verb: earlier.verb.clone(),
        at_ms: earlier.at_ms,
        since_ms: earlier.since_ms,
    };
    match store
        .act(org, user, &act)
        .await
        .map_err(|e| store_error(&e))?
    {
        Taken::New(action) | Taken::Replayed(action) => Ok(answer(&accepted(&action, id), None)),
        Taken::KeyReused => Err(key_reused()),
    }
}

fn key_reused() -> ApiError {
    ApiError::new(ErrorCode::Conflict, "conflict").with_cause("offen.key")
}

fn accepted(action: &str, item: &str) -> api::OffenActionAccepted {
    api::OffenActionAccepted {
        action_id: action.into(),
        item: item.into(),
    }
}

/// A failure of the store as the browser sees it: a lost race or a host
/// that is down is `503`, which a keyed write retries with its key.
fn store_error(error: &ChatError) -> ApiError {
    match error {
        ChatError::Contended => {
            ApiError::new(ErrorCode::Unavailable, "unavailable").with_cause("offen.contended")
        }
        ChatError::Host(KitError::Timeout) => {
            ApiError::new(ErrorCode::Timeout, "timeout").with_cause("offen.kv")
        }
        ChatError::Host(KitError::Denied(_)) => ApiError::internal().with_cause("offen.denied"),
        ChatError::Host(_) => {
            ApiError::new(ErrorCode::Unavailable, "unavailable").with_cause("offen.kv")
        }
        ChatError::Invalid(_) => invalid("id", "not an id the store takes", "offen.invalid"),
        ChatError::Corrupt(_)
        | ChatError::TooLarge { .. }
        | ChatError::IdTaken
        | ChatError::RateLimited { .. } => ApiError::internal().with_cause("offen.corrupt"),
    }
}
