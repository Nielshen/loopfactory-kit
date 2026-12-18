//! Sign-in and sign-out: the component carries ids between the browser's
//! cookies and the `identity` capability, which runs the OIDC flow with
//! the provider (state, nonce, PKCE, the `redirect_uri` from platform
//! config) and is the authority on the session.
//!
//! | Route | Does | Answers |
//! |---|---|---|
//! | `GET /auth/login?return_to=<path>` | `identity.login.begin` with the place to come back to | `303` to the provider's authorize URL; sets `__Host-lf_login` |
//! | `GET /auth/callback?code&state` | `identity.login.complete` with the login cookie's id | `303` to the `returnTo` that `identity` kept; sets `__Host-lf_session`; always deletes `__Host-lf_login` |
//! | `POST /auth/logout` | `identity.logout` | `200` with [`LogoutAnswer`]; deletes `__Host-lf_session`; `Clear-Site-Data: "cache", "storage"` |
//!
//! `return_to` is a path on this origin and nothing else: see
//! [`return_to`]. Anything else becomes `/`, at the start and again
//! before the redirect at the end. Every call these routes make is
//! user-initiated (`Lf-User-Initiated: 1`): a person clicked. The CSRF
//! rules of each route are in [`crate::http::csrf`]. Every answer is
//! `no-store`.
//!
//! A failed sign-in answers with the error envelope and the request id.
//! Logout reports a failure of `identity` as such and keeps the cookie, so
//! the person can try again: a session is never reported as ended unless
//! it is.

use std::sync::Arc;

use axum::Router;
use axum::extract::{Extension, State};
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE, LOCATION};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use portal_api::{ErrorCode, LogoutAnswer};

use crate::Ambient;
use crate::http::error::ApiError;
use crate::http::request_id::RequestId;
use crate::http::session::{
    clear_login_cookie, clear_session_cookie, login_cookie, login_id, session_cookie,
    session_handle, set_cookie,
};
use crate::http::static_files::{CACHE_NO_STORE, decode_path, is_api, percent_decode};
use crate::kit::Host;
use crate::platform::identity::{LoginBeginRequest, LoginCompleteRequest};
use crate::platform::wire::{self, is_return_to, is_token};
use crate::platform::{Budget, Caller, Identity, Platform, PlatformError};

/// What the logout answer clears in the browser besides the cookie. Not
/// `"cookies"`: that would clear every cookie of the registrable domain,
/// other apps' too.
pub const CLEAR_SITE_DATA: &str = "\"cache\", \"storage\"";

/// Where a sign-in lands when no usable `return_to` was given.
pub const HOME: &str = "/";

/// The auth routes. `GET` only where it says `GET`: axum would serve a
/// `HEAD` through the `GET` handler, and a `HEAD` must never start or
/// complete a sign-in.
pub fn routes<H: Host + Ambient>() -> Router<Arc<H>> {
    Router::new()
        .route("/auth/login", get(login::<H>).head(get_only))
        .route("/auth/callback", get(callback::<H>).head(get_only))
        .route("/auth/logout", post(logout::<H>))
}

async fn get_only() -> Response {
    let mut response = ApiError::for_status(StatusCode::METHOD_NOT_ALLOWED).into_response();
    response
        .headers_mut()
        .insert(ALLOW, HeaderValue::from_static("GET"));
    response
}

/// `GET /auth/login?return_to=<path>`.
async fn login<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Extension(request_id): Extension<RequestId>,
    uri: Uri,
) -> Response {
    let return_to = return_to(query_param(uri.query(), "return_to").as_deref());
    let identity = platform(&host, &request_id, None);
    let mut response = match identity.login_begin(&LoginBeginRequest { return_to }).await {
        Err(error) => refused(&error, "auth.login-begin"),
        Ok(begin) => match (
            login_cookie(&begin.login_id),
            HeaderValue::from_str(&begin.authorize_url),
        ) {
            (Some(cookie), Ok(location)) => {
                let mut response = see_other(location);
                set_cookie(response.headers_mut(), cookie);
                response
            }
            _ => malformed("auth.login-begin.reply"),
        },
    };
    no_store(&mut response);
    response
}

/// `GET /auth/callback?code&state`. Deletes the login cookie whatever
/// happens: a login id is used once.
async fn callback<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Extension(request_id): Extension<RequestId>,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let mut response = complete(&host, &request_id, uri.query(), &headers).await;
    set_cookie(response.headers_mut(), clear_login_cookie());
    no_store(&mut response);
    response
}

async fn complete<H: Host + Ambient>(
    host: &Arc<H>,
    request_id: &RequestId,
    query: Option<&str>,
    headers: &HeaderMap,
) -> Response {
    let Some(login_id) = login_id(headers) else {
        return unauthenticated("auth.callback.no-login-cookie");
    };
    // The provider sends `error` instead of a code when the person
    // cancelled or was refused.
    if query_has(query, "error") {
        return unauthenticated("auth.callback.provider-error");
    }
    let (Some(code), Some(state)) = (query_param(query, "code"), query_param(query, "state"))
    else {
        return invalid("auth.callback.query");
    };
    if !is_token(&code, 2048) || !is_token(&state, 2048) {
        return invalid("auth.callback.query");
    }
    let identity = platform(host, request_id, None);
    let request = LoginCompleteRequest {
        login_id,
        code,
        state,
    };
    match identity.login_complete(&request).await {
        Err(error) => refused(&error, "auth.login-complete"),
        Ok(done) => {
            let target = return_to(Some(&done.return_to));
            match (session_cookie(&done.handle), HeaderValue::from_str(&target)) {
                (Some(cookie), Ok(location)) => {
                    let mut response = see_other(location);
                    set_cookie(response.headers_mut(), cookie);
                    response
                }
                _ => malformed("auth.login-complete.reply"),
            }
        }
    }
}

/// `POST /auth/logout`. Without a session (no cookie, a malformed one, or
/// one `identity` no longer knows) the browser is signed out already, and
/// the answer is the same as for a real logout.
async fn logout<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
) -> Response {
    let answer = match session_handle(&headers) {
        None => LogoutAnswer::default(),
        Some(handle) => match platform(&host, &request_id, Some(handle)).logout().await {
            Ok(done) => LogoutAnswer {
                end_session_url: done.end_session_url,
            },
            Err(error) if error.code() == wire::ErrorCode::Unauthenticated => {
                LogoutAnswer::default()
            }
            Err(error) => {
                let mut response = refused(&error, "auth.logout");
                no_store(&mut response);
                return response;
            }
        },
    };
    let mut response = match serde_json::to_vec(&answer) {
        Ok(body) => ([(CONTENT_TYPE, "application/json")], body).into_response(),
        Err(_) => ApiError::internal()
            .with_cause("auth.logout.answer")
            .into_response(),
    };
    let headers = response.headers_mut();
    set_cookie(headers, clear_session_cookie());
    headers.insert(
        HeaderName::from_static("clear-site-data"),
        HeaderValue::from_static(CLEAR_SITE_DATA),
    );
    no_store(&mut response);
    response
}

/// Where to send the browser after the sign-in: `candidate` if it is a
/// safe place on this origin, else [`HOME`].
///
/// Safe means: what `identity` accepts (a path that starts with exactly
/// one `/`, not `/\`, of printable ASCII without space, at most 2048
/// bytes), no `\` anywhere (browsers read it as `/`), a path part that
/// decodes once to clean segments (no `.` or `..`, no encoded `/`, `\` or
/// control character), and not under `/auth` or `/api`, so a sign-in
/// never lands on a sign-in or on JSON. A browser resolves such a value
/// against this origin only: it has no scheme and no authority.
pub fn return_to(candidate: Option<&str>) -> String {
    candidate
        .filter(|path| is_safe_return_to(path))
        .map_or_else(|| HOME.to_string(), str::to_string)
}

fn is_safe_return_to(value: &str) -> bool {
    if !is_return_to(value) || value.contains('\\') {
        return false;
    }
    let path = value.split(['?', '#']).next().unwrap_or_default();
    decode_path(path)
        .is_some_and(|path| !is_api(&path) && path != "/auth" && !path.starts_with("/auth/"))
}

/// The value of query parameter `name`, decoded once
/// (`application/x-www-form-urlencoded`). `None` when it is absent, sent
/// twice, or does not decode to UTF-8 text.
pub fn query_param(query: Option<&str>, name: &str) -> Option<String> {
    let mut found = None;
    for pair in query.unwrap_or_default().split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if decode_component(key).as_deref() != Some(name) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some(decode_component(value)?);
    }
    found
}

/// Whether parameter `name` is in the query at all, however often.
fn query_has(query: Option<&str>, name: &str) -> bool {
    query.unwrap_or_default().split('&').any(|pair| {
        let key = pair.split_once('=').map_or(pair, |(key, _)| key);
        decode_component(key).as_deref() == Some(name)
    })
}

fn decode_component(raw: &str) -> Option<String> {
    percent_decode(&raw.replace('+', " "))
}

/// The capability clients of one auth request: user-initiated, with the
/// handler's budget.
fn platform<H: Host + Ambient>(
    host: &Arc<H>,
    request_id: &RequestId,
    session: Option<String>,
) -> Platform<H> {
    let caller = Caller {
        session,
        request_id: request_id.as_str().to_string(),
        user_initiated: true,
    };
    let budget = Budget::handler(Ambient::monotonic_ns(&**host));
    Platform::new(Arc::clone(host), caller, budget)
}

fn see_other(location: HeaderValue) -> Response {
    let mut response = StatusCode::SEE_OTHER.into_response();
    response.headers_mut().insert(LOCATION, location);
    response
}

fn no_store(response: &mut Response) {
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static(CACHE_NO_STORE));
}

fn refused(error: &PlatformError, cause: &'static str) -> Response {
    ApiError::from(error).with_cause(cause).into_response()
}

fn malformed(cause: &'static str) -> Response {
    ApiError::new(ErrorCode::Unavailable, "unavailable")
        .with_status(StatusCode::BAD_GATEWAY)
        .with_cause(cause)
        .into_response()
}

fn unauthenticated(cause: &'static str) -> Response {
    ApiError::new(ErrorCode::Unauthenticated, "sign-in failed")
        .with_cause(cause)
        .into_response()
}

fn invalid(cause: &'static str) -> Response {
    ApiError::new(ErrorCode::Invalid, "invalid request")
        .with_cause(cause)
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_params_decode_once_and_appear_once() {
        let q = Some("return_to=%2Fchat%2Foffen%3Fx%3D1&a=b+c");
        assert_eq!(
            query_param(q, "return_to").as_deref(),
            Some("/chat/offen?x=1")
        );
        assert_eq!(query_param(q, "a").as_deref(), Some("b c"));
        assert_eq!(query_param(q, "missing"), None);
        assert_eq!(query_param(Some("code=a&code=b"), "code"), None);
        assert_eq!(query_param(Some("code=%zz"), "code"), None);
        assert_eq!(
            query_param(Some("code=%25252F"), "code").as_deref(),
            Some("%252F")
        );
        assert_eq!(query_param(Some("%63ode=x"), "code").as_deref(), Some("x"));
        assert_eq!(query_param(None, "code"), None);
        assert!(query_has(Some("error"), "error"));
        assert!(query_has(Some("a=1&error=x&error=y"), "error"));
        assert!(!query_has(Some("errors=1"), "error"));
    }

    #[test]
    fn return_to_keeps_only_paths_on_this_origin() {
        for good in [
            "/",
            "/chat/offen",
            "/projekte/shop?env=dev#top",
            "/a%20b",
            "/apis",
            "/authx",
        ] {
            assert_eq!(return_to(Some(good)), good, "{good}");
        }
        for bad in [
            "",
            "chat",
            "//evil.example",
            "/\\evil.example",
            "/a\\b",
            "https://evil.example/",
            "javascript:alert(1)",
            "/%2F%2Fevil.example",
            "/a/../b",
            "/a/%2e%2e/b",
            "/a b",
            "/a\tb",
            "/auth/login",
            "/auth",
            "/%61uth/logout",
            "/api/v1/session",
            "/api",
            "/ü",
        ] {
            assert_eq!(return_to(Some(bad)), HOME, "{bad:?}");
        }
        assert_eq!(return_to(None), HOME);
        assert_eq!(
            return_to(Some(&format!("/{}", "a".repeat(2047)))).len(),
            2048
        );
        assert_eq!(return_to(Some(&format!("/{}", "a".repeat(2048)))), HOME);
    }
}
