// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Cursor } from "./Cursor";
import type { Deployment } from "./Deployment";

/**
 * Deploy history, newest first.
 */
export type DeploymentPage = { items: Array<Deployment>, 
/**
 * Absent on the last page.
 */
nextCursor?: Cursor, };
