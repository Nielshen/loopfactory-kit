//! Projects, their environments, monitoring and deploy history.
//!
//! `GET /api/v1/projects`, `/projects/{id}`,
//! `/projects/{id}/monitoring?env=&range=`,
//! `/projects/{id}/deployments?env=&after=&limit=`. The shapes follow the
//! `delivery` and `insight` replies of the console protocol, so the
//! server passes them through without inventing anything.

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::common::{ActorRef, Health, Link};
use crate::ids::{AlertId, Cursor, DeploymentId, ProjectId, Timestamp};
use crate::validate::{self, MAX_LIMIT};

/// An app of the customer, or the platform itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum ProjectKind {
    App,
    Platform,
}

/// Sandboxes end by themselves; dev and prod do not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum EnvironmentKind {
    Sandbox,
    Dev,
    Prod,
}

/// The organisation's projects with their environments.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ProjectList {
    pub items: Vec<Project>,
}

/// One project; also the answer of `/projects/{id}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: ProjectId,
    pub kind: ProjectKind,
    pub name: String,
    pub health: Health,
    /// In any order; screens order them Sandboxen, dev, prod.
    pub environments: Vec<Environment>,
    pub links: Vec<Link>,
}

/// One environment of a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    /// Unique within its project: `dev`, `prod`, or a sandbox's name.
    pub name: String,
    pub kind: EnvironmentKind,
    pub health: Health,
    pub status: WorkloadStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<Version>,
    /// Present exactly on a static website; `version` is then absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<Site>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deployed_at: Option<Timestamp>,
    /// Commits on dev that this environment does not run yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behind_dev: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// When a sandbox ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<Timestamp>,
}

/// What runs in an environment: the image and the commit it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Version {
    /// `sha256:` and 64 hex digits.
    pub digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// The change's title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Branch, or a release tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
}

/// What a static website serves: the files of one release. It has no image
/// and no replicas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub commit: String,
    /// The change's title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Branch, or a release tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
}

/// The workload's state, masked: never the cluster's own message text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct WorkloadStatus {
    /// It answers a request now, or, `asleep`, after a short start.
    pub ready: bool,
    /// A kebab-case reason code of an open list, such as `asleep`,
    /// `progressing` or `image-pull`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// The ranges monitoring offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub enum MonitoringRange {
    #[serde(rename = "1h")]
    OneHour,
    #[serde(rename = "24h")]
    OneDay,
    #[serde(rename = "7d")]
    SevenDays,
}

/// The query of `GET …/monitoring`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MonitoringQuery {
    #[garde(custom(validate::env))]
    pub env: String,
    #[garde(skip)]
    pub range: MonitoringRange,
}

/// The named panels of one environment over a range, with its open
/// alerts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Monitoring {
    pub panels: Vec<Panel>,
    pub alerts: Vec<Alert>,
}

/// The named panels; there is no free query. The names are the
/// protocol's, which are `snake_case`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum PanelName {
    HttpRate,
    #[serde(rename = "http_5xx_rate")]
    Http5xxRate,
    HttpP95,
    HostMemory,
}

/// `per-second` for rates, `ratio` from 0 to 1, `seconds`, `bytes`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum PanelUnit {
    PerSecond,
    Ratio,
    Seconds,
    Bytes,
}

/// One panel: a value per step, oldest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    pub name: PanelName,
    pub unit: PanelUnit,
    /// The time of `values[0]`.
    pub start: Timestamp,
    pub step_seconds: u32,
    /// `null` where there is no data: the one place `null` is on the wire.
    pub values: Vec<Option<f64>>,
}

/// How bad an alert is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum AlertSeverity {
    Info,
    Warn,
    Bad,
}

/// Where an alert stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum AlertState {
    Pending,
    Firing,
    Resolved,
}

/// An alert, as `insight` reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub id: AlertId,
    /// The alert rule's name.
    pub rule: String,
    pub severity: AlertSeverity,
    pub state: AlertState,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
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

/// The query of `GET …/deployments`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeploymentsQuery {
    /// One environment; all without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_env))]
    pub env: Option<String>,
    /// The `nextCursor` of the previous page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::cursor))]
    pub after: Option<Cursor>,
    /// 50 by default, 100 at most.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(range(min = 1, max = MAX_LIMIT))]
    pub limit: Option<u32>,
}

/// Deploy history, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct DeploymentPage {
    pub items: Vec<Deployment>,
    /// Absent on the last page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<Cursor>,
}

/// How a deployment ended, or that it still runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum DeploymentOutcome {
    Succeeded,
    Failed,
    Progressing,
    RolledBack,
}

/// One deployment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub id: DeploymentId,
    pub project: ProjectId,
    pub env: String,
    pub at: Timestamp,
    pub outcome: DeploymentOutcome,
    pub version: Version,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<ActorRef>,
}
