// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { PanelName } from "./PanelName";
import type { PanelUnit } from "./PanelUnit";
import type { Timestamp } from "./Timestamp";

/**
 * One panel: a value per step, oldest first.
 */
export type Panel = { name: PanelName, unit: PanelUnit, 
/**
 * The time of `values[0]`.
 */
start: Timestamp, stepSeconds: number, 
/**
 * `null` where there is no data: the one place `null` is on the wire.
 */
values: Array<number | null>, };
