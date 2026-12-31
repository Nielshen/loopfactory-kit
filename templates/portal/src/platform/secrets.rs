//! `secrets`: sets a value of an app's own secret, and says which are set.
//! A value goes in and never comes out.
//!
//! This server passes the value on and keeps it nowhere: [`SetSecretRequest`]
//! does not show it through `{:?}`, and a failure carries no text of the
//! reply, whatever a capability wrote there. The call is sent once. After a
//! timeout, or when the capability is unavailable, the value may be set.

use std::fmt;
use std::future::Future;

use serde::{Deserialize, Serialize};

use super::wire::{Check, Problem, Read, SECRETS_LIST, SECRETS_SET, Timestamp, check_all, require};
use super::{Clock, Platform, PlatformError};
use crate::kit::Host;

/// The `secrets` capability, in the kit's `Send` shape.
pub trait Secrets: Send + Sync + 'static {
    /// Sets one value in place of the version the request names;
    /// `conflict` when somebody else set it since.
    fn set_secret(
        &self,
        request: &SetSecretRequest,
    ) -> impl Future<Output = Result<SetSecret, PlatformError>> + Send;

    /// The secrets that one app's running release asks for, and which of
    /// them are set; never a value.
    fn list_secrets(
        &self,
        request: &ListSecretsRequest,
    ) -> impl Future<Output = Result<Read<SecretList>, PlatformError>> + Send;
}

impl<H: Host + Clock> Secrets for Platform<H> {
    async fn set_secret(&self, request: &SetSecretRequest) -> Result<SetSecret, PlatformError> {
        self.act(&SECRETS_SET, request).await.map_err(without_text)
    }

    async fn list_secrets(
        &self,
        request: &ListSecretsRequest,
    ) -> Result<Read<SecretList>, PlatformError> {
        self.read(&SECRETS_LIST, request).await
    }
}

/// The same failure without what the reply said: a broken reply or a
/// careless message could hold the value, and these strings are for logs.
fn without_text(error: PlatformError) -> PlatformError {
    match error {
        PlatformError::Malformed(_) => {
            PlatformError::Malformed("secrets.set: the reply breaks the protocol".to_owned())
        }
        PlatformError::Refused {
            code,
            retry_after_ms,
            ..
        } => PlatformError::Refused {
            code,
            message: "secrets.set".to_owned(),
            retry_after_ms,
        },
        PlatformError::Timeout
        | PlatformError::Absent
        | PlatformError::Unavailable(_)
        | PlatformError::Denied(_) => error,
    }
}

/// Reading one from JSON fails with a text that quotes what stood there, so
/// whoever does that drops the text.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct SetSecretRequest {
    pub project: String,
    pub env: String,
    pub name: String,
    /// The version the value replaces; 0 for one never set.
    pub version: u32,
    pub value: String,
}

/// The value never reaches a log, not even through `{:?}`.
impl fmt::Debug for SetSecretRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SetSecretRequest")
            .field("project", &self.project)
            .field("env", &self.env)
            .field("name", &self.name)
            .field("version", &self.version)
            .field("value", &"…")
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct SetSecret {
    /// The version the value has now.
    pub version: u32,
}

impl Check for SetSecret {
    fn check(&self) -> Result<(), Problem> {
        require(self.version >= 1, "version")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct ListSecretsRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    pub project: String,
    pub env: String,
}

/// One secret that the running release asks for. A field the protocol does
/// not know is dropped here and reaches no browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct SecretEntry {
    pub name: String,
    pub reason: String,
    /// The version the next value replaces; 0 for one never set.
    pub version: u32,
    /// Since when this version is set; absent when there is no value now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_at: Option<Timestamp>,
}

impl Check for SecretEntry {
    fn check(&self) -> Result<(), Problem> {
        require(!self.name.is_empty(), "name")?;
        require(!self.reason.trim().is_empty(), "reason")?;
        require(self.version >= 1 || self.set_at.is_none(), "setAt")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct SecretList {
    pub items: Vec<SecretEntry>,
}

impl Check for SecretList {
    fn check(&self) -> Result<(), Problem> {
        check_all("items", &self.items)
    }
}
