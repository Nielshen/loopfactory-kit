// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { UserId } from "./UserId";

/**
 * The person signed in.
 */
export type User = { id: UserId, name: string, 
/**
 * Such as `mara@nordwerk.test`.
 */
loginName: string, };
