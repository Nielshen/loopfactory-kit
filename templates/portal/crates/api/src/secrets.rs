//! An app's own secrets: a value goes in and never comes out, and a list
//! says which are set.

use std::fmt;

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::ids::Timestamp;
use crate::validate;

/// One value for a secret of an app's environment. The answer holds its
/// version and never the value.
///
/// Reading one from JSON fails with a text that quotes what stood there,
/// so whoever does that drops the text.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecretSetRequest {
    /// The app: lowercase letters, digits and `-`, a letter first, at most
    /// 32 characters.
    #[garde(custom(validate::app_name))]
    pub project: String,
    #[garde(custom(validate::env))]
    pub env: String,
    /// The secret's name, by the app's rule.
    #[garde(custom(validate::app_name))]
    pub name: String,
    /// The version the value replaces; 0 for one never set. `conflict`
    /// when another one is set now.
    #[garde(skip)]
    pub version: u32,
    /// Text of at most 32 KiB.
    #[garde(custom(validate::secret_value))]
    pub value: String,
}

/// The value never reaches a log, not even through `{:?}`.
impl fmt::Debug for SecretSetRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretSetRequest")
            .field("project", &self.project)
            .field("env", &self.env)
            .field("name", &self.name)
            .field("version", &self.version)
            .field("value", &"…")
            .finish()
    }
}

/// The answer to a value that was set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SecretSet {
    /// The version the value has now: what the next one replaces.
    pub version: u32,
}

/// The query of `GET /api/v1/secrets`: one app in one environment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecretsQuery {
    #[garde(custom(validate::app_name))]
    pub project: String,
    #[garde(custom(validate::env))]
    pub env: String,
}

/// One secret that the running release asks for. It says nothing of the
/// value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct SecretEntry {
    /// The secret's name in the app's `app.toml`.
    pub name: String,
    /// Why the app needs it, as its `app.toml` says.
    pub reason: String,
    /// The version the next value replaces; 0 for one never set.
    pub version: u32,
    /// Since when this version is set; absent when there is no value now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_at: Option<Timestamp>,
}

/// The secrets of one app in one environment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SecretList {
    pub items: Vec<SecretEntry>,
}
