//! The portal's domain: pure rules and types, no I/O, no kit, no axum.
//!
//! The console's rules land here as they come: the Offen projection, the
//! item life cycle, cursor arithmetic. Everything here is tested natively,
//! with property tests where a rule has many cases. Dependencies point
//! inward: `portal-api` may depend on this crate, never the other way
//! round, and this crate depends on nothing of the app.

#![forbid(unsafe_code)]

pub mod ball;
pub mod chat;
pub mod page;
pub mod reason;
