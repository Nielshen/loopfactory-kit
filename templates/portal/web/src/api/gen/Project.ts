// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Environment } from "./Environment";
import type { Health } from "./Health";
import type { Link } from "./Link";
import type { ProjectId } from "./ProjectId";
import type { ProjectKind } from "./ProjectKind";

/**
 * One project; also the answer of `/projects/{id}`.
 */
export type Project = { id: ProjectId, kind: ProjectKind, name: string, health: Health, 
/**
 * In any order; screens order them Sandboxen, dev, prod.
 */
environments: Array<Environment>, links: Array<Link>, };
