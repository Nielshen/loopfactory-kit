// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Alert } from "./Alert";
import type { Panel } from "./Panel";

/**
 * The named panels of one environment over a range, with its open
 * alerts.
 */
export type Monitoring = { panels: Array<Panel>, alerts: Array<Alert>, };
