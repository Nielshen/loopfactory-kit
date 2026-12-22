// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { EnvironmentKind } from "./EnvironmentKind";
import type { Health } from "./Health";
import type { Site } from "./Site";
import type { Timestamp } from "./Timestamp";
import type { Version } from "./Version";
import type { WorkloadStatus } from "./WorkloadStatus";

/**
 * One environment of a project.
 */
export type Environment = { 
/**
 * Unique within its project: `dev`, `prod`, or a sandbox's name.
 */
name: string, kind: EnvironmentKind, health: Health, status: WorkloadStatus, version?: Version, 
/**
 * Present exactly on a static website; `version` is then absent.
 */
site?: Site, deployedAt?: Timestamp, 
/**
 * Commits on dev that this environment does not run yet.
 */
behindDev?: number, url?: string, 
/**
 * When a sandbox ends.
 */
expiresAt?: Timestamp, };
