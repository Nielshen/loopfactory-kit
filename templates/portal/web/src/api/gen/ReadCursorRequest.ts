// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Seq } from "./Seq";

/**
 * The body of `PUT …/read`: the last sequence I read. The later
 * sequence wins.
 */
export type ReadCursorRequest = { seq: Seq, };
