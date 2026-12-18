//! The Offen projection: everything that needs a person, as ball items,
//! from the sources' facts and the holder's own actions.
//!
//! | Source | Becomes a finding when | One finding per | Item id |
//! |---|---|---|---|
//! | alert | it fires at warn or bad and is not silenced (nobody holds it) | rule and title: one finding across projects is one item | `alert-<hash>` |
//! | owner task | `insight` reports it | task id | `task-<hash>` |
//! | mention | someone mentioned a person; for others than the viewer, until the holder settles it | channel, message and holder | `mention-<hash>` |
//!
//! An id depends only on what the finding is, never on its state, so a
//! change of severity, of due to overdue, or of the projects it concerns
//! keeps the item where it is: **a state change updates it in place**.
//!
//! The viewer's [`Ledger`] holds what they did, by item id; its [`Mark`]s
//! decide with [`crate::reason::status`] whether their items are open.
//! Others' items (mentions of other people) carry no mark of the viewer.
//!
//! **Missing data creates or closes nothing.** The projection only sees
//! the facts it is given; a source that did not answer is not an empty
//! source, and the caller must not run the projection on it. The ledger
//! is never trimmed by what a source holds, only by its own size.

use std::cmp::Reverse;
use std::collections::BTreeMap;

use crate::reason::{
    ALERT_RECHECK_MS, Mark, Reason, Settle, Source, Status, TASK_RECHECK_MS, status,
};

/// What an item is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    /// An alert.
    Alert,
    /// An owner task.
    Task,
    /// A mention in the chat.
    Mention,
}

impl Kind {
    /// The prefix of its items' ids.
    pub const fn prefix(self) -> &'static str {
        match self {
            Self::Alert => "alert",
            Self::Task => "task",
            Self::Mention => "mention",
        }
    }

    /// The kind of the item `id`, by its prefix.
    pub fn of_item(id: &str) -> Option<Self> {
        let (prefix, hash) = id.split_once('-')?;
        let kind = [Self::Alert, Self::Task, Self::Mention]
            .into_iter()
            .find(|kind| kind.prefix() == prefix)?;
        (hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit())).then_some(kind)
    }

    /// How long a done item of this kind stays hidden while its source
    /// still fires; `None` for a mention, which does not fire again.
    pub const fn recheck_ms(self) -> Option<u64> {
        match self {
            Self::Alert => Some(ALERT_RECHECK_MS),
            Self::Task => Some(TASK_RECHECK_MS),
            Self::Mention => None,
        }
    }
}

/// An alert's severity, mildest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Severity {
    /// Informs only: never an item.
    Info,
    /// Warn.
    Warn,
    /// Bad.
    Bad,
}

/// An alert's state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AlertState {
    /// Not firing yet.
    Pending,
    /// Firing.
    Firing,
    /// Resolved.
    Resolved,
}

/// An alert as `insight.alerts` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlertFact {
    /// The alert's id.
    pub id: String,
    /// Its rule's name.
    pub rule: String,
    /// What it says.
    pub title: String,
    /// How bad.
    pub severity: Severity,
    /// Whether it fires.
    pub state: AlertState,
    /// The project it concerns, if one.
    pub project: Option<String>,
    /// Since when it fires, in Unix milliseconds.
    pub since_ms: u64,
    /// Silenced on the platform: somebody holds it.
    pub silenced: bool,
}

impl AlertFact {
    /// Whether it needs a person: firing at warn or bad, held by nobody.
    pub fn is_open(&self) -> bool {
        self.state == AlertState::Firing && self.severity >= Severity::Warn && !self.silenced
    }
}

/// An owner task as `insight.tasks` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskFact {
    /// The task's id.
    pub id: String,
    /// `insight` calls it overdue.
    pub overdue: bool,
    /// When it is due, in Unix milliseconds.
    pub due_ms: u64,
    /// The project it concerns, if one.
    pub project: Option<String>,
}

/// A mention of a person in the chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MentionFact {
    /// The channel.
    pub channel: String,
    /// The message.
    pub message: String,
    /// Who was mentioned: the item's holder.
    pub holder: String,
    /// When, in Unix milliseconds.
    pub at_ms: u64,
    /// The projects of the channel.
    pub projects: Vec<String>,
    /// The holder settled it (done, ignored or answered).
    pub settled: bool,
}

/// Who has the ball.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Holder {
    /// The signed-in user.
    Viewer,
    /// Another person, by id.
    Other(String),
}

/// One item's source, before the viewer's marks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    /// The item's id.
    pub id: String,
    /// What it is.
    pub kind: Kind,
    /// Why, by its source.
    pub reason: Reason,
    /// Since when it is open by its source, in Unix milliseconds.
    pub opened_ms: u64,
    /// Since when its source fires in its latest occurrence, in Unix
    /// milliseconds: a later value than a mark saw means it fired again.
    pub since_ms: u64,
    /// The projects it concerns, sorted, without repeats.
    pub projects: Vec<String>,
    /// Who has it.
    pub holder: Holder,
    /// The fact the row shows, as an index into the facts given: the worst
    /// and newest alert of a group, the most urgent task.
    pub lead: usize,
}

/// The id of the item of `kind` whose finding is named by `parts`: the
/// prefix and 16 hex digits of a 64-bit FNV-1a hash of the parts, each
/// with its length, so that no two lists of parts give one input.
pub fn item_id(kind: Kind, parts: &[&str]) -> String {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0100_0000_01b3;
    let mut hash = OFFSET;
    for part in parts {
        let len = u64::try_from(part.len()).unwrap_or(u64::MAX);
        for byte in len.to_le_bytes().into_iter().chain(part.bytes()) {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(PRIME);
        }
    }
    format!("{}-{hash:016x}", kind.prefix())
}

fn projects<'a>(of: impl Iterator<Item = Option<&'a String>>) -> Vec<String> {
    let mut projects: Vec<String> = of.flatten().cloned().collect();
    projects.sort();
    projects.dedup();
    projects
}

/// The findings of the open alerts: one per rule and title, whatever the
/// projects. The lead is the worst, then the newest, then the smallest id.
pub fn alert_findings(alerts: &[AlertFact]) -> Vec<Finding> {
    let mut groups: BTreeMap<(&str, &str), Vec<usize>> = BTreeMap::new();
    for (index, alert) in alerts.iter().enumerate() {
        if alert.is_open() {
            groups
                .entry((alert.rule.as_str(), alert.title.as_str()))
                .or_default()
                .push(index);
        }
    }
    groups
        .into_iter()
        .filter_map(|((rule, title), members)| {
            let facts = || {
                members
                    .iter()
                    .filter_map(|&i| alerts.get(i).map(|a| (i, a)))
            };
            let (lead, _) = facts()
                .min_by_key(|(_, a)| (Reverse(a.severity), Reverse(a.since_ms), a.id.as_str()))?;
            Some(Finding {
                id: item_id(Kind::Alert, &[rule, title]),
                kind: Kind::Alert,
                reason: Reason::Firing,
                opened_ms: facts().map(|(_, a)| a.since_ms).min()?,
                since_ms: facts().map(|(_, a)| a.since_ms).max()?,
                projects: projects(facts().map(|(_, a)| a.project.as_ref())),
                holder: Holder::Viewer,
                lead,
            })
        })
        .collect()
}

/// The findings of the owner tasks: one per task id. The lead is an
/// overdue one, then the earliest due; its due is when it opened, the
/// latest due its occurrence.
pub fn task_findings(tasks: &[TaskFact]) -> Vec<Finding> {
    let mut groups: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (index, task) in tasks.iter().enumerate() {
        groups.entry(task.id.as_str()).or_default().push(index);
    }
    groups
        .into_iter()
        .filter_map(|(id, members)| {
            let facts = || members.iter().filter_map(|&i| tasks.get(i).map(|t| (i, t)));
            let (lead, first) = facts().min_by_key(|(_, t)| (Reverse(t.overdue), t.due_ms))?;
            Some(Finding {
                id: item_id(Kind::Task, &[id]),
                kind: Kind::Task,
                reason: if facts().any(|(_, t)| t.overdue) {
                    Reason::Overdue
                } else {
                    Reason::Due
                },
                opened_ms: first.due_ms,
                since_ms: facts().map(|(_, t)| t.due_ms).max()?,
                projects: projects(facts().map(|(_, t)| t.project.as_ref())),
                holder: Holder::Viewer,
                lead,
            })
        })
        .collect()
}

/// The findings of the mentions: the viewer's own whatever their state
/// (their marks decide), and others' while their holder has not settled
/// them. A mention given twice counts once.
pub fn mention_findings(mentions: &[MentionFact], viewer: &str) -> Vec<Finding> {
    let mut seen = std::collections::BTreeSet::new();
    let mut findings = Vec::new();
    for (lead, mention) in mentions.iter().enumerate() {
        let id = item_id(
            Kind::Mention,
            &[&mention.channel, &mention.message, &mention.holder],
        );
        let holder = if mention.holder == viewer {
            Holder::Viewer
        } else if mention.settled {
            continue;
        } else {
            Holder::Other(mention.holder.clone())
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        findings.push(Finding {
            id,
            kind: Kind::Mention,
            reason: Reason::Mentioned,
            opened_ms: mention.at_ms,
            since_ms: mention.at_ms,
            projects: projects(mention.projects.iter().map(Some)),
            holder,
            lead,
        });
    }
    findings
}

/// An open item: its finding, and why and since when it is open now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// The finding.
    pub finding: Finding,
    /// Why it is open now.
    pub reason: Reason,
    /// Since when, in Unix milliseconds.
    pub at_ms: u64,
}

impl Item {
    /// The ball is with the viewer.
    pub fn mine(&self) -> bool {
        self.finding.holder == Holder::Viewer
    }

    /// Where it is in the order of Offen.
    pub fn position(&self) -> Position {
        Position {
            mine: self.mine(),
            at_ms: self.at_ms,
            id: self.finding.id.clone(),
        }
    }
}

/// The open items of `findings` for the viewer at `now_ms`, with their
/// `ledger`: the viewer's first, then others', each oldest first (the
/// longest waiting on top), then by id. Of two findings with one id the
/// first stands.
pub fn project(
    findings: impl IntoIterator<Item = Finding>,
    ledger: &Ledger,
    now_ms: u64,
) -> Vec<Item> {
    let mut seen = std::collections::BTreeSet::new();
    let mut items: Vec<Item> = findings
        .into_iter()
        .filter(|finding| seen.insert(finding.id.clone()))
        .filter_map(|finding| {
            let mark = match finding.holder {
                Holder::Viewer => ledger.mark(&finding.id),
                Holder::Other(_) => None,
            };
            let source = Source {
                reason: finding.reason,
                opened_ms: finding.opened_ms,
                since_ms: finding.since_ms,
                recheck_ms: finding.kind.recheck_ms(),
            };
            match status(source, mark.as_ref(), now_ms) {
                Status::Open { reason, at_ms } => Some(Item {
                    finding,
                    reason,
                    at_ms,
                }),
                Status::Hidden => None,
            }
        })
        .collect();
    items.sort_by_cached_key(Item::position);
    items
}

/// A place in the order of Offen; a page's cursor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Position {
    /// Among the viewer's items.
    pub mine: bool,
    /// The item's time, in Unix milliseconds.
    pub at_ms: u64,
    /// The item's id.
    pub id: String,
}

impl Position {
    fn key(&self) -> (bool, u64, &str) {
        (!self.mine, self.at_ms, &self.id)
    }

    /// As a cursor: `m` or `o`, the time and the id, joined by `.`.
    pub fn encode(&self) -> String {
        let side = if self.mine { 'm' } else { 'o' };
        format!("{side}.{}.{}", self.at_ms, self.id)
    }

    /// The position of a cursor of [`encode`](Self::encode).
    pub fn decode(cursor: &str) -> Option<Self> {
        let mut parts = cursor.splitn(3, '.');
        let mine = match parts.next()? {
            "m" => true,
            "o" => false,
            _ => return None,
        };
        let at = parts.next()?;
        if at.is_empty() || !at.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let id = parts.next()?;
        if id.is_empty() {
            return None;
        }
        Some(Self {
            mine,
            at_ms: at.parse().ok()?,
            id: id.to_owned(),
        })
    }
}

impl PartialOrd for Position {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Position {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.key().cmp(&other.key())
    }
}

/// The items of `items` (in the order of [`project`]) after `after`, at
/// most `limit`, and the position to go on from; `None` at the end. A
/// cursor whose item has gone still finds its place.
pub fn page<'a>(
    items: &'a [Item],
    after: Option<&Position>,
    limit: usize,
) -> (&'a [Item], Option<Position>) {
    let start = after.map_or(0, |after| {
        items.partition_point(|item| item.position() <= *after)
    });
    let end = start.saturating_add(limit).min(items.len());
    let slice = items.get(start..end).unwrap_or_default();
    let next = if end < items.len() {
        slice.last().map(Item::position)
    } else {
        None
    };
    (slice, next)
}

/// The most actions a [`Ledger`] keeps; the oldest go first.
pub const LEDGER_MAX: usize = 500;

/// An action to take on an item.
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

/// What a holder did.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Verb {
    /// ✓.
    Done,
    /// Ignorieren.
    Ignore,
    /// A quick answer, by its id.
    Choose(String),
}

impl Verb {
    /// How it settles the item.
    pub const fn settle(&self) -> Settle {
        match self {
            Self::Done => Settle::Done,
            Self::Ignore => Settle::Ignore,
            Self::Choose(_) => Settle::Choose,
        }
    }
}

/// One action in a [`Ledger`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    /// Its id, for Rückgängig.
    pub id: String,
    /// The request's `Idempotency-Key`.
    pub key: String,
    /// The item.
    pub item: String,
    /// What was done.
    pub verb: Verb,
    /// When, in Unix milliseconds.
    pub at_ms: u64,
    /// The item's [`Finding::since_ms`] then.
    pub since_ms: u64,
    /// Taken back.
    pub undone: bool,
}

/// What became of an action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Taken {
    /// Taken now, with its id.
    New(String),
    /// The key was used for the same action before: its id. Nothing
    /// changed.
    Replayed(String),
    /// The key was used for another action. Nothing changed.
    KeyReused,
}

/// What became of a Rückgängig.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Undo {
    /// Taken back now.
    Undone,
    /// Taken back before.
    Already,
    /// No such action of this item in the ledger.
    Unknown,
}

/// One holder's actions, oldest first: their marks, and the keys they
/// used. Bounded by [`LEDGER_MAX`]; a key whose action left the ledger can
/// be used again.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ledger {
    next: u64,
    actions: Vec<Action>,
}

/// The number of an action id `a<n>`.
fn number(id: &str) -> Option<u64> {
    id.strip_prefix('a')?.parse().ok()
}

impl Ledger {
    /// The ledger of stored parts: `next` is the number of the next action
    /// id, raised past every id it holds, so that no id is given twice.
    pub fn from_parts(next: u64, actions: Vec<Action>) -> Self {
        let past = actions
            .iter()
            .filter_map(|action| number(&action.id))
            .max()
            .map_or(0, |n| n.saturating_add(1));
        let mut ledger = Self {
            next: next.max(past),
            actions,
        };
        ledger.trim();
        ledger
    }

    /// The number of the next action id.
    pub fn next(&self) -> u64 {
        self.next
    }

    /// The actions, oldest first.
    pub fn actions(&self) -> &[Action] {
        &self.actions
    }

    /// The last action on `item` that is not taken back.
    pub fn latest(&self, item: &str) -> Option<&Action> {
        self.actions
            .iter()
            .rev()
            .find(|action| action.item == item && !action.undone)
    }

    /// The holder's mark on `item`.
    pub fn mark(&self, item: &str) -> Option<Mark> {
        self.latest(item).map(|action| Mark {
            settle: action.verb.settle(),
            at_ms: action.at_ms,
            since_ms: action.since_ms,
        })
    }

    /// The action taken with `key`.
    pub fn by_key(&self, key: &str) -> Option<&Action> {
        self.actions.iter().find(|action| action.key == key)
    }

    /// Takes `act`. A key used before answers what it did.
    pub fn take(&mut self, act: &Act) -> Taken {
        if let Some(action) = self.by_key(&act.key) {
            return if action.item == act.item && action.verb == act.verb {
                Taken::Replayed(action.id.clone())
            } else {
                Taken::KeyReused
            };
        }
        let id = format!("a{}", self.next);
        self.next = self.next.saturating_add(1);
        self.actions.push(Action {
            id: id.clone(),
            key: act.key.clone(),
            item: act.item.clone(),
            verb: act.verb.clone(),
            at_ms: act.at_ms,
            since_ms: act.since_ms,
            undone: false,
        });
        self.trim();
        Taken::New(id)
    }

    /// Drops actions down to [`LEDGER_MAX`]: first the oldest that are no
    /// item's mark (taken back, or followed by a newer action on their
    /// item), then the oldest of all.
    fn trim(&mut self) {
        while self.actions.len() > LEDGER_MAX {
            let spare = (0..self.actions.len()).position(|at| self.is_spare(at));
            self.actions.remove(spare.unwrap_or(0));
        }
    }

    /// Whether the action at `at` is no item's mark: taken back, or
    /// followed by a newer action on its item that is not.
    fn is_spare(&self, at: usize) -> bool {
        let Some(action) = self.actions.get(at) else {
            return false;
        };
        let later = self.actions.get(at + 1..).unwrap_or_default();
        action.undone || later.iter().any(|l| l.item == action.item && !l.undone)
    }

    /// Takes back the action `id` on `item`.
    pub fn undo(&mut self, item: &str, id: &str) -> Undo {
        match self
            .actions
            .iter_mut()
            .find(|action| action.id == id && action.item == item)
        {
            None => Undo::Unknown,
            Some(action) if action.undone => Undo::Already,
            Some(action) => {
                action.undone = true;
                Undo::Undone
            }
        }
    }
}

/// An RFC 3339 time, such as `2026-03-02T09:00:00Z` or
/// `2026-03-02T10:00:00.250+01:00`, in Unix milliseconds; `None` if it is
/// not one, or before 1970.
pub fn unix_ms(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    let at = |i: usize| bytes.get(i).copied();
    let digits = |from: usize, to: usize| -> Option<i64> {
        let part = text.get(from..to)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let separators = at(4) == Some(b'-')
        && at(7) == Some(b'-')
        && matches!(at(10), Some(b'T' | b't'))
        && at(13) == Some(b':')
        && at(16) == Some(b':');
    if !separators {
        return None;
    }
    let (year, month, day) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    let (hour, minute, second) = (digits(11, 13)?, digits(14, 16)?, digits(17, 19)?);
    if !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let mut rest = text.get(19..)?;
    let mut millis = 0;
    if let Some(fraction) = rest.strip_prefix('.') {
        let len = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if len == 0 {
            return None;
        }
        let first = fraction.get(..len.min(3))?;
        millis = first.parse::<i64>().ok()? * 10_i64.pow(3 - u32::try_from(first.len()).ok()?);
        rest = fraction.get(len..)?;
    }
    let offset_min = offset_minutes(rest)?;
    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_min * 60;
    u64::try_from(seconds * 1000 + millis).ok()
}

/// The minutes east of UTC of an RFC 3339 offset: `Z`, `z` or `±hh:mm`.
fn offset_minutes(offset: &str) -> Option<i64> {
    if matches!(offset, "Z" | "z") {
        return Some(0);
    }
    let sign = match offset.as_bytes().first() {
        Some(b'+') => 1,
        Some(b'-') => -1,
        _ => return None,
    };
    if offset.len() != 6 || offset.as_bytes().get(3) != Some(&b':') {
        return None;
    }
    let (h, m) = (
        offset.get(1..3)?.parse::<i64>().ok()?,
        offset.get(4..6)?.parse::<i64>().ok()?,
    );
    if h > 23 || m > 59 {
        return None;
    }
    Some(sign * (h * 60 + m))
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Days since 1970-01-01, after Howard Hinnant's `days_from_civil`.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_parse_as_rfc_3339() {
        assert_eq!(unix_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(unix_ms("2026-03-02T09:00:00Z"), Some(1_772_442_000_000));
        assert_eq!(unix_ms("2026-03-02T09:00:00.25Z"), Some(1_772_442_000_250));
        assert_eq!(
            unix_ms("2026-03-02T09:00:00.123456Z"),
            Some(1_772_442_000_123)
        );
        assert_eq!(
            unix_ms("2026-03-02T10:00:00+01:00"),
            Some(1_772_442_000_000)
        );
        assert_eq!(unix_ms("2024-02-29T00:00:00Z"), Some(1_709_164_800_000));
        for bad in [
            "",
            "2026-03-02",
            "2026-03-02T09:00:00",
            "2026-13-02T09:00:00Z",
            "2026-02-29T09:00:00Z",
            "2026-03-02T24:00:00Z",
            "2026-03-02T09:00:00.Z",
            "2026-03-02T09:00:00+0100",
            "1969-12-31T23:59:59Z",
            "+026-03-02T09:00:00Z",
        ] {
            assert_eq!(unix_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn item_ids_carry_their_kind() {
        let id = item_id(Kind::Alert, &["HttpErrorRateHigh", "Fehlerquote"]);
        assert_eq!(Kind::of_item(&id), Some(Kind::Alert));
        assert_ne!(
            item_id(Kind::Alert, &["ab", "c"]),
            item_id(Kind::Alert, &["a", "bc"])
        );
        assert_eq!(Kind::of_item("alert-xyz"), None);
        assert_eq!(Kind::of_item("deploy-0123456789abcdef"), None);
    }

    #[test]
    fn a_cursor_round_trips() {
        let at = Position {
            mine: false,
            at_ms: 42,
            id: "task-0123456789abcdef".into(),
        };
        assert_eq!(Position::decode(&at.encode()), Some(at));
        for bad in ["", "x.1.a", "m..a", "m.1.", "m.-1.a", "m.1"] {
            assert_eq!(Position::decode(bad), None, "{bad}");
        }
    }

    fn act(key: &str, item: &str, verb: Verb, at_ms: u64, since_ms: u64) -> Act {
        Act {
            key: key.to_owned(),
            item: item.to_owned(),
            verb,
            at_ms,
            since_ms,
        }
    }

    #[test]
    fn trimming_keeps_the_marks_longest() {
        let mut ledger = Ledger::default();
        ledger.take(&act("keep", "kept", Verb::Ignore, 0, 0));
        for i in 0..LEDGER_MAX {
            ledger.take(&act(&format!("k{i}"), "busy", Verb::Done, 1, 0));
        }
        assert_eq!(ledger.actions().len(), LEDGER_MAX);
        assert!(ledger.mark("kept").is_some(), "the only mark of its item");
        assert_eq!(ledger.latest("busy").map(|a| a.key.as_str()), Some("k499"));
        let mut marks = Ledger::default();
        for i in 0..=LEDGER_MAX {
            marks.take(&act(&format!("k{i}"), &format!("i{i}"), Verb::Done, 1, 0));
        }
        assert!(
            marks.mark("i0").is_none(),
            "with only marks, the oldest goes"
        );
        assert!(marks.mark("i1").is_some());
    }

    #[test]
    fn the_ledger_never_gives_an_id_twice() {
        let mut ledger = Ledger::default();
        assert_eq!(
            ledger.take(&act("k1", "i", Verb::Done, 1, 1)),
            Taken::New("a0".into())
        );
        let stored = Ledger::from_parts(0, ledger.actions().to_vec());
        assert_eq!(stored.next(), 1);
        let mut stored = stored;
        assert_eq!(
            stored.take(&act("k2", "i", Verb::Ignore, 2, 1)),
            Taken::New("a1".into())
        );
    }
}
