// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * What runs in an environment: the image and the commit it came from.
 */
export type Version = { 
/**
 * `sha256:` and 64 hex digits.
 */
digest: string, commit?: string, 
/**
 * The change's title.
 */
title?: string, 
/**
 * Branch, or a release tag.
 */
ref?: string, };
