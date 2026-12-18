//! The organisation's pulse record under `pulse.<org>`: everything
//! `GET /api/v1/pulse` answers from, so that a pulse in which nothing
//! changed costs one key-value read.
//!
//! ```json
//! { "channels": { "c-shop": 812 }, "offen": 41, "stream": 4411,
//!   "refreshedMs": 1772442000000,
//!   "delivery": { "down": false, "okMs": …, "rev": "…", "platformView": false, "projects": [ { "id": "shop" } ] },
//!   "insight": { "down": false, "okMs": …, "alerts": "…", "tasks": "…" },
//!   "people": { "u-mara": { "reads": 3, "counts": { "mine": 3, "others": 1,
//!     "waiting": ["c-shop"], "basis": "…", "atMs": …, "untilMs": … } } } }
//! ```
//!
//! | Field | Written by |
//! |---|---|
//! | `channels`, `stream` | every send ([`ChatStore::send`]): the channel's last position, the organisation's last stream sequence (where an export ends) |
//! | `offen` | every Offen write ([`super::offen`]) |
//! | `refreshedMs`, `delivery`, `insight` | the refresh: at most every [`REFRESH_MS`] per organisation, whichever pulse comes first after that takes it by compare-and-set of `refreshedMs` ([`ChatStore::take_refresh`]), reads `delivery.projects`, `insight.alerts` and `insight.tasks`, and stores their revisions ([`ChatStore::store_refresh`]) |
//! | `people.<user>.reads` | a read cursor that moved ([`ChatStore::mark_read`]) |
//! | `people.<user>.counts` | the user's own pulse, when the counts' `basis` (the Offen revision and the insight revisions) moved or `untilMs` passed ([`ChatStore::store_counts`]) |
//!
//! No memory between requests and no background task: the record is the
//! only state. The revisions a refresh stores are what the refreshing
//! user's session reads; a source that user may not read keeps the last
//! revision another user stored (the platform's own project, owner tasks).
//! Fields this build does not know are kept as they are.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::store::{Backoff, ChatStore, Versioned};
use super::{ChatError, pulse_key};
use crate::kit::Host;

/// How often the revisions of `delivery` and `insight` are read again,
/// per organisation, at most.
pub const REFRESH_MS: u64 = 15_000;

/// A source whose last answer is older than this is `stale`: four
/// refreshes missed.
pub const STALE_MS: u64 = 4 * REFRESH_MS;

/// How long a user's counts stand without a change of their basis: they
/// are counted again after it, which catches what a refresh with another
/// user's view did not see.
pub const COUNTS_MAX_AGE_MS: u64 = 60_000;

/// The most people the record keeps: past it, the one counted longest
/// ago leaves (and is counted again on their next pulse).
pub const PEOPLE_MAX: usize = 200;

/// See the [module](self).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseRecord {
    /// The last position per channel id.
    #[serde(default)]
    pub channels: BTreeMap<String, u64>,
    /// Raised by every write to Offen in the organisation
    /// ([`super::offen::OffenStore`]): an action, a Rückgängig, a mention.
    #[serde(default)]
    pub offen: u64,
    /// The newest stream sequence of the organisation's messages.
    #[serde(default)]
    pub stream: u64,
    /// When a pulse last took the refresh, in Unix milliseconds.
    #[serde(default)]
    pub refreshed_ms: u64,
    /// What the last refresh read of `delivery`.
    #[serde(default)]
    pub delivery: DeliveryFacts,
    /// What the last refresh read of `insight`.
    #[serde(default)]
    pub insight: InsightFacts,
    /// Per user id.
    #[serde(default)]
    pub people: BTreeMap<String, Person>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// `delivery` as the last refresh read it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryFacts {
    /// The last read got no answer.
    #[serde(default)]
    pub down: bool,
    /// When a read last answered, in Unix milliseconds; 0 before the first.
    #[serde(default)]
    pub ok_ms: u64,
    /// The revision of `delivery.projects`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rev: Option<String>,
    /// [`rev`](Self::rev) was read by a session with
    /// `console.platform.view`. Two views may share a revision, so a
    /// refresh passes it as `ifRev` only from the same view.
    #[serde(default)]
    pub platform_view: bool,
    /// The projects, in `delivery`'s order: one channel each.
    #[serde(default)]
    pub projects: Vec<ProjectFact>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// A project as the pulse needs it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFact {
    /// Its id.
    pub id: String,
    /// The platform's own project, which only `console.platform.view`
    /// sees.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub platform: bool,
}

/// `insight` as the last refresh read it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightFacts {
    /// The last read got no answer.
    #[serde(default)]
    pub down: bool,
    /// When a read last answered, in Unix milliseconds; 0 before the first.
    #[serde(default)]
    pub ok_ms: u64,
    /// The revision of `insight.alerts`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alerts: Option<String>,
    /// The revision of `insight.tasks`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<String>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// One user's part of the record.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    /// Raised by every read cursor of theirs that moved.
    #[serde(default)]
    pub reads: u64,
    /// Their Offen counts, as their last pulse counted them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counts: Option<Counts>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// A user's Offen counts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// Open items with them.
    pub mine: u32,
    /// Open items with others.
    pub others: u32,
    /// The channels where something of theirs is open, sorted.
    #[serde(default)]
    pub waiting: Vec<String>,
    /// [`PulseRecord::basis`] when they were counted.
    pub basis: String,
    /// When they were counted, in Unix milliseconds.
    pub at_ms: u64,
    /// When they must be counted again at the latest: the next re-check of
    /// an item they marked done, or [`COUNTS_MAX_AGE_MS`] after `at_ms`.
    pub until_ms: u64,
}

/// What a refresh read of one source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Seen<T> {
    /// A new answer at `rev`.
    Fresh {
        /// The source's revision.
        rev: String,
        /// What the record keeps of it.
        value: T,
    },
    /// The source's revision has not moved.
    Same,
    /// The refreshing session may not read the source: the record keeps
    /// what it has.
    Skipped,
    /// The source did not answer.
    Failed,
}

/// What a refresh read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refresh {
    /// `delivery.projects`.
    pub projects: Seen<Vec<ProjectFact>>,
    /// The refreshing session sees the platform's own project; without it,
    /// the record keeps the platform projects it has.
    pub sees_platform: bool,
    /// `insight.alerts`.
    pub alerts: Seen<()>,
    /// `insight.tasks`.
    pub tasks: Seen<()>,
}

impl PulseRecord {
    /// Whether the refresh is due at `now_ms`: [`REFRESH_MS`] after the
    /// last, either way, so a clock that went back does not stop it.
    pub fn refresh_due(&self, now_ms: u64) -> bool {
        now_ms.abs_diff(self.refreshed_ms) >= REFRESH_MS
    }

    /// What a user's counts depend on, besides time: the Offen revision
    /// and the insight revisions.
    pub fn basis(&self) -> String {
        let parts = (
            self.offen,
            self.insight.alerts.as_deref().unwrap_or_default(),
            self.insight.tasks.as_deref().unwrap_or_default(),
        );
        serde_json::to_string(&parts).unwrap_or_default()
    }

    /// `user`'s counts if they stand at `now_ms`.
    pub fn counts_of(&self, user: &str, now_ms: u64) -> Option<&Counts> {
        let counts = self.people.get(user)?.counts.as_ref()?;
        (counts.basis == self.basis() && now_ms < counts.until_ms).then_some(counts)
    }

    /// Raises `user`'s `reads`.
    pub fn read_by(&mut self, user: &str) {
        let person = self.people.entry(user.to_owned()).or_default();
        person.reads = person.reads.saturating_add(1);
        self.bound(user);
    }

    /// Stores `refresh`, read at `now_ms`.
    pub fn refreshed(&mut self, refresh: &Refresh, now_ms: u64) {
        let delivery = &mut self.delivery;
        match &refresh.projects {
            Seen::Fresh { rev, value } => {
                let mut projects = value.clone();
                if !refresh.sees_platform {
                    projects.retain(|project| !project.platform);
                    projects.extend(delivery.projects.iter().filter(|p| p.platform).cloned());
                }
                delivery.projects = projects;
                delivery.rev = Some(rev.clone());
                delivery.platform_view = refresh.sees_platform;
                delivery.down = false;
                delivery.ok_ms = now_ms;
            }
            Seen::Same => {
                delivery.down = false;
                delivery.ok_ms = now_ms;
            }
            Seen::Skipped => {}
            Seen::Failed => delivery.down = true,
        }
        let insight = &mut self.insight;
        let reads = [&refresh.alerts, &refresh.tasks];
        if reads.iter().any(|seen| matches!(seen, Seen::Failed)) {
            insight.down = true;
        } else if reads.iter().any(|seen| !matches!(seen, Seen::Skipped)) {
            insight.down = false;
            insight.ok_ms = now_ms;
        }
        if let Seen::Fresh { rev, .. } = &refresh.alerts {
            insight.alerts = Some(rev.clone());
        }
        if let Seen::Fresh { rev, .. } = &refresh.tasks {
            insight.tasks = Some(rev.clone());
        }
    }

    /// Keeps at most [`PEOPLE_MAX`] people, never `keep`: the one counted
    /// longest ago leaves first.
    fn bound(&mut self, keep: &str) {
        while self.people.len() > PEOPLE_MAX {
            let oldest = self
                .people
                .iter()
                .filter(|(id, _)| *id != keep)
                .min_by_key(|(_, person)| person.counts.as_ref().map_or(0, |c| c.at_ms))
                .map(|(id, _)| id.clone());
            match oldest {
                Some(id) => self.people.remove(&id),
                None => break,
            };
        }
    }
}

#[expect(
    clippy::multiple_inherent_impl,
    reason = "the chat store's methods sit with their part: the export in export.rs, the pulse record in pulse.rs"
)]
impl<H: Host, B: Backoff> ChatStore<H, B> {
    /// Takes the refresh at `now_ms` if it is due, by compare-and-set from
    /// `read`, the record as the request read it: `true` for exactly one
    /// of the requests that race for it. Answers the record as it stands.
    pub async fn take_refresh(
        &self,
        org: &str,
        read: Versioned<PulseRecord>,
        now_ms: u64,
    ) -> Result<(bool, Versioned<PulseRecord>), ChatError> {
        let mut taken = false;
        let record = self
            .change_from(&pulse_key(org)?, Some(read), |record: &mut PulseRecord| {
                taken = record.refresh_due(now_ms);
                if taken {
                    record.refreshed_ms = now_ms;
                }
                Ok(taken)
            })
            .await?;
        Ok((taken, record))
    }

    /// Stores what a refresh read at `now_ms`, starting from `read`.
    pub async fn store_refresh(
        &self,
        org: &str,
        read: Versioned<PulseRecord>,
        refresh: &Refresh,
        now_ms: u64,
    ) -> Result<Versioned<PulseRecord>, ChatError> {
        self.change_from(&pulse_key(org)?, Some(read), |record: &mut PulseRecord| {
            record.refreshed(refresh, now_ms);
            Ok(true)
        })
        .await
    }

    /// Stores `user`'s `counts`, starting from `read`.
    pub async fn store_counts(
        &self,
        org: &str,
        user: &str,
        read: Versioned<PulseRecord>,
        counts: &Counts,
    ) -> Result<Versioned<PulseRecord>, ChatError> {
        self.change_from(&pulse_key(org)?, Some(read), |record: &mut PulseRecord| {
            record.people.entry(user.to_owned()).or_default().counts = Some(counts.clone());
            record.bound(user);
            Ok(true)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(id: &str, platform: bool) -> ProjectFact {
        ProjectFact {
            id: id.into(),
            platform,
        }
    }

    #[test]
    fn the_refresh_is_due_every_fifteen_seconds_either_way() {
        let record = PulseRecord {
            refreshed_ms: 100_000,
            ..PulseRecord::default()
        };
        assert!(!record.refresh_due(100_000));
        assert!(!record.refresh_due(114_999));
        assert!(record.refresh_due(115_000));
        assert!(record.refresh_due(85_000), "a clock that went back");
        assert!(PulseRecord::default().refresh_due(REFRESH_MS));
    }

    #[test]
    fn a_refresh_without_the_platform_view_keeps_the_platform_project() {
        let mut record = PulseRecord::default();
        let all = Refresh {
            projects: Seen::Fresh {
                rev: "r1".into(),
                value: vec![project("plattform", true), project("shop", false)],
            },
            sees_platform: true,
            alerts: Seen::Fresh {
                rev: "a1".into(),
                value: (),
            },
            tasks: Seen::Fresh {
                rev: "t1".into(),
                value: (),
            },
        };
        record.refreshed(&all, 5);
        let partial = Refresh {
            projects: Seen::Fresh {
                rev: "r2".into(),
                value: vec![project("shop", false), project("lager", false)],
            },
            sees_platform: false,
            alerts: Seen::Same,
            tasks: Seen::Skipped,
        };
        record.refreshed(&partial, 9);
        assert_eq!(
            record.delivery.projects,
            [
                project("shop", false),
                project("lager", false),
                project("plattform", true)
            ]
        );
        assert_eq!(record.delivery.rev.as_deref(), Some("r2"));
        assert_eq!(record.insight.alerts.as_deref(), Some("a1"));
        assert_eq!(record.insight.tasks.as_deref(), Some("t1"), "kept");
        assert!(!record.insight.down);
        assert_eq!(record.insight.ok_ms, 9);
    }

    #[test]
    fn a_failed_source_keeps_its_revisions_and_says_so() {
        let mut record = PulseRecord::default();
        record.delivery.rev = Some("r1".into());
        record.delivery.ok_ms = 3;
        record.refreshed(
            &Refresh {
                projects: Seen::Failed,
                sees_platform: true,
                alerts: Seen::Same,
                tasks: Seen::Failed,
            },
            7,
        );
        assert!(record.delivery.down);
        assert_eq!(record.delivery.ok_ms, 3);
        assert_eq!(record.delivery.rev.as_deref(), Some("r1"));
        assert!(record.insight.down);
    }

    #[test]
    fn counts_stand_until_their_basis_moves_or_their_time_is_up() {
        let mut record = PulseRecord::default();
        let counts = Counts {
            basis: record.basis(),
            until_ms: 50,
            ..Counts::default()
        };
        record.people.entry("u".into()).or_default().counts = Some(counts);
        assert!(record.counts_of("u", 49).is_some());
        assert!(record.counts_of("u", 50).is_none());
        record.offen += 1;
        assert!(record.counts_of("u", 0).is_none());
        assert!(record.counts_of("v", 0).is_none());
    }

    #[test]
    fn the_record_keeps_at_most_its_people_and_never_the_one_writing() {
        let mut record = PulseRecord::default();
        for (i, at_ms) in (0..PEOPLE_MAX).zip(10_u64..) {
            let counts = Counts {
                at_ms,
                ..Counts::default()
            };
            record.people.entry(format!("u{i}")).or_default().counts = Some(counts);
        }
        record.read_by("new");
        assert_eq!(record.people.len(), PEOPLE_MAX);
        assert!(record.people.contains_key("new"));
        assert!(!record.people.contains_key("u0"), "counted longest ago");
    }

    #[test]
    fn unknown_fields_are_kept() {
        let text = r#"{"channels":{},"offen":0,"later":1,"people":{"u":{"reads":1,"x":2}}}"#;
        let record: PulseRecord = serde_json::from_str(text).unwrap();
        let back = serde_json::to_value(&record).unwrap();
        assert_eq!(back["later"], 1);
        assert_eq!(back["people"]["u"]["x"], 2);
    }
}
