//! M3: writes to the platform go through its confirm page.
//!
//! `POST /api/v1/intents` records one and answers the confirm URL;
//! `GET /api/v1/intents/{id}` tells its state. Reserved: no route serves
//! them yet.

use std::collections::BTreeMap;

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::ids::{IntentId, Timestamp};
use crate::validate;

/// The body of `POST /api/v1/intents`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntentCreateRequest {
    /// A kebab-case action, such as `promote`; the component passes it to
    /// the capability that owns it.
    #[garde(custom(validate::kebab))]
    pub action: String,
    /// camelCase names. Text values only: a subset of the protocol, which
    /// also takes numbers and booleans, so the shape needs no untagged
    /// union; the capability parses what it needs.
    #[garde(custom(validate::params))]
    pub params: BTreeMap<String, String>,
}

/// A recorded intent: the console navigates the top window to
/// `confirmUrl`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct IntentCreated {
    pub id: IntentId,
    pub confirm_url: String,
    pub expires_at: Timestamp,
}

/// Where an intent stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum IntentState {
    Pending,
    Confirmed,
    Expired,
    Failed,
}

/// The answer of `GET /api/v1/intents/{id}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct IntentStatus {
    pub id: IntentId,
    pub state: IntentState,
}
