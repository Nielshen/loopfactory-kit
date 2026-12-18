// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ActorRef } from "./ActorRef";
import type { DeploymentId } from "./DeploymentId";
import type { DeploymentOutcome } from "./DeploymentOutcome";
import type { ProjectId } from "./ProjectId";
import type { Timestamp } from "./Timestamp";
import type { Version } from "./Version";

/**
 * One deployment.
 */
export type Deployment = { id: DeploymentId, project: ProjectId, env: string, at: Timestamp, outcome: DeploymentOutcome, version: Version, by?: ActorRef, };
