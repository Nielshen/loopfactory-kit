// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { IntentId } from "./IntentId";
import type { IntentState } from "./IntentState";

/**
 * The answer of `GET /api/v1/intents/{id}`.
 */
export type IntentStatus = { id: IntentId, state: IntentState, };
