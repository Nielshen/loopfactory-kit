// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Health } from "./Health";
import type { ProjectId } from "./ProjectId";

/**
 * One project in the glance.
 */
export type ProjectHealth = { id: ProjectId, name: string, health: Health, 
/**
 * The environment that sets the health, when one is worse than ok.
 */
env?: string, };
