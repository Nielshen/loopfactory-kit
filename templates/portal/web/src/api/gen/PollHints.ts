// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * The pulse's cadence by tab state. The server may raise them under load,
 * and each pulse answer may raise them again.
 */
export type PollHints = { 
/**
 * The tab is visible and focused.
 */
focusedMs: number, 
/**
 * The tab is visible, not focused.
 */
visibleMs: number, 
/**
 * The tab is hidden.
 */
hiddenMs: number, };
