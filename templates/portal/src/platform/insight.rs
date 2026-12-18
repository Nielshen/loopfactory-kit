//! `insight`: the named monitoring panels, alerts, owner tasks and health.
//! Every op is a read: it takes `ifRev` and answers a `rev`. There is no
//! free query: the capability builds every backend query with the tenant.

use std::future::Future;

use serde::{Deserialize, Serialize};

use super::wire::{
    Check, Health, INSIGHT_ALERTS, INSIGHT_HEALTH, INSIGHT_MONITORING, INSIGHT_TASKS, Link,
    Problem, Read, ReadRequest, Timestamp, check_all, require,
};
use super::{Clock, Platform, PlatformError};
use crate::kit::Host;

/// The `insight` capability, in the kit's `Send` shape.
pub trait Insight: Send + Sync + 'static {
    /// The named panels of one environment over a range, with its open
    /// alerts.
    fn monitoring(
        &self,
        request: &MonitoringRequest,
    ) -> impl Future<Output = Result<Read<Monitoring>, PlatformError>> + Send;

    /// Alerts that are pending or firing, and those resolved in the last
    /// 24 hours.
    fn alerts(
        &self,
        request: &AlertsRequest,
    ) -> impl Future<Output = Result<Read<Alerts>, PlatformError>> + Send;

    /// Owner tasks that are due; never a secret value.
    fn tasks(
        &self,
        request: &ReadRequest,
    ) -> impl Future<Output = Result<Read<Tasks>, PlatformError>> + Send;

    /// Health per project and environment.
    fn health(
        &self,
        request: &HealthRequest,
    ) -> impl Future<Output = Result<Read<HealthReport>, PlatformError>> + Send;
}

impl<H: Host + Clock> Insight for Platform<H> {
    async fn monitoring(
        &self,
        request: &MonitoringRequest,
    ) -> Result<Read<Monitoring>, PlatformError> {
        self.read(&INSIGHT_MONITORING, request).await
    }

    async fn alerts(&self, request: &AlertsRequest) -> Result<Read<Alerts>, PlatformError> {
        self.read(&INSIGHT_ALERTS, request).await
    }

    async fn tasks(&self, request: &ReadRequest) -> Result<Read<Tasks>, PlatformError> {
        self.read(&INSIGHT_TASKS, request).await
    }

    async fn health(&self, request: &HealthRequest) -> Result<Read<HealthReport>, PlatformError> {
        self.read(&INSIGHT_HEALTH, request).await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum MonitoringRange {
    #[serde(rename = "1h")]
    Hour,
    #[serde(rename = "24h")]
    Day,
    #[serde(rename = "7d")]
    Week,
}

/// The named panels; there is no free query.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum PanelName {
    HttpRate,
    #[serde(rename = "http_5xx_rate")]
    Http5xxRate,
    HttpP95,
    HostMemory,
}

/// `per-second` for rates, `ratio` from 0 to 1, `seconds`, `bytes`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum PanelUnit {
    PerSecond,
    Ratio,
    Seconds,
    Bytes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct MonitoringRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    pub project: String,
    pub env: String,
    pub range: MonitoringRange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Panel {
    pub name: PanelName,
    pub unit: PanelUnit,
    /// The time of `values[0]`.
    pub start: Timestamp,
    pub step_seconds: u32,
    /// One value per step, oldest first; `None` where there is no data.
    pub values: Vec<Option<f64>>,
}

impl Check for Panel {
    fn check(&self) -> Result<(), Problem> {
        require(self.step_seconds >= 1, "stepSeconds")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Monitoring {
    pub panels: Vec<Panel>,
    /// The alerts of this project and environment that are not resolved.
    pub alerts: Vec<Alert>,
}

impl Check for Monitoring {
    fn check(&self) -> Result<(), Problem> {
        check_all("panels", &self.panels)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum AlertSeverity {
    Info,
    Warn,
    Bad,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum AlertState {
    Pending,
    Firing,
    Resolved,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Alert {
    pub id: String,
    /// The alert rule's name.
    pub rule: String,
    pub severity: AlertSeverity,
    pub state: AlertState,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
    pub since: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<Timestamp>,
    /// Silenced on the platform: somebody holds it.
    pub silenced: bool,
    /// The panel that shows what fired.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panel: Option<PanelName>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct AlertsRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    /// One project; all projects without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Alerts {
    pub items: Vec<Alert>,
}

impl Check for Alerts {
    fn check(&self) -> Result<(), Problem> {
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(
    clippy::enum_variant_names,
    reason = "the variants serialise to the protocol's task kinds, `secret-rotation-due` and the others"
)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum TaskKind {
    SecretRotationDue,
    SecretRotationOverdue,
    SecretExceptionRecheck,
}

/// An owner task, such as a secret to rotate by hand. Never holds a
/// secret value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Task {
    pub id: String,
    pub kind: TaskKind,
    pub title: String,
    /// What to do, in order.
    pub steps: Vec<String>,
    pub due: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// The vendor's page where the step is done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
}

impl Check for Task {
    fn check(&self) -> Result<(), Problem> {
        self.link
            .as_ref()
            .map_or(Ok(()), Check::check)
            .map_err(|p| Problem(format!("link.{}", p.0)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Tasks {
    pub items: Vec<Task>,
}

impl Check for Tasks {
    fn check(&self) -> Result<(), Problem> {
        check_all("items", &self.items)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct HealthRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    /// Only these projects; all projects without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct HealthEntry {
    pub project: String,
    pub env: String,
    pub health: Health,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<Timestamp>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct HealthReport {
    pub items: Vec<HealthEntry>,
}

impl Check for HealthReport {
    fn check(&self) -> Result<(), Problem> {
        Ok(())
    }
}
