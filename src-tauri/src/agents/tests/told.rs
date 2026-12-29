//! News is told once, and none gets lost.

use serde_json::json;

use super::{done, host, spawn, PARENT};
use crate::agents::fake::FakeHost;
use crate::agents::notices::attach;
use crate::agents::{service, watcher};

#[derive(Debug, Clone, Copy, PartialEq)]
enum Told {
    ByLine,
    ByStatus,
    ByRead,
    NotYet,
}

const TOLD: [Told; 4] = [Told::ByLine, Told::ByStatus, Told::ByRead, Told::NotYet];
const NOTE: &str = "has not connected";

fn tell(host: &FakeHost, id: &str, how: Told) {
    match how {
        Told::ByLine => host.type_queued(PARENT),
        Told::ByStatus => drop(service::status(host, PARENT, id).unwrap()),
        Told::ByRead => drop(service::read(host, PARENT, id, None).unwrap()),
        Told::NotYet => {}
    }
}

fn after(host: &FakeHost, seconds: u64) {
    watcher::tick(host);
    host.advance(seconds);
    watcher::tick(host);
}

/// The reply names the missing tool once, whatever was told before.
fn replies_name_the_tool(host: &FakeHost, id: &str) {
    assert_eq!(attach(host, PARENT, json!({}))["no_report_tool"][0]["id"], json!(id));
    assert_eq!(attach(host, PARENT, json!({})), json!({}));
}

#[test]
fn a_waiting_stop_before_the_grace_ends_is_told_once() {
    for how in TOLD {
        let host = host();
        let id = spawn(&host, "t");
        host.set_waiting(&id, true);
        after(&host, 20);
        assert_eq!(host.queued_for(PARENT).len(), 1, "{how:?}");
        tell(&host, &id, how);
        host.advance(40);
        watcher::tick(&host);
        let queued = host.queued_for(PARENT);
        if how == Told::NotYet {
            assert!(queued.len() == 1 && queued[0].contains(NOTE), "{how:?}: {queued:?}");
        } else {
            assert!(queued.is_empty(), "{how:?}: told again: {queued:?}");
        }
        replies_name_the_tool(&host, &id);
    }
}

#[test]
fn a_waiting_stop_after_the_grace_ended_is_told_once_and_names_the_tool() {
    for how in TOLD {
        let host = host();
        let id = spawn(&host, "t");
        host.work(&id);
        after(&host, 30);
        host.work(&id);
        after(&host, 30);
        assert!(host.queued_for(PARENT).is_empty(), "{how:?}: still at work");
        host.set_waiting(&id, true);
        after(&host, 20);
        let queued = host.queued_for(PARENT);
        assert!(queued.len() == 1 && queued[0].contains(NOTE), "{how:?}: {queued:?}");
        tell(&host, &id, how);
        after(&host, 100);
        assert_eq!(host.queued_for(PARENT).len(), usize::from(matches!(how, Told::NotYet)), "{how:?}");
    }
}

/// A quiet stop takes 60 s, so the grace has always ended by then, at the latest in the same pass.
#[test]
fn a_quiet_stop_as_or_after_the_grace_ends_is_told_once_and_names_the_tool() {
    for (delay, how) in [0, 30].into_iter().flat_map(|delay| TOLD.map(|how| (delay, how))) {
        let host = host();
        let id = spawn(&host, "t");
        watcher::tick(&host);
        host.advance(delay);
        host.print(&id);
        watcher::tick(&host);
        host.advance(60);
        watcher::tick(&host);
        let queued = host.queued_for(PARENT);
        assert!(queued.len() == 1 && queued[0].contains(NOTE) && queued[0].contains("quiet"), "{how:?}: {queued:?}");
        tell(&host, &id, how);
        after(&host, 100);
        assert_eq!(host.queued_for(PARENT).len(), usize::from(matches!(how, Told::NotYet)), "{how:?}");
    }
}

#[test]
fn a_send_hands_over_an_unread_report_once() {
    let host = host();
    let id = spawn(&host, "t");
    service::report(&host, &id, done("first")).unwrap();
    let reply = service::send(&host, PARENT, &id, "go on").unwrap();
    assert_eq!(reply, json!({ "sent": true, "unread_report": { "status": "done", "summary": "first" } }));
    assert_eq!(service::send(&host, PARENT, &id, "more").unwrap(), json!({ "sent": true }));
}

#[test]
fn a_report_that_was_read_is_not_handed_over_again() {
    let host = host();
    let id = spawn(&host, "t");
    service::report(&host, &id, done("first")).unwrap();
    service::status(&host, PARENT, &id).unwrap();
    assert_eq!(service::send(&host, PARENT, &id, "go on").unwrap(), json!({ "sent": true }));
    service::report(&host, &id, done("first")).unwrap();
    let reply = service::send(&host, PARENT, &id, "go on").unwrap();
    assert_eq!(reply["unread_report"]["summary"], "first", "the same words in a new report are unread");
}

#[test]
fn another_terminals_reading_or_a_failed_send_loses_nothing() {
    let host = host();
    let middle = spawn(&host, "m");
    host.place(300, &middle, "/work/repo");
    let leaf = super::spawn_under(&host, &middle, "leaf");
    service::report(&host, &leaf, done("deep")).unwrap();
    service::status(&host, PARENT, &leaf).unwrap();
    host.state().line_error = Some(crate::terminal::LineError::Confirming);
    assert!(service::send(&host, &middle, &leaf, "x").is_err());
    host.state().line_error = None;
    let reply = service::send(&host, &middle, &leaf, "x").unwrap();
    assert_eq!(reply["unread_report"]["summary"], "deep");
}
