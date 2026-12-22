//! The chat: `GET /api/v1/chat/channels`,
//! `GET|POST /api/v1/chat/channels/{id}/messages`,
//! `PUT /api/v1/chat/channels/{id}/read`, and the owner's
//! `GET /api/v1/chat/export`, on the interim store ([`ChatStore`]).
//!
//! **Channels.** There are two kinds, and no direct message:
//!
//! | Kind | Id | Who reads it |
//! |---|---|---|
//! | project | `c-<project id>`, one per project `delivery.projects` answers | whoever `delivery` shows the project (the platform's own project only to `console.platform.view`) |
//! | general | [`GENERAL_CHANNELS`]: `plattform` | everyone |
//!
//! Every route needs `console.chat.read` (sending `console.chat.send`,
//! the export `console.chat.export`), refused with `403`. A route on one
//! project channel joins `delivery.project` with `identity.session.get`:
//! a project the caller cannot see, or a channel id of neither kind, is
//! `404`; when `delivery` is down, a project channel is `503`/`504` and
//! the general channels still work. Messages carry user ids only: no
//! address book is read, so a mention names whom it can from the
//! channel's newest messages.
//!
//! **A send** takes the client's message id as `Idempotency-Key`:
//! `201` with the message when posted, `200` with the first message when
//! the id was posted before (whatever the retry says), `409` when the id
//! belongs to another sender's message or was posted so long ago that the
//! store let it go, `429` with `Retry-After` past 30 a minute. Each
//! mentioned user then gets the message in Offen
//! ([`OffenStore::mention`]); if that fails the send answers `503`, and its
//! retry, with the same id, records what is missing.
//!
//! **Read cursors** never move back and never past the channel's last
//! position; the answer is the cursor as it stands.
//!
//! **The export** ([`crate::chat::export`]) answers newline-delimited JSON
//! of [`api::ChatExportLine`]s, a page per request by cursor, to the owner
//! only, and only so many at once ([`Exports`]), `503` with `Retry-After`
//! past that. It is not in the route snapshot: the browser never calls it.
//!
//! Every store failure is the chat's: a lost race or a host that is down
//! is `503`, which the client's retry of a keyed write repeats safely.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Path, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::request::Parts;
use axum::http::{HeaderValue, Request, StatusCode};
use axum::response::Response;
use axum::routing::get;
use garde::Validate;
use portal_api::{
    self as api, ChannelId, ChatExportQuery, ErrorCode, MessageBody, MessageId, MessagesQuery,
    ProjectId, ReadCursorRequest, SendMessageRequest, is_id,
};
use portal_domain::ball::unix_ms;
use portal_domain::chat::WINDOW_MESSAGES;
use portal_domain::page::DEFAULT_LIMIT;
use serde::de::DeserializeOwned;

use super::super::Exports;
use super::super::error::ApiError;
use super::super::etag::{self, ETag};
use super::super::query;
use super::offen::{CHAT_READ, idempotency_key, invalid, require};
use super::{RouteSpec, allows, answer, checked, failed, join, platform, respond};
use crate::chat::{ChatError, ChatStore, Draft, Jittered, Mention, OffenStore, Sent};
use crate::kit::{Host, KitError};
use crate::platform::delivery::{Project, ProjectKind, ProjectRequest, Projects};
use crate::platform::identity::Session;
use crate::platform::wire::{
    DELIVERY_PROJECT, DELIVERY_PROJECTS, ErrorCode as WireCode, IDENTITY_SESSION_GET, Read,
    ReadRequest,
};
use crate::platform::{Delivery, Identity, Platform, PlatformError};
use crate::{Ambient, MAX_BODY_BYTES};

/// [`channels`].
pub const CHAT_CHANNELS: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/chat/channels",
    query: None,
    answer: "ChannelList",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECTS],
    needs: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECTS],
    etag: true,
};

/// [`messages`]: `delivery.project` on a project channel only.
pub const CHAT_MESSAGES: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/chat/channels/{id}/messages",
    query: Some("MessagesQuery"),
    answer: "MessagePage",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECT],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// [`send`]: `delivery.project` on a project channel only.
pub const CHAT_SEND: RouteSpec = RouteSpec {
    method: "POST",
    path: "/api/v1/chat/channels/{id}/messages",
    query: None,
    answer: "Message",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECT],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// [`read`]: `delivery.project` on a project channel only.
pub const CHAT_READ_CURSOR: RouteSpec = RouteSpec {
    method: "PUT",
    path: "/api/v1/chat/channels/{id}/read",
    query: None,
    answer: "ReadCursor",
    calls: &[&IDENTITY_SESSION_GET, &DELIVERY_PROJECT],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// The chat routes the browser calls, in the console plan's order.
pub const CHAT_ROUTES: [RouteSpec; 4] = [CHAT_CHANNELS, CHAT_MESSAGES, CHAT_SEND, CHAT_READ_CURSOR];

/// [`export`]: an owner's tool, not in [`CHAT_ROUTES`].
pub const CHAT_EXPORT: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/chat/export",
    query: Some("ChatExportQuery"),
    answer: "ChatExportLine",
    calls: &[&IDENTITY_SESSION_GET],
    needs: &[&IDENTITY_SESSION_GET],
    etag: false,
};

/// The console action of sending a message or a thread reply.
pub const CHAT_SEND_ACTION: &str = "console.chat.send";

/// The console action of the export.
pub const CHAT_EXPORT_ACTION: &str = "console.chat.export";

/// The console action that shows the platform's own project.
pub const PLATFORM_VIEW: &str = "console.platform.view";

/// What a project channel's id starts with.
pub const PROJECT_CHANNEL: &str = "c-";

/// The organisation-wide channels, which no project channel's id can be.
pub const GENERAL_CHANNELS: [&str; 1] = ["plattform"];

/// The media type of the export.
pub const NDJSON: &str = "application/x-ndjson";

/// Where a channel id points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place<'a> {
    /// The channel of this project.
    Project(&'a str),
    /// An organisation-wide channel.
    General(&'a str),
}

/// What `id` names: a project channel `c-<project id>`, a general channel,
/// or nothing.
pub fn place(id: &str) -> Option<Place<'_>> {
    if let Some(project) = id.strip_prefix(PROJECT_CHANNEL) {
        return is_id(project).then_some(Place::Project(project));
    }
    GENERAL_CHANNELS.contains(&id).then_some(Place::General(id))
}

/// The id of `project`'s channel.
pub fn project_channel(project: &str) -> String {
    format!("{PROJECT_CHANNEL}{project}")
}

/// The routes as a router.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new()
        .route(CHAT_CHANNELS.path, get(channels::<H>))
        .route(CHAT_MESSAGES.path, get(messages::<H>).post(send::<H>))
        .route(CHAT_READ_CURSOR.path, axum::routing::put(read::<H>))
        .route(CHAT_EXPORT.path, get(export::<H>))
}

/// `GET /api/v1/chat/channels`.
pub async fn channels<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(channel_list(&host, &parts).await)
}

/// `GET /api/v1/chat/channels/{id}/messages`.
pub async fn messages<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(message_page(&host, &parts, &id).await)
}

/// `POST /api/v1/chat/channels/{id}/messages`.
pub async fn send<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    respond(post(&host, &parts, &id, body).await)
}

/// `PUT /api/v1/chat/channels/{id}/read`.
pub async fn read<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Path(id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    respond(mark(&host, &parts, &id, body).await)
}

/// `GET /api/v1/chat/export`.
pub async fn export<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    respond(export_page(&host, &parts).await)
}

async fn channel_list<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
) -> Result<Response, ApiError> {
    let platform = platform(host, parts);
    let (session, projects) = join(
        platform.session_get(),
        platform.projects(&ReadRequest::default()),
    )
    .await;
    let session = checked(session, CHAT_CHANNELS.needs)?;
    require(&session, CHAT_READ)?;
    let projects = fresh_projects(projects)?;
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let store = store(host);
    let (pulse, reads) = join(store.pulse(org), store.cursors(org, user)).await;
    let positions = pulse.map_err(|e| chat_error(&e))?.channels;
    let reads = reads.map_err(|e| chat_error(&e))?;
    let channel = |id: String, kind, name: &str, project: Option<&str>| {
        let last_seq = positions.get(&id).copied();
        let read_seq = reads.get(&id).copied();
        let unread = last_seq.unwrap_or(0).saturating_sub(read_seq.unwrap_or(0));
        api::Channel {
            id: ChannelId(id),
            kind,
            name: name.to_owned(),
            project: project.map(ProjectId::from),
            last_seq: last_seq.map(|seq| api::Seq(seq.to_string())),
            read_seq: read_seq.map(|seq| api::Seq(seq.to_string())),
            unread: u32::try_from(unread).unwrap_or(u32::MAX),
        }
    };
    let mut items: Vec<api::Channel> = projects
        .iter()
        .map(|p| {
            channel(
                project_channel(&p.id),
                api::ChannelKind::Project,
                &p.id,
                Some(&p.id),
            )
        })
        .collect();
    items.extend(
        GENERAL_CHANNELS
            .iter()
            .map(|id| channel((*id).to_owned(), api::ChannelKind::General, id, None)),
    );
    let list = api::ChannelList { items };
    let digest = digest(&serde_json::to_vec(&list).unwrap_or_default());
    let etag = ETag::of(user, &[Some(&digest)]);
    if etag.matches(&parts.headers) {
        return Ok(etag::not_modified(&etag));
    }
    Ok(answer(&list, Some(&etag)))
}

/// The projects of a read without `ifRev`, which cannot be `notModified`.
fn fresh_projects(read: Result<Read<Projects>, PlatformError>) -> Result<Vec<Project>, ApiError> {
    match read {
        Ok(Read::Fresh { value, .. }) => Ok(value.items),
        Ok(Read::NotModified { .. }) => Err(failed(
            &DELIVERY_PROJECTS,
            &PlatformError::Malformed("notModified without ifRev".into()),
        )),
        Err(error) => Err(failed(&DELIVERY_PROJECTS, &error)),
    }
}

async fn message_page<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
    id: &str,
) -> Result<Response, ApiError> {
    let place = parse_channel(id)?;
    let query: MessagesQuery = query::parse(parts.uri.query())?;
    let limit = usize::try_from(query.limit.unwrap_or(DEFAULT_LIMIT)).unwrap_or(usize::MAX);
    let after = query.after.as_ref().map(seq_of).transpose()?;
    let before = query.before.as_ref().map(seq_of).transpose()?;
    let platform = platform(host, parts);
    let (session, _) = admitted(&platform, place, CHAT_MESSAGES.needs, &[CHAT_READ]).await?;
    let (org, channel) = (session.organisation.id.as_str(), ChannelId::from(id));
    let store = store(host);
    let read = match before {
        Some(before) => store.history(org, &channel, before, limit).await,
        None => store.page(org, &channel, after, limit).await,
    }
    .map_err(|e| chat_error(&e))?;
    Ok(answer(&read.page, None))
}

async fn post<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
    id: &str,
    body: Body,
) -> Result<Response, ApiError> {
    let place = parse_channel(id)?;
    let key = idempotency_key(&parts.headers)?;
    let request: SendMessageRequest = json_body(body, "not a message").await?;
    let platform = platform(host, parts);
    let (session, channel) = admitted(
        &platform,
        place,
        CHAT_SEND.needs,
        &[CHAT_READ, CHAT_SEND_ACTION],
    )
    .await?;
    let org = session.organisation.id.as_str();
    let mut mentions = Vec::new();
    for user in request.mentions.unwrap_or_default() {
        if !mentions.contains(&user) {
            mentions.push(user);
        }
    }
    let draft = Draft {
        org: org.to_owned(),
        channel: ChannelId::from(id),
        id: MessageId(key),
        author: me(&session),
        reply_to: request.reply_to,
        body: MessageBody::Text {
            text: request.text,
            mentions,
        },
    };
    let now = host.now_unix_ms();
    let store = store(host);
    let (status, message) = match store.send(draft, now).await.map_err(|e| chat_error(&e))? {
        Sent::Posted(message) => (StatusCode::CREATED, message),
        Sent::Replayed(message) => (StatusCode::OK, message),
        Sent::AgedOut => {
            return Err(ApiError::new(ErrorCode::Conflict, "conflict").with_cause("chat.aged-out"));
        }
    };
    record_mentions(host, org, &message, &channel, now).await?;
    let mut response = answer(&message, None);
    *response.status_mut() = status;
    Ok(response)
}

async fn mark<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
    id: &str,
    body: Body,
) -> Result<Response, ApiError> {
    let place = parse_channel(id)?;
    let request: ReadCursorRequest = json_body(body, "not a read cursor").await?;
    let seq = seq_of(&request.seq)?;
    let platform = platform(host, parts);
    let (session, _) = admitted(&platform, place, CHAT_READ_CURSOR.needs, &[CHAT_READ]).await?;
    let (org, user) = (session.organisation.id.as_str(), session.user.id.as_str());
    let channel = ChannelId::from(id);
    let cursor = store(host)
        .mark_read(org, user, &channel, seq)
        .await
        .map_err(|e| chat_error(&e))?;
    Ok(answer(
        &api::ReadCursor {
            channel,
            seq: api::Seq(cursor.to_string()),
        },
        None,
    ))
}

async fn export_page<H: Host + Ambient>(
    host: &Arc<H>,
    parts: &Parts,
) -> Result<Response, ApiError> {
    let query: ChatExportQuery = query::parse(parts.uri.query())?;
    let after = match &query.after {
        None => 0,
        Some(cursor) => cursor
            .as_str()
            .parse::<u64>()
            .map_err(|_unparsed| invalid("after", "not a cursor of the export", "query"))?,
    };
    let platform = platform(host, parts);
    let session = checked(platform.session_get().await, CHAT_EXPORT.needs)?;
    require(&session, CHAT_EXPORT_ACTION)?;
    // Only now: whoever may not export takes no place.
    let exports = parts.extensions.get::<Exports>();
    let place = exports.map(Exports::place).transpose()?;
    let lines = store(host)
        .export(&session.organisation.id, after)
        .await
        .map_err(|e| chat_error(&e))?;
    let mut body = Vec::new();
    for line in &lines {
        let Ok(bytes) = serde_json::to_vec(line) else {
            return Err(ApiError::internal().with_cause("serialise"));
        };
        body.extend(bytes);
        body.push(b'\n');
    }
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(NDJSON));
    headers.insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"chat-export.ndjson\""),
    );
    if let Some(place) = place {
        response.extensions_mut().insert(place);
    }
    Ok(response)
}

// ---------------------------------------------------------------------------
// Channels and the caller

/// The channel of a path, or `400` for an id that is no id at all. An id
/// of neither kind is `404`, after the session check.
fn parse_channel(id: &str) -> Result<Option<Place<'_>>, ApiError> {
    if is_id(id) {
        Ok(place(id))
    } else {
        Err(invalid("id", "not a channel id", "path"))
    }
}

fn no_channel() -> ApiError {
    ApiError::new(ErrorCode::NotFound, "not found").with_cause("chat.channel")
}

/// A channel a route may use: its projects, and whether it is the
/// platform project's.
#[derive(Debug, Default)]
struct Admitted {
    projects: Vec<ProjectId>,
    platform: bool,
}

/// The checked session of a route on one channel, and the channel:
/// joins `delivery.project` with the session for a project channel. The
/// session decides first, then `actions`, then the channel.
async fn admitted<H: Host + Ambient>(
    platform: &Platform<H>,
    place: Option<Place<'_>>,
    needs: &[&crate::platform::wire::OpSpec],
    actions: &[&'static str],
) -> Result<(Session, Admitted), ApiError> {
    let project = async {
        match place {
            Some(Place::Project(project)) => Some(
                platform
                    .project(&ProjectRequest {
                        if_rev: None,
                        project: project.to_owned(),
                    })
                    .await,
            ),
            Some(Place::General(_)) | None => None,
        }
    };
    let (session, project) = join(platform.session_get(), project).await;
    let session = checked(session, needs)?;
    for action in actions {
        require(&session, action)?;
    }
    match (place, project) {
        (Some(Place::General(_)), _) => Ok((session, Admitted::default())),
        (Some(Place::Project(id)), Some(Ok(read))) if allows(&session, &DELIVERY_PROJECT) => {
            let platform = matches!(
                read,
                Read::Fresh { value, .. } if value.kind == ProjectKind::Platform
            );
            let projects = vec![ProjectId::from(id)];
            Ok((session, Admitted { projects, platform }))
        }
        (
            Some(Place::Project(_)),
            Some(Err(PlatformError::Refused {
                code: WireCode::NotFound | WireCode::Forbidden,
                ..
            })),
        ) => Err(no_channel()),
        (Some(Place::Project(_)), Some(Err(error))) => Err(failed(&DELIVERY_PROJECT, &error)),
        // Unknown, not visible, or not allowed: no such channel.
        _ => Err(no_channel()),
    }
}

/// The signed-in user as a message's author.
fn me(session: &Session) -> api::Actor {
    api::Actor {
        id: session.user.id.as_str().into(),
        kind: api::ActorKind::Human,
        name: session.user.name.clone(),
    }
}

/// Puts `message` in the Offen of each user it mentions, each named as
/// the channel's newest messages name them (by their id when none does),
/// with the channel's projects and its platform mark. A mention recorded before changes
/// nothing, so a retried send repeats this safely.
async fn record_mentions<H: Host + Ambient>(
    host: &Arc<H>,
    org: &str,
    message: &api::Message,
    channel: &Admitted,
    now: u64,
) -> Result<(), ApiError> {
    let MessageBody::Text { text, mentions } = &message.body else {
        return Ok(());
    };
    if mentions.iter().all(|user| *user == message.author.id) {
        return Ok(());
    }
    let window = store(host)
        .page(org, &message.channel, None, WINDOW_MESSAGES)
        .await
        .map_err(|e| chat_error(&e))?;
    let known: BTreeMap<&str, &api::Actor> = window
        .page
        .items
        .iter()
        .map(|m| (m.author.id.as_str(), &m.author))
        .collect();
    let offen = OffenStore::new(&**host).with_backoff(Jittered(&**host));
    for user in mentions {
        let holder = known.get(user.as_str()).map_or_else(
            || api::Actor {
                id: user.clone(),
                kind: api::ActorKind::Human,
                name: user.as_str().to_owned(),
            },
            |actor| (*actor).clone(),
        );
        let mention = Mention {
            channel: message.channel.clone(),
            message: message.id.clone(),
            holder,
            from: message.author.clone(),
            title: text.clone(),
            at_ms: unix_ms(message.at.as_str()).unwrap_or(now),
            projects: channel.projects.clone(),
            platform: channel.platform,
            settled: None,
        };
        offen
            .mention(org, mention)
            .await
            .map_err(|e| chat_error(&e))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Requests and answers

/// The request's store, pausing on its host's clock between two attempts
/// of a compare-and-set.
pub(super) fn store<H: Host + Ambient>(host: &Arc<H>) -> ChatStore<H, Jittered<'_, H>> {
    ChatStore::new(&**host).with_backoff(Jittered(&**host))
}

fn seq_of(seq: &api::Seq) -> Result<u64, ApiError> {
    seq.as_str()
        .parse()
        .map_err(|_unparsed| invalid("seq", "not a sequence", "query"))
}

/// A JSON body of `T`, validated.
async fn json_body<T: DeserializeOwned + Validate<Context = ()>>(
    body: Body,
    what: &str,
) -> Result<T, ApiError> {
    let bytes = to_bytes(body, MAX_BODY_BYTES)
        .await
        .map_err(|_unread| ApiError::too_large())?;
    let value: T =
        serde_json::from_slice(&bytes).map_err(|_unparsed| invalid("body", what, "body"))?;
    value.validate().map_err(|report| {
        ApiError::new(ErrorCode::Invalid, "invalid request")
            .with_fields(
                report
                    .iter()
                    .map(|(path, error)| (path.to_string(), error.message().to_owned()))
                    .collect(),
            )
            .with_cause("body")
    })?;
    Ok(value)
}

/// A 64-bit FNV-1a of `bytes`, in hex: the version of an answer.
pub(super) fn digest(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// A failure of the store as the browser sees it.
pub(super) fn chat_error(error: &ChatError) -> ApiError {
    match error {
        ChatError::Invalid(what) => invalid(what, "not an id the chat takes", "chat.invalid"),
        ChatError::TooLarge { .. } => ApiError::too_large().with_cause("chat.too-large"),
        ChatError::IdTaken => {
            ApiError::new(ErrorCode::Conflict, "conflict").with_cause("chat.id-taken")
        }
        ChatError::RateLimited { retry_after_ms } => {
            ApiError::new(ErrorCode::RateLimited, "too many requests")
                .with_retry_after_ms(*retry_after_ms)
                .with_cause("chat.rate-limited")
        }
        ChatError::Contended => {
            ApiError::new(ErrorCode::Unavailable, "unavailable").with_cause("chat.contended")
        }
        ChatError::Corrupt(_) => ApiError::internal().with_cause("chat.corrupt"),
        ChatError::Host(KitError::Timeout) => {
            ApiError::new(ErrorCode::Timeout, "timeout").with_cause("chat.kv")
        }
        ChatError::Host(KitError::Denied(_)) => ApiError::internal().with_cause("chat.denied"),
        ChatError::Host(_) => {
            ApiError::new(ErrorCode::Unavailable, "unavailable").with_cause("chat.kv")
        }
    }
}
