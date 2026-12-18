//! The one CSRF middleware: Fetch Metadata's resource isolation policy
//! for `/api` and the auth routes, with `Origin` as the fallback, and a
//! custom header and a JSON body type on every write.
//!
//! It runs on every request, before the route, and decides by the
//! decoded path, so an unknown `/api` path is refused the same way as a
//! known one (a cross-site probe learns nothing about which routes
//! exist), and `/%61pi/…` is `/api/…`.
//!
//! | Path | Method | Needs |
//! |---|---|---|
//! | `/api`, `/api/*`, `/auth/logout` | any | `Sec-Fetch-Site: same-origin`; without that header, an `Origin` equal to the setting `origin` (a missing or `null` `Origin`, or no setting, is refused) |
//! | the same | not `GET` or `HEAD` | also `X-LF-CSRF: 1` and `Content-Type: application/json`, which a cross-site form cannot send and a cross-site `fetch` cannot send without a preflight the portal never answers |
//! | `/auth/login` | any | `Sec-Fetch-Site: same-origin` or `none` (typed or bookmarked); without it, the `Origin` rule |
//! | `/auth/callback` | any | a top-level navigation: `Sec-Fetch-Mode` `navigate` and `Sec-Fetch-Dest` `document` where sent. The only route a cross-site request may reach: the login provider redirects to it |
//! | anything else | any | nothing: the static UI may be linked from anywhere |
//!
//! Every refusal is `403 forbidden`, with a fixed message, and the log
//! line names the rule (`csrf.site`, `csrf.origin`, `csrf.header`,
//! `csrf.content-type`, `csrf.navigation`). A header that appears twice is
//! refused like a wrong one.

use axum::body::Body;
use axum::http::header::{AsHeaderName, CONTENT_TYPE, ORIGIN};
use axum::http::{HeaderMap, Method, Request};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use portal_api::ErrorCode;

use super::error::ApiError;
use super::static_files::{decode_path, is_api};
use crate::settings::Settings;

/// The custom header every write must carry, with the value `1`.
pub const CSRF_HEADER: &str = "x-lf-csrf";

/// The rule set a path falls under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Policy {
    /// `/api` and `/auth/logout`.
    SameOrigin,
    /// `/auth/login`.
    Login,
    /// `/auth/callback`.
    Callback,
    /// Everything else.
    Open,
}

/// Which rule a request broke; its name goes into the log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// `Sec-Fetch-Site` names another site.
    Site,
    /// `Origin` is not the portal's own.
    Origin,
    /// `X-LF-CSRF: 1` is missing.
    Header,
    /// The body is not `application/json`.
    ContentType,
    /// A navigation where only `fetch` belongs.
    Navigation,
}

impl Refusal {
    /// The log line's `cause`.
    pub fn cause(self) -> &'static str {
        match self {
            Self::Site => "csrf.site",
            Self::Origin => "csrf.origin",
            Self::Header => "csrf.header",
            Self::ContentType => "csrf.content-type",
            Self::Navigation => "csrf.navigation",
        }
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let message = match self {
            Self::Site | Self::Origin | Self::Navigation => "cross-site request refused",
            Self::Header | Self::ContentType => "X-LF-CSRF: 1 and application/json required",
        };
        ApiError::new(ErrorCode::Forbidden, message)
            .with_cause(self.cause())
            .into_response()
    }
}

/// The policy of a raw path. A path that does not decode is refused by
/// the frame before this runs; here it falls under [`Policy::Open`].
pub fn policy(raw_path: &str) -> Policy {
    let Some(path) = decode_path(raw_path) else {
        return Policy::Open;
    };
    match path.as_str() {
        "/auth/logout" => Policy::SameOrigin,
        "/auth/login" => Policy::Login,
        "/auth/callback" => Policy::Callback,
        path if is_api(path) => Policy::SameOrigin,
        _ => Policy::Open,
    }
}

/// The middleware: refuses a request that breaks its path's rules, before
/// the route runs.
pub async fn guard(request: Request<Body>, next: Next) -> Response {
    let origin = request
        .extensions()
        .get::<Settings>()
        .and_then(|settings| settings.origin.as_deref());
    let verdict = check(
        request.method(),
        request.uri().path(),
        request.headers(),
        origin,
    );
    match verdict {
        Ok(()) => next.run(request).await,
        Err(refusal) => refusal.into_response(),
    }
}

/// The rules of the table above; `origin` is the setting of that name.
pub fn check(
    method: &Method,
    raw_path: &str,
    headers: &HeaderMap,
    origin: Option<&str>,
) -> Result<(), Refusal> {
    match policy(raw_path) {
        Policy::Open => Ok(()),
        Policy::Callback => navigation(headers),
        Policy::Login => site(headers, &["same-origin", "none"], origin),
        Policy::SameOrigin => {
            site(headers, &["same-origin"], origin)?;
            if method == Method::GET || method == Method::HEAD {
                Ok(())
            } else {
                write(headers)
            }
        }
    }
}

/// The value of a header sent exactly once, as text; `Ok(None)` when it
/// is absent, `Err` when it is sent twice or is not visible ASCII.
fn single(headers: &HeaderMap, name: impl AsHeaderName) -> Result<Option<&str>, ()> {
    let mut values = headers.get_all(name).iter();
    match (values.next(), values.next()) {
        (None, _) => Ok(None),
        (Some(value), None) => value.to_str().map(Some).map_err(|_not_visible_ascii| ()),
        (Some(_), Some(_)) => Err(()),
    }
}

/// `Sec-Fetch-Site` within `allowed`; without it, the `Origin` rule.
fn site(headers: &HeaderMap, allowed: &[&str], origin: Option<&str>) -> Result<(), Refusal> {
    match single(headers, "sec-fetch-site") {
        Ok(Some(site)) if allowed.contains(&site) => Ok(()),
        Ok(Some(_)) | Err(()) => Err(Refusal::Site),
        Ok(None) => match (single(headers, ORIGIN), origin) {
            (Ok(Some(sent)), Some(own)) if sent == own => Ok(()),
            _ => Err(Refusal::Origin),
        },
    }
}

/// `X-LF-CSRF: 1` and a JSON body type, each exactly once.
fn write(headers: &HeaderMap) -> Result<(), Refusal> {
    if single(headers, CSRF_HEADER) != Ok(Some("1")) {
        return Err(Refusal::Header);
    }
    let json = single(headers, CONTENT_TYPE)
        .ok()
        .flatten()
        .is_some_and(|value| {
            let media = value.split(';').next().unwrap_or_default().trim();
            media.eq_ignore_ascii_case("application/json")
        });
    if json {
        Ok(())
    } else {
        Err(Refusal::ContentType)
    }
}

/// A top-level navigation, as far as the browser says.
fn navigation(headers: &HeaderMap) -> Result<(), Refusal> {
    let absent_or = |name: &str, want: &str| match single(headers, name) {
        Ok(None) => true,
        Ok(Some(value)) => value == want,
        Err(()) => false,
    };
    if absent_or("sec-fetch-mode", "navigate") && absent_or("sec-fetch-dest", "document") {
        Ok(())
    } else {
        Err(Refusal::Navigation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_policy_follows_the_decoded_path() {
        for (path, want) in [
            ("/api", Policy::SameOrigin),
            ("/api/v1/session", Policy::SameOrigin),
            ("/%61pi/v1/session", Policy::SameOrigin),
            ("/auth/logout", Policy::SameOrigin),
            ("/auth/%6cogout", Policy::SameOrigin),
            ("/auth/login", Policy::Login),
            ("/auth/callback", Policy::Callback),
            ("/apis", Policy::Open),
            ("/auth/login/", Policy::Open),
            ("/", Policy::Open),
            ("/chat/offen", Policy::Open),
        ] {
            assert_eq!(policy(path), want, "{path}");
        }
    }
}
