//! The Offen store: each user's actions on their items, and the
//! organisation's mentions, in the bucket [`BUCKET`](super::BUCKET).
//!
//! | Key | Record |
//! |---|---|
//! | `offen.<org>.<user>` | `{ "v": 1, "next": 7, "actions": [ { "id": "a6", "key": "<Idempotency-Key>", "item": "alert-…", "action": "done", "choice"?: "ja", "atMs": …, "sinceMs": …, "undone": false } ] }`: the user's [`Ledger`], the newest 500 actions |
//! | `mentions.<org>` | `{ "v": 1, "items": [ { "channel", "message", "holder", "from", "title", "atMs", "projects", "platform", "settled"?: "a6" } ] }`: at most [`MENTIONS_MAX`] mentions, the oldest settled one leaving first, and when none is settled the oldest open one of the author with the most open ones, so that one author's flood never pushes out the others' mentions; `platform` marks a mention in the platform project's channel, which only `console.platform.view` sees; `settled` is the holder's action that settled it, so that others see it leave "Bei anderen" |
//!
//! Every write is a compare-and-set ([`ChatStore`]'s), and every action,
//! Rückgängig and new mention raises `offen` in the organisation's pulse
//! record, so that every tab refetches Offen. A replayed action or a
//! repeated Rückgängig raises it again: that costs a refetch, and repairs
//! a raise its first request did not reach.
//!
//! **An action** ([`OffenStore::act`]) is one action per
//! `Idempotency-Key` of the user: a key that took an action answers that
//! action again, however often it comes, and a key used for another item
//! or verb is refused. On a mention it also sets the mention's `settled`;
//! a retry of a request that died between the two writes sets it then.
//! **Rückgängig** ([`OffenStore::undo`]) marks the action taken back; a
//! second Rückgängig changes nothing.
//!
//! What an item is, and whether it is open, is computed on every read from
//! the sources and the ledger ([`portal_domain::ball`]): nothing here is
//! written from a source's facts, so a source that does not answer can
//! neither create nor close an item.

use std::fmt;

use portal_api::{Actor, ChannelId, MessageId, OffenAction, ProjectId};
use portal_domain::ball::{Action, Kind, Ledger, MentionFact, Taken, Undo, Verb, item_id};
use portal_domain::chat::is_message_id;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::pulse::PulseRecord;
use super::store::{Backoff, ChatStore, NoBackoff};
use super::{ChatError, ledger_key, mentions_key, pulse_key};
use crate::kit::Host;

/// The format of both records.
const FORMAT: u32 = 1;

/// The most mentions an organisation's record keeps: when a new one would
/// pass it, the oldest settled one goes, or the oldest of all when none
/// is settled.
pub const MENTIONS_MAX: usize = 300;

/// The longest title of a mention, in characters: the start of its text.
pub const TITLE_MAX: usize = 140;

const fn format() -> u32 {
    FORMAT
}

/// A mention of a person in a message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mention {
    /// The channel of the message.
    pub channel: ChannelId,
    /// The message.
    pub message: MessageId,
    /// Who was mentioned: the item's holder.
    pub holder: Actor,
    /// Who wrote the message.
    pub from: Actor,
    /// The start of the message's text; cut to [`TITLE_MAX`] characters
    /// when recorded.
    pub title: String,
    /// When the message was sent, in Unix milliseconds.
    pub at_ms: u64,
    /// The projects of the channel.
    #[serde(default)]
    pub projects: Vec<ProjectId>,
    /// The channel is the platform project's: only a session with
    /// `console.platform.view` sees the mention, its holder too.
    #[serde(default)]
    pub platform: bool,
    /// The holder's action that settled it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled: Option<String>,
}

impl Mention {
    /// Its item's id.
    pub fn item(&self) -> String {
        item_id(
            Kind::Mention,
            &[
                self.channel.as_str(),
                self.message.as_str(),
                self.holder.id.as_str(),
            ],
        )
    }

    /// What the projection needs of it.
    pub fn fact(&self) -> MentionFact {
        MentionFact {
            channel: self.channel.0.clone(),
            message: self.message.0.clone(),
            holder: self.holder.id.0.clone(),
            at_ms: self.at_ms,
            projects: self.projects.iter().map(|p| p.0.clone()).collect(),
            settled: self.settled.is_some(),
        }
    }
}

/// The mention that leaves a full record: the oldest settled one, else
/// the oldest open one of the author with the most open ones (the first
/// such author on a tie), so that a flood of mentions from one author
/// pushes out its own and never another's.
fn leaving(items: &[Mention]) -> usize {
    if let Some(settled) = items.iter().position(|known| known.settled.is_some()) {
        return settled;
    }
    let mut open: Vec<(&str, usize)> = Vec::new();
    for known in items {
        let from = known.from.id.as_str();
        match open.iter_mut().find(|(author, _)| *author == from) {
            Some((_, count)) => *count += 1,
            None => open.push((from, 1)),
        }
    }
    let most = open.iter().map(|(_, count)| *count).max().unwrap_or(0);
    open.iter()
        .find(|(_, count)| *count == most)
        .and_then(|(author, _)| {
            items
                .iter()
                .position(|known| known.from.id.as_str() == *author)
        })
        .unwrap_or(0)
}

/// The record under `mentions.<org>`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MentionsRecord {
    #[serde(default = "format")]
    v: u32,
    #[serde(default)]
    items: Vec<Mention>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

impl Default for MentionsRecord {
    fn default() -> Self {
        Self {
            v: FORMAT,
            items: Vec::new(),
            other: Map::new(),
        }
    }
}

/// One action as stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredAction {
    id: String,
    key: String,
    item: String,
    action: OffenAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    choice: Option<String>,
    at_ms: u64,
    since_ms: u64,
    #[serde(default)]
    undone: bool,
}

/// The record under `offen.<org>.<user>`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerRecord {
    #[serde(default = "format")]
    v: u32,
    #[serde(default)]
    next: u64,
    #[serde(default)]
    actions: Vec<StoredAction>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

impl Default for LedgerRecord {
    fn default() -> Self {
        Self {
            v: FORMAT,
            next: 0,
            actions: Vec::new(),
            other: Map::new(),
        }
    }
}

fn check_format(what: &str, v: u32) -> Result<(), ChatError> {
    if v == FORMAT {
        Ok(())
    } else {
        Err(ChatError::Corrupt(format!("{what} format {v}")))
    }
}

impl LedgerRecord {
    fn ledger(&self) -> Result<Ledger, ChatError> {
        check_format("offen", self.v)?;
        let actions = self
            .actions
            .iter()
            .map(|stored| {
                let verb = match (stored.action, &stored.choice) {
                    (OffenAction::Done, None) => Verb::Done,
                    (OffenAction::Ignore, None) => Verb::Ignore,
                    (OffenAction::Choose, Some(choice)) => Verb::Choose(choice.clone()),
                    _ => return Err(ChatError::Corrupt(format!("action {}", stored.id))),
                };
                Ok(Action {
                    id: stored.id.clone(),
                    key: stored.key.clone(),
                    item: stored.item.clone(),
                    verb,
                    at_ms: stored.at_ms,
                    since_ms: stored.since_ms,
                    undone: stored.undone,
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Ledger::from_parts(self.next, actions))
    }

    fn store(&mut self, ledger: &Ledger) {
        self.next = ledger.next();
        self.actions = ledger
            .actions()
            .iter()
            .map(|action| {
                let (kind, choice) = match &action.verb {
                    Verb::Done => (OffenAction::Done, None),
                    Verb::Ignore => (OffenAction::Ignore, None),
                    Verb::Choose(choice) => (OffenAction::Choose, Some(choice.clone())),
                };
                StoredAction {
                    id: action.id.clone(),
                    key: action.key.clone(),
                    item: action.item.clone(),
                    action: kind,
                    choice,
                    at_ms: action.at_ms,
                    since_ms: action.since_ms,
                    undone: action.undone,
                }
            })
            .collect();
    }
}

/// An action to take.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Act {
    /// The request's `Idempotency-Key`: 1 to 128 of `A-Z a-z 0-9 . _ : -`.
    pub key: String,
    /// The item.
    pub item: String,
    /// What to do.
    pub verb: Verb,
    /// Now, in Unix milliseconds.
    pub at_ms: u64,
    /// The item's source fires since then, in Unix milliseconds.
    pub since_ms: u64,
}

/// The Offen store of one request.
pub struct OffenStore<H: Host, B = NoBackoff> {
    chat: ChatStore<H, B>,
}

impl<H: Host, B> fmt::Debug for OffenStore<H, B> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OffenStore").finish_non_exhaustive()
    }
}

impl<H: Host> OffenStore<H> {
    /// The store on `host`'s bucket, trying a lost compare-and-set again at
    /// once.
    pub fn new(host: &H) -> Self {
        Self {
            chat: ChatStore::new(host),
        }
    }
}

impl<H: Host, B: Backoff> OffenStore<H, B> {
    /// The same store, pausing with `backoff` between two attempts of a
    /// compare-and-set; a request handler passes
    /// [`Jittered`](super::Jittered) on its host.
    pub fn with_backoff<C: Backoff>(self, backoff: C) -> OffenStore<H, C> {
        OffenStore {
            chat: self.chat.with_backoff(backoff),
        }
    }

    /// The user's actions. One key-value read.
    pub async fn ledger(&self, org: &str, user: &str) -> Result<Ledger, ChatError> {
        let record: LedgerRecord = self.chat.read(&ledger_key(org, user)?).await?.value;
        record.ledger()
    }

    /// The organisation's mentions, oldest first. One key-value read.
    pub async fn mentions(&self, org: &str) -> Result<Vec<Mention>, ChatError> {
        let record: MentionsRecord = self.chat.read(&mentions_key(org)?).await?.value;
        check_format("mentions", record.v)?;
        Ok(record.items)
    }

    /// Records `mention`, its title cut to [`TITLE_MAX`] characters;
    /// whether it is new. A mention recorded before, or of its own author,
    /// changes nothing.
    pub async fn mention(&self, org: &str, mut mention: Mention) -> Result<bool, ChatError> {
        if !is_message_id(mention.message.as_str()) {
            return Err(ChatError::Invalid("message id"));
        }
        for (what, id) in [
            ("channel", mention.channel.as_str()),
            ("user", mention.holder.id.as_str()),
            ("user", mention.from.id.as_str()),
        ] {
            if id.is_empty() {
                return Err(ChatError::Invalid(what));
            }
        }
        if mention.holder.id == mention.from.id {
            return Ok(false);
        }
        if let Some((cut, _)) = mention.title.char_indices().nth(TITLE_MAX) {
            mention.title.truncate(cut);
        }
        mention.settled = None;
        let item = mention.item();
        let mut added = false;
        self.chat
            .change(&mentions_key(org)?, |record: &mut MentionsRecord| {
                check_format("mentions", record.v)?;
                added = !record.items.iter().any(|known| known.item() == item);
                if added {
                    record.items.push(mention.clone());
                    while record.items.len() > MENTIONS_MAX {
                        let leaving = leaving(&record.items);
                        record.items.remove(leaving);
                    }
                }
                Ok(added)
            })
            .await?;
        if added {
            self.raise(org).await?;
        }
        Ok(added)
    }

    /// Takes `act` for `user`. See the [module](self).
    pub async fn act(&self, org: &str, user: &str, act: &Act) -> Result<Taken, ChatError> {
        if !is_message_id(&act.key) {
            return Err(ChatError::Invalid("idempotency key"));
        }
        let Some(kind) = Kind::of_item(&act.item) else {
            return Err(ChatError::Invalid("item"));
        };
        let mut taken = Taken::KeyReused;
        let mut settled = None;
        self.chat
            .change(&ledger_key(org, user)?, |record: &mut LedgerRecord| {
                let mut ledger = record.ledger()?;
                taken = ledger.take(
                    &act.key,
                    &act.item,
                    act.verb.clone(),
                    act.at_ms,
                    act.since_ms,
                );
                settled = ledger.latest(&act.item).map(|action| action.id.clone());
                if !matches!(taken, Taken::New(_)) {
                    return Ok(false);
                }
                record.store(&ledger);
                Ok(true)
            })
            .await?;
        if taken != Taken::KeyReused {
            self.settle(org, kind, &act.item, settled).await?;
            self.raise(org).await?;
        }
        Ok(taken)
    }

    /// Takes back `user`'s action `action` on `item`.
    pub async fn undo(
        &self,
        org: &str,
        user: &str,
        item: &str,
        action: &str,
    ) -> Result<Undo, ChatError> {
        let Some(kind) = Kind::of_item(item) else {
            return Ok(Undo::Unknown);
        };
        let mut undo = Undo::Unknown;
        let mut settled = None;
        self.chat
            .change(&ledger_key(org, user)?, |record: &mut LedgerRecord| {
                let mut ledger = record.ledger()?;
                undo = ledger.undo(item, action);
                settled = ledger.latest(item).map(|action| action.id.clone());
                if undo != Undo::Undone {
                    return Ok(false);
                }
                record.store(&ledger);
                Ok(true)
            })
            .await?;
        if undo != Undo::Unknown {
            self.settle(org, kind, item, settled).await?;
            self.raise(org).await?;
        }
        Ok(undo)
    }

    /// Sets the mention `item`'s `settled` to the holder's latest action
    /// on it; nothing for other kinds, or when it is so already.
    async fn settle(
        &self,
        org: &str,
        kind: Kind,
        item: &str,
        settled: Option<String>,
    ) -> Result<(), ChatError> {
        if kind != Kind::Mention {
            return Ok(());
        }
        self.chat
            .change(&mentions_key(org)?, |record: &mut MentionsRecord| {
                check_format("mentions", record.v)?;
                match record.items.iter_mut().find(|known| known.item() == item) {
                    Some(known) if known.settled != settled => {
                        known.settled.clone_from(&settled);
                        Ok(true)
                    }
                    _ => Ok(false),
                }
            })
            .await
    }

    /// Raises the organisation's Offen revision in its pulse record.
    async fn raise(&self, org: &str) -> Result<(), ChatError> {
        self.chat
            .change(&pulse_key(org)?, |record: &mut PulseRecord| {
                record.offen = record.offen.saturating_add(1);
                Ok(true)
            })
            .await
    }
}
