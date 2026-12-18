// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Rev } from "./Rev";

/**
 * The revisions of the resources the pulse watches. A resource whose
 * source is down has none, and its section says why.
 */
export type PulseRevs = { glance?: Rev, projects?: Rev, };
