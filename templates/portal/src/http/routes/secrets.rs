//! `POST /api/v1/secrets`: sets one value of an app's own secret.
//! `GET /api/v1/secrets`: which of one app's secrets are set, their version
//! and since when.
//!
//! The value goes in and never comes out: it is in no answer, no log line
//! and no error text, and the server keeps it nowhere. A body that does not
//! parse is refused without the parser's text, which quotes what stood
//! there.
//!
//! Both exist only while `app.toml` asks for the capability
//! `secrets` ([`Ambient::asks_for`]): without it every request is `404`
//! before any call, and the session lists no feature `secrets`
//! ([`super::session`]).
//!
//! # Setting one
//!
//! The session is checked first and alone, unlike on the read routes: only
//! when it holds and names `secrets.set` does the value leave this server.
//! A check that fails is therefore not an unknown outcome, and has a
//! status of its own. The call is sent once, never again by itself.
//!
//! | Answer | What happened to the value |
//! |---|---|
//! | `200` with the version | set |
//! | `400`, `401`, `403`, `404`, `409`, `413`, `429` | not set; `409`: the version the request names is not the one set now |
//! | `424`, with the code of the failure | not set: the session could not be checked, and the value never left this server |
//! | `501`, `unavailable` | not set: nobody serves the capability, or the platform has not granted it |
//! | anything else | not known; a second request with the same version is safe, since a value that was set makes it a `409` |
//!
//! `409` names no version and no time: the list tells the version that is
//! set now.
//!
//! # What is set
//!
//! A read route like the others: one op, `secrets.list`, joined with the
//! session, with an `ETag`. `501` says that the platform cannot tell: nobody
//! serves the capability, it is not granted, or it is older than the op. An
//! older one refuses the subject as `invalid`, which nothing else here can
//! be: the query was checked before.
//!
//! The routes are in [`SECRETS_ROUTES`], not in `READ_ROUTES`, for the
//! reasons Offen's are not; the browser's route map lists both as pending.

use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::State;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use axum::routing::post;
use garde::Validate;
use portal_api::{ErrorCode, SecretEntry, SecretList, SecretSet, SecretSetRequest, SecretsQuery};

use super::super::error::ApiError;
use super::super::{etag, query};
use super::offen::invalid;
use super::projects::{FirstRound, conclude};
use super::{RouteSpec, answer, checked, failed, join, platform, respond};
use crate::kit::Host;
use crate::platform::secrets::{self as wire_secrets, ListSecretsRequest, SetSecretRequest};
use crate::platform::wire::{
    self, Capability, IDENTITY_SESSION_GET, OpSpec, SECRETS_LIST, SECRETS_SET,
};
use crate::platform::{Identity, PlatformError, Secrets};
use crate::{Ambient, MAX_BODY_BYTES};

/// [`set`].
pub const SECRETS_SET_ROUTE: RouteSpec = RouteSpec {
    method: "POST",
    path: "/api/v1/secrets",
    query: None,
    answer: "SecretSet",
    calls: &[&IDENTITY_SESSION_GET, &SECRETS_SET],
    needs: &[&IDENTITY_SESSION_GET, &SECRETS_SET],
    etag: false,
};

/// [`list`].
pub const SECRETS_LIST_ROUTE: RouteSpec = RouteSpec {
    method: "GET",
    path: "/api/v1/secrets",
    query: Some("SecretsQuery"),
    answer: "SecretList",
    calls: &[&IDENTITY_SESSION_GET, &SECRETS_LIST],
    needs: &[&IDENTITY_SESSION_GET, &SECRETS_LIST],
    etag: true,
};

/// The routes of this module.
pub const SECRETS_ROUTES: [RouteSpec; 2] = [SECRETS_SET_ROUTE, SECRETS_LIST_ROUTE];

/// The routes as a router.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new().route(SECRETS_SET_ROUTE.path, post(set::<H>).get(list::<H>))
}

/// `POST /api/v1/secrets`.
pub async fn set<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    respond(take(&host, request).await)
}

/// `GET /api/v1/secrets`.
pub async fn list<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    respond(read(&host, request).await)
}

async fn read<H: Host + Ambient>(
    host: &Arc<H>,
    request: Request<Body>,
) -> Result<Response, ApiError> {
    if !host.asks_for(Capability::Secrets) {
        return Err(off());
    }
    let (parts, _) = request.into_parts();
    let query: SecretsQuery = query::parse(parts.uri.query())?;
    let platform = platform(host, &parts);
    let cached = etag::cached(&parts.headers);
    let mut read = ListSecretsRequest {
        if_rev: cached.as_ref().map(|c| c.rev.clone()),
        project: query.project,
        env: query.env,
    };
    let (session, first) = join(platform.session_get(), platform.list_secrets(&read)).await;
    if let Err(error) = &first
        && cannot_tell(error)
    {
        checked(session, SECRETS_LIST_ROUTE.needs)?;
        return Err(absent(&SECRETS_LIST));
    }
    read.if_rev = None;
    conclude(
        &parts,
        (&SECRETS_LIST_ROUTE, &SECRETS_LIST),
        FirstRound {
            cached,
            session,
            first,
        },
        || platform.list_secrets(&read),
        |list| {
            Ok(SecretList {
                items: list.items.into_iter().map(entry).collect(),
            })
        },
    )
    .await
}

/// Whether nobody there answers `secrets.list`; see the module's text for
/// `invalid`.
const fn cannot_tell(error: &PlatformError) -> bool {
    matches!(
        error,
        PlatformError::Absent
            | PlatformError::Denied(_)
            | PlatformError::Refused {
                code: wire::ErrorCode::Invalid,
                ..
            }
    )
}

fn entry(value: wire_secrets::SecretEntry) -> SecretEntry {
    SecretEntry {
        name: value.name,
        reason: value.reason,
        version: value.version,
        set_at: value.set_at.map(Into::into),
    }
}

/// `app.toml` does not ask for the capability.
fn off() -> ApiError {
    ApiError::not_found().with_cause("secrets.off")
}

/// The capability is not there for this portal, so nothing happened.
fn absent(op: &'static OpSpec) -> ApiError {
    ApiError::new(ErrorCode::Unavailable, "unavailable")
        .with_status(StatusCode::NOT_IMPLEMENTED)
        .with_cause("secrets.absent")
        .with_op(op)
}

async fn take<H: Host + Ambient>(
    host: &Arc<H>,
    request: Request<Body>,
) -> Result<Response, ApiError> {
    if !host.asks_for(Capability::Secrets) {
        return Err(off());
    }
    let (parts, body) = request.into_parts();
    let request = parse(body).await?;
    let platform = platform(host, &parts);
    checked(platform.session_get().await, SECRETS_SET_ROUTE.needs).map_err(unchecked)?;
    let set = platform
        .set_secret(&request)
        .await
        .map_err(|error| refused(&error))?;
    Ok(answer(
        &SecretSet {
            version: set.version,
        },
        None,
    ))
}

/// The request's body, checked; no refusal quotes any of it.
async fn parse(body: Body) -> Result<SetSecretRequest, ApiError> {
    let bytes = to_bytes(body, MAX_BODY_BYTES)
        .await
        .map_err(|_unread| ApiError::too_large())?;
    let request: SecretSetRequest = serde_json::from_slice(&bytes).map_err(|_unparsed| {
        invalid(
            "body",
            "JSON with project, env, name, version and value",
            "body",
        )
    })?;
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
    Ok(SetSecretRequest {
        project: request.project,
        env: request.env,
        name: request.name,
        version: request.version,
        value: request.value,
    })
}

/// A failed check of the session, before the value went anywhere. What says
/// so by itself keeps its status; a `5xx` would read as an unknown outcome.
fn unchecked(error: ApiError) -> ApiError {
    match error.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => error,
        _ => error.with_status(StatusCode::FAILED_DEPENDENCY),
    }
}

/// A failed `secrets.set`. `501` when nobody got the value because the
/// capability is not there for this portal: the one `unavailable` that says
/// what happened to it.
fn refused(error: &PlatformError) -> ApiError {
    match error {
        PlatformError::Absent | PlatformError::Denied(_) => absent(&SECRETS_SET),
        PlatformError::Timeout
        | PlatformError::Unavailable(_)
        | PlatformError::Malformed(_)
        | PlatformError::Refused { .. } => failed(&SECRETS_SET, error),
    }
}
