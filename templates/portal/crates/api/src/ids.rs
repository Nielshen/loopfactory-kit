//! Ids, sequences, revisions, cursors and times: strings on the wire, one
//! newtype each so that a handler cannot pass one where another belongs.

use serde::{Deserialize, Serialize};

macro_rules! string_type {
    ($($(#[$doc:meta])* $name:ident;)+) => {$(
        $(#[$doc])*
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
        pub struct $name(pub String);

        impl $name {
            /// The value as it is on the wire.
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                Self(value.to_owned())
            }
        }

        impl From<String> for $name {
            fn from(value: String) -> Self {
                Self(value)
            }
        }
    )+};
}

string_type! {
    /// A project, as `delivery` names it, such as `shop`.
    ProjectId;
    /// A person or an agent, as `identity` names it.
    UserId;
    /// A chat channel.
    ChannelId;
    /// A chat message: the client's id for it, a UUID v7, which the stream
    /// keeps, so a retried send cannot post twice.
    MessageId;
    /// An item in Offen.
    ItemId;
    /// One action on an item, so that it can be taken back.
    ActionId;
    /// One quick answer of an item, such as `a` or `netto`.
    ChoiceId;
    /// An alert, as `insight` names it.
    AlertId;
    /// An owner task, as `insight` names it.
    TaskId;
    /// A deployment, as `delivery` names it.
    DeploymentId;
    /// A write waiting on the platform's confirm page (M3).
    IntentId;
    /// A message's position in its channel: decimal digits, growing by
    /// message. A string, because it may pass 2^53.
    Seq;
    /// A resource's revision, also its `ETag`. Opaque.
    Rev;
    /// Where the next page starts. Opaque: the client passes it back as is.
    Cursor;
    /// An RFC 3339 time in UTC, such as `2026-03-02T09:00:00Z`.
    Timestamp;
}
