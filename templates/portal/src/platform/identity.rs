//! `identity`: sign-in, the caller's session and sign-out. The authority
//! on who the caller is; the component only carries the handle between
//! the cookie and the `Lf-Session` header.

use std::future::Future;

use serde::{Deserialize, Serialize};

use super::wire::{
    Check, Empty, IDENTITY_LOGIN_BEGIN, IDENTITY_LOGIN_COMPLETE, IDENTITY_LOGOUT,
    IDENTITY_SESSION_GET, Problem, Timestamp, is_handle, is_https, is_return_to, is_token, require,
};
use super::{Clock, Platform, PlatformError};
use crate::kit::Host;

/// The `identity` capability, in the kit's `Send` shape.
pub trait Identity: Send + Sync + 'static {
    /// Starts a sign-in; answers Zitadel's authorize URL and a login id
    /// for the short login cookie.
    fn login_begin(
        &self,
        request: &LoginBeginRequest,
    ) -> impl Future<Output = Result<LoginBegin, PlatformError>> + Send;

    /// Completes a sign-in from the callback; answers the session handle.
    fn login_complete(
        &self,
        request: &LoginCompleteRequest,
    ) -> impl Future<Output = Result<LoginComplete, PlatformError>> + Send;

    /// The caller's session. Extends its idle time only when the call is
    /// user-initiated.
    fn session_get(&self) -> impl Future<Output = Result<Session, PlatformError>> + Send;

    /// Ends the session and the Zitadel session.
    fn logout(&self) -> impl Future<Output = Result<Logout, PlatformError>> + Send;
}

impl<H: Host + Clock> Identity for Platform<H> {
    async fn login_begin(&self, request: &LoginBeginRequest) -> Result<LoginBegin, PlatformError> {
        self.act(&IDENTITY_LOGIN_BEGIN, request).await
    }

    async fn login_complete(
        &self,
        request: &LoginCompleteRequest,
    ) -> Result<LoginComplete, PlatformError> {
        self.act(&IDENTITY_LOGIN_COMPLETE, request).await
    }

    async fn session_get(&self) -> Result<Session, PlatformError> {
        self.act(&IDENTITY_SESSION_GET, &Empty {}).await
    }

    async fn logout(&self) -> Result<Logout, PlatformError> {
        self.act(&IDENTITY_LOGOUT, &Empty {}).await
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct LoginBeginRequest {
    /// Where the user lands after sign-in: a path starting with one `/`.
    pub return_to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct LoginBegin {
    /// Goes into the short login cookie; nothing else is in it.
    pub login_id: String,
    /// Zitadel's authorize URL with state, nonce and PKCE challenge.
    pub authorize_url: String,
    pub expires_at: Timestamp,
}

impl Check for LoginBegin {
    fn check(&self) -> Result<(), Problem> {
        require(is_token(&self.login_id, 512), "loginId")?;
        require(is_https(&self.authorize_url), "authorizeUrl")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct LoginCompleteRequest {
    /// From the login cookie.
    pub login_id: String,
    /// From the callback's query.
    pub code: String,
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct LoginComplete {
    /// The opaque session handle for the session cookie. Never logged.
    pub handle: String,
    /// The `returnTo` of `login.begin`.
    pub return_to: String,
    pub expires_at: Timestamp,
    pub idle_expires_at: Timestamp,
}

impl Check for LoginComplete {
    fn check(&self) -> Result<(), Problem> {
        require(is_handle(&self.handle), "handle")?;
        require(is_return_to(&self.return_to), "returnTo")
    }
}

/// Project roles in a customer organisation, plus `platform-admin`, a role
/// in the platform's own organisation only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum Role {
    Owner,
    Admin,
    Entwickler,
    Lesen,
    PlatformAdmin,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct SessionUser {
    pub id: String,
    pub name: String,
    pub login_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Organisation {
    pub id: String,
    pub name: String,
}

/// The longest and shortest poll interval the platform may ask for.
const POLL_MS: std::ops::RangeInclusive<u32> = 1000..=3_600_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Session {
    pub user: SessionUser,
    pub organisation: Organisation,
    pub roles: Vec<Role>,
    /// Screens that have a source for this app; a screen not listed is
    /// hidden.
    pub features: Vec<String>,
    /// Every op and console action the roles allow, in the permission
    /// table's order.
    pub permissions: Vec<String>,
    pub authenticated_at: Timestamp,
    pub expires_at: Timestamp,
    pub idle_expires_at: Timestamp,
    /// The poll interval the platform asks for; it may raise it under load.
    pub poll_ms: u32,
}

impl Check for Session {
    fn check(&self) -> Result<(), Problem> {
        require(POLL_MS.contains(&self.poll_ms), "pollMs")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Logout {
    /// Where to send the browser to end the Zitadel session too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_session_url: Option<String>,
}

impl Check for Logout {
    fn check(&self) -> Result<(), Problem> {
        require(
            self.end_session_url.as_deref().is_none_or(is_https),
            "endSessionUrl",
        )
    }
}
