// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The named panels; there is no free query. The names are the
 * protocol's, which are `snake_case`.
 */
export type PanelName = "http_rate" | "http_5xx_rate" | "http_p95" | "host_memory";
