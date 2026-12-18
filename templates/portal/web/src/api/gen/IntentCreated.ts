// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { IntentId } from "./IntentId";
import type { Timestamp } from "./Timestamp";

/**
 * A recorded intent: the console navigates the top window to
 * `confirmUrl`.
 */
export type IntentCreated = { id: IntentId, confirmUrl: string, expiresAt: Timestamp, };
