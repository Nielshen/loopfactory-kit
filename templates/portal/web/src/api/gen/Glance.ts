// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { GlanceAlerts } from "./GlanceAlerts";
import type { GlanceDeploys } from "./GlanceDeploys";
import type { GlanceTasks } from "./GlanceTasks";
import type { HealthCounts } from "./HealthCounts";
import type { ProjectHealth } from "./ProjectHealth";

/**
 * The organisation's apps, open alerts with the worst named, and today's
 * deploys.
 */
export type Glance = { 
/**
 * Every project with its overall health, worst first.
 */
projects: Array<ProjectHealth>, 
/**
 * The projects counted by health.
 */
health: HealthCounts, alerts: GlanceAlerts, deploys: GlanceDeploys, tasks: GlanceTasks, };
