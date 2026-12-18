//! The answers of the auth routes that a script reads. `GET /auth/login`
//! and `GET /auth/callback` are navigations and answer with redirects.

use serde::{Deserialize, Serialize};

/// `POST /auth/logout`: the session has ended. The browser goes to
/// `endSessionUrl` next, when there is one, to end the login provider's
/// session too.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct LogoutAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_session_url: Option<String>,
}
