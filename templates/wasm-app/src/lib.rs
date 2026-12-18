//! A tenant app as a wasmCloud 2 component: a `wasi:http` handler that
//! serves its embedded frontend and a small JSON API.
//!
//! - `app`: the routes, on plain types; tested natively with fakes.
//! - `kit`: the traits the app is written against, and their fakes.
//! - `host` (wasm32 only): the wasmCloud implementation, the only module
//!   that sees WIT bindings.

pub mod app;
pub mod assets;
pub mod kit;

#[cfg(target_arch = "wasm32")]
mod host;
