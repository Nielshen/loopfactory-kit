//! `POST /api/v1/secrets`: sets one value of an app's own secret.
//!
//! The value goes in and never comes out: it is in no answer, no log line
//! and no error text, and the server keeps it nowhere. A body that does not
//! parse is refused without the parser's text, which quotes what stood
//! there.
//!
//! The route exists only while `app.toml` asks for the capability
//! `secrets` ([`Ambient::asks_for`]): without it every request is `404`
//! before any call, and the session lists no feature `secrets`
//! ([`super::session`]).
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
//! `409` names no version and no time, and no op of the protocol tells the
//! version that is set now: a console knows it only from an earlier `200`.
//!
//! The route is in [`SECRETS_ROUTES`], not in `READ_ROUTES`, for the
//! reasons Offen's are not; the browser's route map lists `secrets.set` as
//! pending.

use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::State;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use axum::routing::post;
use garde::Validate;
use portal_api::{ErrorCode, SecretSet, SecretSetRequest};

use super::super::error::ApiError;
use super::offen::invalid;
use super::{RouteSpec, answer, checked, failed, platform, respond};
use crate::kit::Host;
use crate::platform::secrets::SetSecretRequest;
use crate::platform::wire::{Capability, IDENTITY_SESSION_GET, SECRETS_SET};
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

/// The routes of this module.
pub const SECRETS_ROUTES: [RouteSpec; 1] = [SECRETS_SET_ROUTE];

/// The routes as a router.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new().route(SECRETS_SET_ROUTE.path, post(set::<H>))
}

/// `POST /api/v1/secrets`.
pub async fn set<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    respond(take(&host, request).await)
}

async fn take<H: Host + Ambient>(
    host: &Arc<H>,
    request: Request<Body>,
) -> Result<Response, ApiError> {
    if !host.asks_for(Capability::Secrets) {
        return Err(ApiError::not_found().with_cause("secrets.off"));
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
        PlatformError::Absent | PlatformError::Denied(_) => {
            ApiError::new(ErrorCode::Unavailable, "unavailable")
                .with_status(StatusCode::NOT_IMPLEMENTED)
                .with_cause("secrets.absent")
                .with_op(&SECRETS_SET)
        }
        PlatformError::Timeout
        | PlatformError::Unavailable(_)
        | PlatformError::Malformed(_)
        | PlatformError::Refused { .. } => failed(&SECRETS_SET, error),
    }
}
