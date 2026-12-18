// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { UserId } from "./UserId";

/**
 * A person or an agent as the platform names them, without saying which:
 * who started a deployment.
 */
export type ActorRef = { id: UserId, name: string, };
