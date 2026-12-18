// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { AlertId } from "./AlertId";
import type { AlertSeverity } from "./AlertSeverity";
import type { ProjectId } from "./ProjectId";
import type { Timestamp } from "./Timestamp";

/**
 * The alert the glance names.
 */
export type WorstAlert = { id: AlertId, title: string, severity: AlertSeverity, project?: ProjectId, env?: string, since: Timestamp, };
