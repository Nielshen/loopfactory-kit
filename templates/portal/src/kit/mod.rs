//! Thin adapters between the portal and its host.
//!
//! The routes are written against these plain types, never against a
//! vendor's WIT; `crate::host` translates `wasi:http` to and from them.

pub mod http;
