// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { AlertId } from "./AlertId";
import type { AlertSeverity } from "./AlertSeverity";
import type { AlertState } from "./AlertState";
import type { DeploymentOutcome } from "./DeploymentOutcome";
import type { Link } from "./Link";
import type { ProjectId } from "./ProjectId";
import type { UserId } from "./UserId";

/**
 * What a message says.
 */
export type MessageBody = { "type": "text", text: string, 
/**
 * The users it mentions.
 */
mentions: Array<UserId>, } | { "type": "deploy", project: ProjectId, env: string, outcome: DeploymentOutcome, title: string, commit?: string, } | { "type": "alert", alert: AlertId, severity: AlertSeverity, state: AlertState, title: string, env?: string, link?: Link, };
