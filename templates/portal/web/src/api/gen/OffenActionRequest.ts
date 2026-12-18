// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChoiceId } from "./ChoiceId";
import type { OffenAction } from "./OffenAction";

/**
 * The body of `POST /api/v1/offen/{id}/actions`.
 */
export type OffenActionRequest = { action: OffenAction, 
/**
 * Exactly with `choose`: one of the item's choices.
 */
choice?: ChoiceId, };
