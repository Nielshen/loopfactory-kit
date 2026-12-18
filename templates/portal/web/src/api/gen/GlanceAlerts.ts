// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { WorstAlert } from "./WorstAlert";

/**
 * The alerts that are not resolved.
 */
export type GlanceAlerts = { 
/**
 * Pending or firing.
 */
open: number, 
/**
 * The worst by severity, then the oldest; absent when none is open.
 */
worst?: WorstAlert, };
