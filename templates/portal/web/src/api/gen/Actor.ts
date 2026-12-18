// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ActorKind } from "./ActorKind";
import type { UserId } from "./UserId";

/**
 * A person or an agent, named in an item or a message.
 */
export type Actor = { id: UserId, kind: ActorKind, name: string, };
