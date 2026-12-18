//! `GET /api/v1/glance`: Auf einen Blick, readable without a click.

use serde::{Deserialize, Serialize};

use crate::common::Health;
use crate::ids::{AlertId, ProjectId, Timestamp};
use crate::projects::AlertSeverity;

/// The organisation's apps, open alerts with the worst named, and today's
/// deploys.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Glance {
    /// Every project with its overall health, worst first.
    pub projects: Vec<ProjectHealth>,
    /// The projects counted by health.
    pub health: HealthCounts,
    pub alerts: GlanceAlerts,
    pub deploys: GlanceDeploys,
    pub tasks: GlanceTasks,
}

/// One project in the glance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ProjectHealth {
    pub id: ProjectId,
    pub name: String,
    pub health: Health,
    /// The environment that sets the health, when one is worse than ok.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
}

/// Projects by health.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct HealthCounts {
    pub ok: u32,
    pub warn: u32,
    pub bad: u32,
    pub off: u32,
    pub unknown: u32,
}

/// The alerts that are not resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct GlanceAlerts {
    /// Pending or firing.
    pub open: u32,
    /// The worst by severity, then the oldest; absent when none is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worst: Option<WorstAlert>,
}

/// The alert the glance names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct WorstAlert {
    pub id: AlertId,
    pub title: String,
    pub severity: AlertSeverity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
    pub since: Timestamp,
}

/// Deploys since midnight in the organisation's time zone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct GlanceDeploys {
    pub today: u32,
    pub failed: u32,
}

/// Owner tasks that are due.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct GlanceTasks {
    pub due: u32,
    pub overdue: u32,
}
