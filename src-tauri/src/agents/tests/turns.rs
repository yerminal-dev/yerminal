//! A follow-up instruction: the sub-agent runs again and its next end is announced again.

use std::time::Duration;

use serde_json::json;

use super::{block_on, done, host, spawn, PARENT};
use crate::agents::host::AgentHost;
use crate::agents::service::{self, STATUS_EVENT};
use crate::agents::{watcher, AgentError};
use crate::terminal::LineError;

#[test]
fn a_send_after_a_report_starts_a_new_turn() {
    let host = host();
    let id = spawn(&host, "t");
    service::report(&host, &id, done("first")).unwrap();
    service::send(&host, PARENT, &id, "go on").unwrap();
    let view = service::status(&host, PARENT, &id).unwrap();
    assert_eq!(view["status"], "running");
    assert_eq!(view.get("report"), None);
    assert_eq!(view["previous_report"]["summary"], "first");
    assert_eq!(
        host.events_named(STATUS_EVENT).last().unwrap(),
        &json!({ "id": id, "status": "running" })
    );
    assert!(host.queued_for(PARENT).is_empty());
    let reporter = host.clone();
    let child = id.clone();
    let thread = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        service::report(&reporter, &child, done("second")).unwrap();
    });
    let reply = block_on(service::wait(&host, PARENT, None, Duration::from_secs(20))).unwrap();
    thread.join().unwrap();
    assert_eq!(reply["done"][0]["report"]["summary"], "second");
    assert_eq!(reply["done"][0]["previous_report"]["summary"], "first");
    service::send(&host, PARENT, &id, "again").unwrap();
    service::report(&host, &id, done("third")).unwrap();
    assert_eq!(host.queued_for(PARENT).len(), 1, "announced again");
}

#[test]
fn a_send_after_a_stop_starts_a_new_count() {
    let host = host();
    let id = spawn(&host, "t");
    host.registry().connect(&id);
    host.set_waiting(&id, true);
    watcher::tick(&host);
    host.advance(20);
    watcher::tick(&host);
    service::send(&host, PARENT, &id, "go on").unwrap();
    assert!(host.queued_for(PARENT).is_empty());
    let view = service::status(&host, PARENT, &id).unwrap();
    assert_eq!(view.get("stopped"), None);
    assert_eq!(view["status"], "running");
    watcher::tick(&host);
    host.advance(19);
    watcher::tick(&host);
    assert!(host.queued_for(PARENT).is_empty());
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT).len(), 1, "announced again");
}

#[test]
fn a_report_that_arrives_while_the_line_is_typed_is_kept() {
    let host = host();
    let id = spawn(&host, "t");
    service::report(&host, &id, done("old")).unwrap();
    host.state().report_on_write = Some(done("quick"));
    service::send(&host, PARENT, &id, "go on").unwrap();
    let view = service::status(&host, PARENT, &id).unwrap();
    assert_eq!(view["report"]["summary"], "quick");
    assert_eq!(view["previous_report"]["summary"], "old");
}

#[test]
fn a_line_that_was_not_typed_changes_nothing() {
    let host = host();
    let id = spawn(&host, "t");
    service::report(&host, &id, done("old")).unwrap();
    host.state().line_error = Some(LineError::Confirming);
    assert_eq!(
        service::send(&host, PARENT, &id, "x"),
        Err(AgentError::NeedsConfirmation)
    );
    let view = service::status(&host, PARENT, &id).unwrap();
    assert_eq!(view["status"], "reported");
    assert_eq!(view["report"]["summary"], "old");
    assert_eq!(view.get("previous_report"), None);
}
