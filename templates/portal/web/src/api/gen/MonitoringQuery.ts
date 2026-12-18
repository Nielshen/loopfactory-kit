// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { MonitoringRange } from "./MonitoringRange";

/**
 * The query of `GET …/monitoring`.
 */
export type MonitoringQuery = { env: string, range: MonitoringRange, };
