// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The roles of a customer organisation, plus `platform-admin` in the
 * platform's own organisation.
 */
export type Role = "owner" | "admin" | "entwickler" | "lesen" | "platform-admin";
