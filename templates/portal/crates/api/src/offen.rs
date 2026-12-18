//! Offen: everything that needs a person, as one item model.
//!
//! `GET /api/v1/offen?after=&limit=` pages the items, mine and others'.
//! `POST /api/v1/offen/{id}/actions` takes an action with an
//! `Idempotency-Key`; `DELETE /api/v1/offen/{id}/actions/{actionId}`
//! takes it back (Rückgängig).

use garde::Validate;
use serde::{Deserialize, Serialize};

use crate::common::{Actor, Anchor, Link};
use crate::ids::{
    ActionId, AlertId, ChannelId, ChoiceId, Cursor, ItemId, MessageId, ProjectId, TaskId, Timestamp,
};
use crate::projects::{AlertSeverity, AlertState};
use crate::validate::{self, MAX_LIMIT};

/// The query of `GET /api/v1/offen`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OffenQuery {
    /// The `nextCursor` of the previous page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::cursor))]
    pub after: Option<Cursor>,
    /// 50 by default, 100 at most.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(range(min = 1, max = MAX_LIMIT))]
    pub limit: Option<u32>,
}

/// A page of items: mine first, then others', each by time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct OffenPage {
    pub items: Vec<BallItem>,
    /// Absent on the last page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<Cursor>,
}

/// Something that needs a person: what it is, why it is with them, who
/// holds it, what ✓ does, and where it lives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct BallItem {
    pub id: ItemId,
    /// What it is; `source.type` is the item's kind.
    pub source: ItemSource,
    /// Why it is with its holder.
    pub reason: Reason,
    pub title: String,
    /// Who has the ball now.
    pub holder: Actor,
    /// The ball is with the signed-in user.
    pub mine: bool,
    /// Who passed the ball, when someone did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Actor>,
    /// The projects it concerns; one finding across projects is one item.
    /// Empty: console-wide.
    pub projects: Vec<ProjectId>,
    /// When it became open, or open again.
    pub at: Timestamp,
    /// What ✓ does, such as "Ausblenden, bis der Alarm wieder feuert".
    pub done_title: String,
    /// Quick answers; picking one settles the item.
    pub choices: Vec<Choice>,
    /// The actions the row offers, in this order.
    pub actions: Vec<OffenAction>,
    /// Where it is discussed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
}

/// Where an item comes from, with what the row needs of its source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ItemSource {
    /// An alert at warn or bad that nobody holds.
    Alert {
        alert: AlertId,
        severity: AlertSeverity,
        state: AlertState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        env: Option<String>,
    },
    /// An owner task, such as a secret to rotate by hand.
    Task {
        task: TaskId,
        kind: TaskKind,
        due: Timestamp,
    },
    /// Someone mentioned the user.
    Mention {
        channel: ChannelId,
        message: MessageId,
    },
}

/// The kinds of owner task `insight` reports, with its names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
#[expect(
    clippy::enum_variant_names,
    reason = "the variants serialise to insight's task kinds, `secret-rotation-due` and the others"
)]
pub enum TaskKind {
    SecretRotationDue,
    SecretRotationOverdue,
    SecretExceptionRecheck,
}

/// Why an item is with its holder. The client words each in German.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    /// The alert fires and nobody holds it.
    Firing,
    /// The task is due.
    Due,
    /// The task is past due.
    Overdue,
    /// Someone mentioned the holder.
    Mentioned,
    /// Done before, but the source still fires after its re-check
    /// ("wieder offen").
    Reopened,
}

/// A quick answer offered in the row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: ChoiceId,
    pub label: String,
    /// The recommended answer; it is the filled button.
    pub recommended: bool,
}

/// What the holder can do with an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS))]
#[serde(rename_all = "kebab-case")]
pub enum OffenAction {
    /// ✓: hides the item for me; the source's state still decides.
    Done,
    /// Ignorieren.
    Ignore,
    /// Pick one of the item's `choices`.
    Choose,
}

/// The body of `POST /api/v1/offen/{id}/actions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Validate)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OffenActionRequest {
    #[garde(skip)]
    pub action: OffenAction,
    /// Exactly with `choose`: one of the item's choices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[garde(custom(validate::optional_choice), custom(choice_matches(self.action)))]
    pub choice: Option<ChoiceId>,
}

/// `choice` is present exactly when the action is `choose`.
fn choice_matches(action: OffenAction) -> impl FnOnce(&Option<ChoiceId>, &()) -> garde::Result {
    move |choice, ()| match (action, choice) {
        (OffenAction::Choose, None) => Err(garde::Error::new("choose needs a choice")),
        (OffenAction::Done | OffenAction::Ignore, Some(_)) => {
            Err(garde::Error::new("only choose takes a choice"))
        }
        _ => Ok(()),
    }
}

/// The answer to an action: its id, for Rückgängig.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct OffenActionAccepted {
    pub action_id: ActionId,
    pub item: ItemId,
}
