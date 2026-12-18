// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { SectionState } from "./SectionState";

/**
 * The state of each source the console reads.
 */
export type Sections = { chat: SectionState, delivery: SectionState, insight: SectionState, };
