//! The portal's API types: what crosses `/api/v1`, as plain serde types.
//!
//! Rust owns these types; the TypeScript beside the UI is generated from
//! them. Field names are camelCase on the wire, unit enums kebab-case, and
//! no 64-bit integer reaches JSON.

#![forbid(unsafe_code)]

mod error;

pub use error::{ErrorBody, ErrorCode, ErrorEnvelope};
