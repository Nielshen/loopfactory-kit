//! The portal's API types: what crosses `/api/v1`, as plain serde types.
//!
//! Rust owns these types; the TypeScript beside the UI
//! (`web/src/api/gen/`) is generated from them by `tests/generate.rs` and
//! committed. The rules every type follows, checked by the tests:
//!
//! - Field names are camelCase; unit enums are kebab-case strings.
//! - A data-carrying enum is internally tagged on `type`; nothing is
//!   untagged or flattened.
//! - An optional field is `Option` with `default` and
//!   `skip_serializing_if`: absent, never `null`. `null` appears only as a
//!   gap in a panel's values.
//! - Ids, sequences, revisions, cursors and times are strings. No 64-bit
//!   integer reaches JSON: counts are `u32`, measurements `f64`.
//! - An input (a query or a body) derives `garde::Validate` and refuses
//!   unknown fields. An output does not refuse them.
//! - A new enum value is additive in v1, as a new field is: clients map an
//!   unknown value to a fallback or drop what carries it
//!   (`web/src/api/README.md` has the table). Removing or renaming a value
//!   is `v2`.
//! - `ts-rs` is for the tests only: the derive sits behind
//!   `cfg_attr(feature = "ts")`, which only this crate's own tests switch
//!   on, so the server never compiles it.

#![forbid(unsafe_code)]
#![expect(
    missing_docs,
    reason = "wire types: a field or variant is named after its JSON key and has a comment where its name and type do not say it all; ts-rs copies each comment into the generated TypeScript"
)]

mod auth;
mod chat;
mod common;
mod error;
mod glance;
mod ids;
mod intents;
mod offen;
mod projects;
mod pulse;
mod secrets;
mod session;
mod validate;

pub use auth::LogoutAnswer;
pub use chat::{
    Channel, ChannelKind, ChannelList, ChatExportLine, ChatExportQuery, Message, MessageBody,
    MessagePage, MessagesQuery, ReadCursor, ReadCursorRequest, SendMessageRequest,
};
pub use common::{Actor, ActorKind, ActorRef, Anchor, Health, Link, Role};
pub use error::{ErrorBody, ErrorCode, ErrorEnvelope};
pub use glance::{
    Glance, GlanceAlerts, GlanceDeploys, GlanceTasks, HealthCounts, ProjectHealth, WorstAlert,
};
pub use ids::{
    ActionId, AlertId, ChannelId, ChoiceId, Cursor, DeploymentId, IntentId, ItemId, MessageId,
    ProjectId, Rev, Seq, TaskId, Timestamp, UserId,
};
pub use intents::{IntentCreateRequest, IntentCreated, IntentState, IntentStatus};
pub use offen::{
    BallItem, Choice, ItemSource, OffenAction, OffenActionAccepted, OffenActionRequest, OffenPage,
    OffenQuery, Reason, TaskKind,
};
pub use projects::{
    Alert, AlertSeverity, AlertState, Deployment, DeploymentOutcome, DeploymentPage,
    DeploymentsQuery, Environment, EnvironmentKind, Monitoring, MonitoringQuery, MonitoringRange,
    Panel, PanelName, PanelUnit, Project, ProjectKind, ProjectList, Site, Version, WorkloadStatus,
};
pub use pulse::{ChannelPulse, OffenCounts, Pulse, PulseQuery, PulseRevs, SectionState, Sections};
pub use secrets::{SecretEntry, SecretList, SecretSet, SecretSetRequest, SecretsQuery};
pub use session::{Organisation, PollHints, Session, User};
pub use validate::{DEFAULT_LIMIT, MAX_LIMIT, is_cursor, is_id};
