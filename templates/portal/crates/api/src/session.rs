//! `GET /api/v1/session`: the one call the shell waits for.

use serde::{Deserialize, Serialize};

use crate::common::Role;
use crate::ids::{Timestamp, UserId};

/// Who is signed in, what the console may show them, and how often to
/// poll.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user: User,
    pub organisation: Organisation,
    pub roles: Vec<Role>,
    /// Screens that have a source, such as `chat`, `offen`, `projects`,
    /// `monitoring`. A screen not listed is hidden.
    pub features: Vec<String>,
    /// Every op and console action the roles allow, as `permissions.v1.json`
    /// names them. For hiding only: the capability decides.
    pub permissions: Vec<String>,
    pub poll: PollHints,
    /// The component's build, as in the `Lf-Build` header.
    pub build: String,
    pub expires_at: Timestamp,
    pub idle_expires_at: Timestamp,
}

/// The person signed in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: UserId,
    pub name: String,
    /// Such as `mara@nordwerk.test`.
    pub login_name: String,
}

/// The customer organisation of the session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Organisation {
    pub id: String,
    pub name: String,
}

/// The pulse's cadence by tab state. The server may raise them under load,
/// and each pulse answer may raise them again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_field_names,
    reason = "the fields serialise to the wire's `focusedMs`, `visibleMs` and `hiddenMs`"
)]
pub struct PollHints {
    /// The tab is visible and focused.
    pub focused_ms: u32,
    /// The tab is visible, not focused.
    pub visible_ms: u32,
    /// The tab is hidden.
    pub hidden_ms: u32,
}
