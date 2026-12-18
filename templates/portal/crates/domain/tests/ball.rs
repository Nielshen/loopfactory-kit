//! Properties of the Offen projection and the item life cycle, over random
//! sources, actions and times.

use portal_domain::ball::{
    Act, AlertFact, AlertState, Finding, Holder, Item, Kind, Ledger, Position, Severity, Taken,
    TaskFact, Undo, Verb, alert_findings, page, project, task_findings,
};
use portal_domain::reason::{ALERT_RECHECK_MS, Reason};
use proptest::prelude::*;

const H: u64 = 3_600_000;

fn severity() -> impl Strategy<Value = Severity> {
    prop_oneof![
        Just(Severity::Info),
        Just(Severity::Warn),
        Just(Severity::Bad)
    ]
}

fn state() -> impl Strategy<Value = AlertState> {
    prop_oneof![
        Just(AlertState::Pending),
        Just(AlertState::Firing),
        Just(AlertState::Resolved)
    ]
}

/// Alerts from few rules, titles and projects, so that groups form.
fn alerts() -> impl Strategy<Value = Vec<AlertFact>> {
    prop::collection::vec(
        (
            0u8..3,
            0u8..2,
            severity(),
            state(),
            prop::option::of(0u8..4),
            0u64..20,
            any::<bool>(),
        ),
        0..24,
    )
    .prop_map(|rows| {
        rows.into_iter()
            .enumerate()
            .map(
                |(i, (rule, title, severity, state, project, since, silenced))| AlertFact {
                    id: format!("a-{i}"),
                    rule: format!("Rule{rule}"),
                    title: format!("Title {title}"),
                    severity,
                    state,
                    project: project.map(|p| format!("p{p}")),
                    since_ms: since * H,
                    silenced,
                },
            )
            .collect()
    })
}

fn firing(rule: &str, project: &str, since_ms: u64) -> AlertFact {
    AlertFact {
        id: format!("{rule}-{project}"),
        rule: rule.into(),
        title: "Fehlerquote erhöht".into(),
        severity: Severity::Bad,
        state: AlertState::Firing,
        project: Some(project.into()),
        since_ms,
        silenced: false,
    }
}

/// One step in an alert item's life: an action, a Rückgängig of the
/// latest action, time passing, or the alert firing anew.
#[derive(Debug, Clone)]
enum Step {
    Act(u8),
    UndoLatest,
    Wait(u64),
    FireAgain,
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        (0u8..3).prop_map(Step::Act),
        Just(Step::UndoLatest),
        (0u64..6 * H).prop_map(Step::Wait),
        Just(Step::FireAgain),
    ]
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

fn verb(n: u8) -> Verb {
    match n {
        0 => Verb::Done,
        1 => Verb::Ignore,
        _ => Verb::Choose("ja".into()),
    }
}

fn shown(findings: &[Finding], ledger: &Ledger, now: u64) -> Vec<(String, Reason, u64)> {
    project(findings.to_vec(), ledger, now)
        .into_iter()
        .map(|item| (item.finding.id, item.reason, item.at_ms))
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 256,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    /// Each open alert is in exactly one item, an item per rule and title,
    /// whatever the projects; the order of the facts changes nothing.
    #[test]
    fn one_finding_across_projects_is_one_item(alerts in alerts(), seed in any::<u64>()) {
        let findings = alert_findings(&alerts);
        let open: Vec<&AlertFact> = alerts.iter().filter(|a| a.is_open()).collect();
        let mut groups: Vec<(&str, &str)> = open.iter().map(|a| (a.rule.as_str(), a.title.as_str())).collect();
        groups.sort_unstable();
        groups.dedup();
        prop_assert_eq!(findings.len(), groups.len());
        for finding in &findings {
            let lead = alerts.get(finding.lead);
            prop_assert!(lead.is_some_and(AlertFact::is_open));
            let members: Vec<&AlertFact> = open
                .iter()
                .copied()
                .filter(|a| lead.is_some_and(|l| l.rule == a.rule && l.title == a.title))
                .collect();
            let mut projects: Vec<String> = members.iter().filter_map(|a| a.project.clone()).collect();
            projects.sort();
            projects.dedup();
            prop_assert_eq!(&finding.projects, &projects);
            prop_assert_eq!(finding.since_ms, members.iter().map(|a| a.since_ms).max().unwrap_or(0));
            prop_assert_eq!(finding.opened_ms, members.iter().map(|a| a.since_ms).min().unwrap_or(0));
            prop_assert_eq!(Kind::of_item(&finding.id), Some(Kind::Alert));
        }
        let mut shuffled = alerts.clone();
        let len = shuffled.len().max(1);
        shuffled.rotate_left(usize::try_from(seed).unwrap_or(0) % len);
        shuffled.reverse();
        let again = alert_findings(&shuffled);
        let ids = |f: &[Finding]| f.iter().map(|f| (f.id.clone(), f.projects.clone(), f.since_ms, f.opened_ms)).collect::<Vec<_>>();
        prop_assert_eq!(ids(&findings), ids(&again));
    }

    /// The life of one alert item against a model of it: without a mark it
    /// shows with its source's reason; done or a choice hides it until the
    /// re-check or until it fires again; ignore until it fires again; it
    /// only ever comes back as "wieder offen"; Rückgängig gives what the
    /// ledger without the action gives.
    #[test]
    fn the_item_life_cycle(steps in prop::collection::vec(step(), 0..40)) {
        let mut now = 10 * H;
        let mut since = 9 * H;
        let mut ledger = Ledger::default();
        let mut keys = 0u32;
        for step in steps {
            match step {
                Step::Act(n) => {
                    let finding = alert_findings(&[firing("R", "shop", since)]);
                    let id = finding.first().map_or_default(|f| f.id.clone());
                    keys += 1;
                    let taken = ledger.take(&act(&format!("k{keys}"), &id, verb(n), now, since));
                    prop_assert!(matches!(taken, Taken::New(_)));
                }
                Step::UndoLatest => {
                    let Some(latest) = ledger.actions().iter().rev().find(|a| !a.undone).cloned() else { continue };
                    let without = Ledger::from_parts(ledger.next(), ledger.actions().iter().filter(|a| a.id != latest.id).cloned().collect());
                    prop_assert_eq!(ledger.undo(&latest.item, &latest.id), Undo::Undone);
                    prop_assert_eq!(ledger.undo(&latest.item, &latest.id), Undo::Already);
                    let findings = alert_findings(&[firing("R", "shop", since)]);
                    prop_assert_eq!(shown(&findings, &ledger, now), shown(&findings, &without, now));
                }
                Step::Wait(ms) => now += ms,
                Step::FireAgain => {
                    now += 1;
                    since = now;
                }
            }
            let findings = alert_findings(&[firing("R", "shop", since)]);
            let id = findings.first().map_or_default(|f| f.id.clone());
            let items = shown(&findings, &ledger, now);
            let expected = match ledger.latest(&id) {
                None => Some((Reason::Firing, since)),
                Some(mark) if since > mark.since_ms => Some((Reason::Reopened, since)),
                Some(mark) => {
                    let rechecked = now >= mark.at_ms + ALERT_RECHECK_MS;
                    (mark.verb != Verb::Ignore && rechecked)
                        .then_some((Reason::Reopened, mark.at_ms + ALERT_RECHECK_MS))
                }
            };
            prop_assert_eq!(items, expected.map(|(r, at)| (id.clone(), r, at)).into_iter().collect::<Vec<_>>());
        }
    }

    /// A key used again is one action, however often and whatever the
    /// time; another action under a used key changes nothing.
    #[test]
    fn a_replayed_action_is_one_action(repeats in 1usize..10, n in 0u8..3, later in 0u64..H) {
        let mut ledger = Ledger::default();
        let Taken::New(id) = ledger.take(&act("key-1", "alert-0123456789abcdef", verb(n), H, H)) else {
            return Err(TestCaseError::fail("not new"));
        };
        for _ in 0..repeats {
            prop_assert_eq!(
                ledger.take(&act("key-1", "alert-0123456789abcdef", verb(n), H + later, 2 * H)),
                Taken::Replayed(id.clone())
            );
        }
        prop_assert_eq!(ledger.take(&act("key-1", "alert-0123456789abcdef", verb((n + 1) % 3), H, H)), Taken::KeyReused);
        prop_assert_eq!(ledger.take(&act("key-1", "task-0123456789abcdef", verb(n), H, H)), Taken::KeyReused);
        prop_assert_eq!(ledger.actions().len(), 1);
        prop_assert_eq!(ledger.actions().first().map(|a| a.since_ms), Some(H));
    }

    /// Missing data creates or closes nothing: a source that is absent for
    /// a while hides its item and keeps its mark, so the item comes back
    /// as it was.
    #[test]
    fn an_absent_source_keeps_its_mark(gap in 0u64..3 * H) {
        let alert = [firing("R", "shop", H)];
        let findings = alert_findings(&alert);
        let id = findings.first().map_or_default(|f| f.id.clone());
        let mut ledger = Ledger::default();
        ledger.take(&act("k", &id, Verb::Done, 2 * H, H));
        let before = ledger.clone();
        prop_assert_eq!(project(Vec::new(), &ledger, 2 * H + gap), Vec::<Item>::new());
        prop_assert_eq!(&ledger, &before);
        prop_assert_eq!(shown(&findings, &ledger, 2 * H + gap), Vec::new());
    }

    /// Paging by cursor visits every item once, in order, for any limit;
    /// an item that leaves between two pages makes none of the others be
    /// skipped.
    #[test]
    fn pages_visit_every_item_once(alerts in alerts(), limit in 1usize..6, gone in any::<prop::sample::Index>()) {
        let mut findings = alert_findings(&alerts);
        findings.extend(task_findings(&[TaskFact { id: "t".into(), overdue: false, due_ms: 3 * H, project: None }]));
        if let Some(first) = findings.first_mut() {
            first.holder = Holder::Other("u-jonas".into());
        }
        let items = project(findings, &Ledger::default(), 40 * H);
        let mine: Vec<bool> = items.iter().map(Item::mine).collect();
        prop_assert!(mine.windows(2).all(|w| w.first() >= w.get(1)), "mine first");
        let ids = |items: &[Item]| items.iter().map(|i| i.finding.id.clone()).collect::<Vec<_>>();
        // Between two pages, one item that was not read yet leaves.
        let mut leaving = Some(ids(&items).get(gone.index(items.len().max(1))).cloned().unwrap_or_default());
        let mut current = items.clone();
        let mut removed = None;
        let mut seen = Vec::new();
        let mut after: Option<Position> = None;
        loop {
            let (slice, next) = page(&current, after.as_ref(), limit);
            seen.extend(ids(slice));
            let Some(next) = next else { break };
            if let Some(id) = leaving.take().filter(|id| !seen.contains(id)) {
                current.retain(|item| item.finding.id != id);
                removed = Some(id);
            }
            after = Position::decode(&next.encode());
            prop_assert_eq!(after.as_ref(), Some(&next));
        }
        let expected: Vec<String> = ids(&items).into_iter().filter(|id| Some(id) != removed.as_ref()).collect();
        prop_assert_eq!(seen, expected);
    }
}

#[test]
fn a_state_change_keeps_the_item_in_place() {
    let warn = AlertFact {
        severity: Severity::Warn,
        ..firing("R", "shop", H)
    };
    let bad = firing("R", "shop", H);
    let also_lager = [bad.clone(), firing("R", "lager", 2 * H)];
    let ids = |alerts: &[AlertFact]| -> Vec<String> {
        alert_findings(alerts).into_iter().map(|f| f.id).collect()
    };
    assert_eq!(ids(&[warn]), ids(&[bad]));
    assert_eq!(ids(&[firing("R", "shop", H)]), ids(&also_lager));
    let due = TaskFact {
        id: "t-1".into(),
        overdue: false,
        due_ms: H,
        project: None,
    };
    let overdue = TaskFact {
        overdue: true,
        ..due.clone()
    };
    let task = |t: TaskFact| {
        task_findings(&[t])
            .into_iter()
            .map(|f| (f.id, f.reason))
            .collect::<Vec<_>>()
    };
    let (due, overdue) = (task(due), task(overdue));
    assert_eq!(due.first().map(|d| &d.0), overdue.first().map(|o| &o.0));
    assert_eq!(due.first().map(|d| d.1), Some(Reason::Due));
    assert_eq!(overdue.first().map(|o| o.1), Some(Reason::Overdue));
}
