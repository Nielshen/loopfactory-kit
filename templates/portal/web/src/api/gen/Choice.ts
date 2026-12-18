// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { ChoiceId } from "./ChoiceId";

/**
 * A quick answer offered in the row.
 */
export type Choice = { id: ChoiceId, label: string, 
/**
 * The recommended answer; it is the filled button.
 */
recommended: boolean, };
