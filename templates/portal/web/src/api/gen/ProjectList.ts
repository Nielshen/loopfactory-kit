// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Project } from "./Project";

/**
 * The organisation's projects with their environments.
 */
export type ProjectList = { items: Array<Project>, };
