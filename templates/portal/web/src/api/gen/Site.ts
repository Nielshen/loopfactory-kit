// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.

/**
 * What a static website serves: the files of one release. It has no image
 * and no replicas.
 */
export type Site = { commit: string, 
/**
 * The change's title.
 */
title?: string, 
/**
 * Branch, or a release tag.
 */
ref?: string, };
