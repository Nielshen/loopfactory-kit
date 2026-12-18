// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { AlertId } from "./AlertId";
import type { AlertSeverity } from "./AlertSeverity";
import type { AlertState } from "./AlertState";
import type { PanelName } from "./PanelName";
import type { ProjectId } from "./ProjectId";
import type { Timestamp } from "./Timestamp";

/**
 * An alert, as `insight` reports it.
 */
export type Alert = { id: AlertId, 
/**
 * The alert rule's name.
 */
rule: string, severity: AlertSeverity, state: AlertState, title: string, summary?: string, project?: ProjectId, env?: string, since: Timestamp, resolvedAt?: Timestamp, 
/**
 * Silenced on the platform: somebody holds it.
 */
silenced: boolean, 
/**
 * The panel that shows what fired.
 */
panel?: PanelName, };
