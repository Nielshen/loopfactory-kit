// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ActionId } from "./ActionId";
import type { ItemId } from "./ItemId";

/**
 * The answer to an action: its id, for Rückgängig.
 */
export type OffenActionAccepted = { actionId: ActionId, item: ItemId, };
