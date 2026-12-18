//! Why an item of Offen is with its holder, and whether it is open: the
//! item life cycle.
//!
//! An item opens with its source's reason: an alert fires, a task is due
//! or overdue, someone mentioned the holder. What the holder did last and
//! did not take back (their [`Mark`]) decides whether it stays open:
//!
//! | Mark | The item |
//! |---|---|
//! | none | open, with its source's reason |
//! | done or a choice | hidden for the holder; open again as [`Reason::Reopened`] once its source fires again (a newer `since`), or still fires after its re-check time ([`ALERT_RECHECK_MS`], [`TASK_RECHECK_MS`]; a mention has none) |
//! | ignored | hidden for the holder until its source fires again, then [`Reason::Reopened`] |
//!
//! Done is not resolved: the source's state still comes from the source,
//! and nothing here writes to the platform. Taking the mark back
//! (Rückgängig) gives the state the item would have without it.

/// Why an item is with its holder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Reason {
    /// The alert fires and nobody holds it.
    Firing,
    /// The task is due.
    Due,
    /// The task is past due.
    Overdue,
    /// Someone mentioned the holder.
    Mentioned,
    /// Done or ignored before, and its source fires again or still fires
    /// after its re-check ("wieder offen").
    Reopened,
}

/// How long an alert marked done stays hidden while it keeps firing: four
/// hours.
pub const ALERT_RECHECK_MS: u64 = 4 * 3_600_000;

/// How long an owner task marked done stays hidden while `insight` still
/// reports it: a day, so that the platform's next check can turn it green.
pub const TASK_RECHECK_MS: u64 = 24 * 3_600_000;

/// What the holder did with an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Settle {
    /// ✓: hidden until the re-check.
    Done,
    /// Ignorieren: hidden until the source fires again.
    Ignore,
    /// A quick answer: settles the item as done does.
    Choose,
}

/// The holder's last action on an item that is not taken back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mark {
    /// What they did.
    pub settle: Settle,
    /// When, in Unix milliseconds.
    pub at_ms: u64,
    /// The source's `since` they saw then, in Unix milliseconds: a later
    /// one means the source fired again.
    pub since_ms: u64,
}

/// Whether an item is open for its holder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// Open, with its reason and when it became open (or open again), in
    /// Unix milliseconds.
    Open {
        /// Why.
        reason: Reason,
        /// Since when.
        at_ms: u64,
    },
    /// Hidden for the holder.
    Hidden,
}

/// What an item's source says of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Source {
    /// The reason it gives.
    pub reason: Reason,
    /// When the item opened.
    pub opened_ms: u64,
    /// Since when the source fires.
    pub since_ms: u64,
    /// The re-check time of the item's kind; `None`: no re-check.
    pub recheck_ms: Option<u64>,
}

/// The status at `now_ms` of an item with `source`, given the holder's
/// `mark`. See the [module](self).
pub fn status(source: Source, mark: Option<&Mark>, now_ms: u64) -> Status {
    let Source {
        reason,
        opened_ms,
        since_ms,
        recheck_ms,
    } = source;
    let Some(mark) = mark else {
        return Status::Open {
            reason,
            at_ms: opened_ms,
        };
    };
    if since_ms > mark.since_ms {
        return Status::Open {
            reason: Reason::Reopened,
            at_ms: since_ms,
        };
    }
    let recheck = match (mark.settle, recheck_ms) {
        (Settle::Done | Settle::Choose, Some(after)) => mark.at_ms.saturating_add(after),
        (Settle::Ignore, _) | (_, None) => return Status::Hidden,
    };
    if now_ms >= recheck {
        Status::Open {
            reason: Reason::Reopened,
            at_ms: recheck,
        }
    } else {
        Status::Hidden
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: u64 = 3_600_000;

    fn source(reason: Reason, opened_ms: u64, since_ms: u64, recheck_ms: Option<u64>) -> Source {
        Source {
            reason,
            opened_ms,
            since_ms,
            recheck_ms,
        }
    }

    fn mark(settle: Settle, at_ms: u64, since_ms: u64) -> Mark {
        Mark {
            settle,
            at_ms,
            since_ms,
        }
    }

    #[test]
    fn without_a_mark_the_source_s_reason_stands() {
        let open = status(source(Reason::Firing, 5, 10, Some(H)), None, 99 * H);
        assert_eq!(
            open,
            Status::Open {
                reason: Reason::Firing,
                at_ms: 5
            }
        );
    }

    #[test]
    fn done_hides_until_the_recheck_then_reopens() {
        let done = mark(Settle::Done, 10 * H, 9 * H);
        let at = |now| {
            status(
                source(Reason::Firing, 9 * H, 9 * H, Some(4 * H)),
                Some(&done),
                now,
            )
        };
        assert_eq!(at(10 * H), Status::Hidden);
        assert_eq!(at(14 * H - 1), Status::Hidden);
        assert_eq!(
            at(14 * H),
            Status::Open {
                reason: Reason::Reopened,
                at_ms: 14 * H
            }
        );
    }

    #[test]
    fn firing_again_reopens_at_once() {
        let done = mark(Settle::Done, 10 * H, 9 * H);
        let again = status(
            source(Reason::Firing, 9 * H, 11 * H, Some(4 * H)),
            Some(&done),
            11 * H,
        );
        assert_eq!(
            again,
            Status::Open {
                reason: Reason::Reopened,
                at_ms: 11 * H
            }
        );
    }

    #[test]
    fn ignore_and_a_mention_have_no_recheck() {
        let ignored = mark(Settle::Ignore, H, H);
        assert_eq!(
            status(
                source(Reason::Firing, H, H, Some(H)),
                Some(&ignored),
                99 * H
            ),
            Status::Hidden
        );
        let done = mark(Settle::Done, H, H);
        assert_eq!(
            status(source(Reason::Mentioned, H, H, None), Some(&done), 99 * H),
            Status::Hidden
        );
    }

    #[test]
    fn a_choice_settles_as_done_does() {
        let chosen = mark(Settle::Choose, H, H);
        assert_eq!(
            status(source(Reason::Due, H, H, Some(H)), Some(&chosen), 2 * H),
            Status::Open {
                reason: Reason::Reopened,
                at_ms: 2 * H
            }
        );
    }
}
