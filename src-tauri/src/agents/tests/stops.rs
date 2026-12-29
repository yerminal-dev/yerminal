//! A sub-agent that stops without a report, or has no report tool: the parent hears of it.

use std::time::Duration;

use serde_json::{json, Value};

use super::{block_on, done, host, spawn, spawn_under, PARENT};
use crate::agents::fake::FakeHost;
use crate::agents::host::AgentHost;
use crate::agents::notices::attach;
use crate::agents::{service, watcher};

fn line(id: &str) -> String {
    format!("t stopped without a report. See its last output with agent_read ({id}).")
}

/// Ticks once, moves the clock on and ticks again.
fn after(host: &FakeHost, seconds: u64) {
    watcher::tick(host);
    host.advance(seconds);
    watcher::tick(host);
}

/// A connected sub-agent whose program waits for input.
fn waiting(host: &FakeHost) -> String {
    let id = spawn(host, "t");
    host.registry().connect(&id);
    host.set_waiting(&id, true);
    id
}

fn view(host: &FakeHost, id: &str) -> Value {
    service::status(host, PARENT, id).unwrap()
}

/// The view without reading it, which would count as told.
fn stopped(host: &FakeHost, id: &str) -> bool {
    host.registry().find(id).unwrap().view()["stopped"] == json!(true)
}

#[test]
fn a_program_waiting_20_seconds_without_a_report_is_told_once() {
    let host = host();
    let id = waiting(&host);
    let screen: String = (1..=30)
        .map(|i| format!("row {i}\x1b[31m!\x1b[0m\r\n"))
        .collect();
    host.set_screen(&id, &format!("{screen}tab\there\u{9b}\r\n"), 40, 10);
    after(&host, 19);
    assert!(host.queued_for(PARENT).is_empty() && !stopped(&host, &id));
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT), [line(&id)]);
    host.type_queued(PARENT);
    after(&host, 100);
    assert!(host.queued_for(PARENT).is_empty(), "once per stop");
    let seen = view(&host, &id);
    assert_eq!(seen["status"], "waiting");
    assert_eq!(seen["stopped"], true);
    let text = seen["last_text"].as_str().unwrap();
    assert_eq!(text.lines().count(), 20);
    assert!(
        text.lines().next().unwrap().starts_with("row 12!"),
        "{text}"
    );
    assert!(
        !text.chars().any(|c| c.is_control() && c != '\n'),
        "{text:?}"
    );
}

#[test]
fn agent_wait_returns_a_stopped_agent_and_withdraws_its_line() {
    let host = host();
    let id = waiting(&host);
    let other = spawn(&host, "u");
    let watching = host.clone();
    let thread = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        after(&watching, 20);
    });
    let reply = block_on(service::wait(&host, PARENT, None, Duration::from_secs(20))).unwrap();
    thread.join().unwrap();
    assert_eq!(reply["done"][0]["id"], json!(id));
    assert_eq!(reply["done"][0]["stopped"], true);
    assert_eq!(reply["running"][0]["id"], json!(other));
    assert!(host.queued_for(PARENT).is_empty());
}

#[test]
fn reading_the_screen_withdraws_the_line() {
    let host = host();
    let id = waiting(&host);
    after(&host, 20);
    service::read(&host, PARENT, &id, None).unwrap();
    assert!(host.queued_for(PARENT).is_empty());
}

#[test]
fn a_break_restarts_the_count_and_going_on_withdraws() {
    let host = host();
    let id = waiting(&host);
    after(&host, 15);
    host.set_waiting(&id, false);
    watcher::tick(&host);
    host.set_waiting(&id, true);
    after(&host, 15);
    assert!(host.queued_for(PARENT).is_empty());
    host.advance(5);
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT).len(), 1);
    host.set_waiting(&id, false);
    watcher::tick(&host);
    assert!(host.queued_for(PARENT).is_empty() && !stopped(&host, &id));
    assert_eq!(view(&host, &id).get("last_text"), None);
    host.set_waiting(&id, true);
    after(&host, 20);
    assert_eq!(host.queued_for(PARENT), [line(&id)], "a new stop");
}

#[test]
fn a_menu_is_told_as_a_confirmation_not_as_a_stop() {
    let host = host();
    let id = waiting(&host);
    after(&host, 15);
    host.set_confirming(&id, true);
    after(&host, 60);
    assert!(!stopped(&host, &id));
    assert_eq!(host.queued_for(PARENT).len(), 1);
    assert!(host.queued_for(PARENT)[0].contains("confirmation"));
}

#[test]
fn typing_by_the_user_restarts_the_count() {
    let host = host();
    let id = waiting(&host);
    after(&host, 15);
    host.type_keys(&id, false);
    after(&host, 15);
    assert!(!stopped(&host, &id));
    host.type_keys(&id, true);
    after(&host, 60);
    assert!(!stopped(&host, &id), "text in the input box");
    host.type_keys(&id, false);
    after(&host, 19);
    assert!(!stopped(&host, &id));
    host.advance(1);
    watcher::tick(&host);
    assert!(stopped(&host, &id));
    host.type_keys(&id, true);
    watcher::tick(&host);
    assert!(
        stopped(&host, &id) && host.queued_for(PARENT).len() == 1,
        "a draft is no work"
    );
}

#[test]
fn a_nested_stop_goes_to_the_direct_parent() {
    let host = host();
    let middle = spawn(&host, "m");
    host.place(300, &middle, "/work/repo");
    host.registry().connect(&middle);
    let leaf = spawn_under(&host, &middle, "t");
    host.registry().connect(&leaf);
    attach(&host, PARENT, json!({}));
    host.set_waiting(&leaf, true);
    after(&host, 20);
    assert_eq!(host.queued_for(&middle), [line(&leaf)]);
    assert!(host.queued_for(PARENT).is_empty());
    service::status(&host, PARENT, &leaf).unwrap();
    assert_eq!(
        host.queued_for(&middle).len(),
        1,
        "only the parent's own reading counts"
    );
}

#[test]
fn two_agents_stopping_in_the_same_second_are_both_told() {
    let host = host();
    let (a, b) = (waiting(&host), waiting(&host));
    after(&host, 20);
    assert_eq!(host.queued_for(PARENT), [line(&a), line(&b)]);
}

#[test]
fn an_exit_during_the_count_is_told_as_an_exit() {
    let host = host();
    let id = waiting(&host);
    after(&host, 15);
    host.set_running(&id, Some(false));
    after(&host, 30);
    assert_eq!(
        host.queued_for(PARENT),
        [format!(
            "t closed without a report. Read its screen with agent_read ({id})."
        )]
    );
    assert!(!stopped(&host, &id));
}

#[test]
fn an_exit_after_the_stop_replaces_its_line() {
    let host = host();
    let id = waiting(&host);
    after(&host, 20);
    host.set_running(&id, Some(false));
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT).len(), 1);
    assert!(host.queued_for(PARENT)[0].contains("closed without a report"));
}

#[test]
fn a_report_in_the_same_tick_wins() {
    let host = host();
    let id = waiting(&host);
    watcher::tick(&host);
    host.advance(20);
    host.state().report_on_queue = Some((format!("stop:{id}"), id.clone(), done("ok")));
    watcher::tick(&host);
    assert!(!stopped(&host, &id));
    assert_eq!(
        host.queued_for(PARENT),
        [format!(
            "t finished. Read its report with agent_status ({id})."
        )]
    );
}

#[test]
fn a_report_after_the_stop_replaces_its_line() {
    let host = host();
    let id = waiting(&host);
    after(&host, 20);
    service::report(&host, &id, done("ok")).unwrap();
    assert_eq!(
        host.queued_for(PARENT),
        [format!(
            "t finished. Read its report with agent_status ({id})."
        )]
    );
    assert!(!stopped(&host, &id));
    after(&host, 60);
    assert_eq!(
        host.queued_for(PARENT).len(),
        1,
        "a reported agent does not stop"
    );
}

#[test]
fn a_closed_agent_leaves_no_stop_news() {
    let host = host();
    let (early, late) = (waiting(&host), waiting(&host));
    watcher::tick(&host);
    service::close(&host, PARENT, &early).unwrap();
    after(&host, 20);
    assert_eq!(host.queued_for(PARENT), [line(&late)]);
    service::close(&host, PARENT, &late).unwrap();
    assert!(host.queued_for(PARENT).is_empty());
}

#[test]
fn a_program_without_the_report_tool_is_named_after_60_seconds() {
    let host = host();
    let id = spawn(&host, "t");
    after(&host, 59);
    assert_eq!(view(&host, &id).get("can_report"), None);
    assert_eq!(attach(&host, PARENT, json!({})), json!({}));
    host.print(&id);
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(view(&host, &id)["can_report"], false);
    let reply = attach(&host, PARENT, json!({}));
    assert_eq!(reply["no_report_tool"][0]["id"], json!(id));
    assert!(reply["no_report_tool"][0]["note"]
        .as_str()
        .unwrap()
        .contains("has not connected"));
    assert_eq!(attach(&host, PARENT, json!({})), json!({}), "told once");
    host.set_waiting(&id, true);
    after(&host, 20);
    let queued = host.queued_for(PARENT);
    assert_eq!(
        queued,
        [format!(
            "t stopped without a report. Its program has not connected the Yerminal report tool. \
             See its last output with agent_read ({id})."
        )]
    );
}

#[test]
fn a_stop_line_still_queued_learns_of_the_missing_tool() {
    let host = host();
    let id = spawn(&host, "t");
    host.set_waiting(&id, true);
    after(&host, 20);
    assert_eq!(host.queued_for(PARENT), [line(&id)]);
    host.advance(40);
    watcher::tick(&host);
    assert!(host.queued_for(PARENT)[0].contains("has not connected"));
}

#[test]
fn a_connected_program_is_never_named() {
    let host = host();
    let id = spawn(&host, "t");
    host.registry().connect(&id);
    after(&host, 600);
    assert_eq!(view(&host, &id).get("can_report"), None);
    assert_eq!(attach(&host, PARENT, json!({})), json!({}));
    let late = spawn(&host, "u");
    after(&host, 60);
    host.registry().connect(&late);
    assert_eq!(view(&host, &late).get("can_report"), None);
    assert_eq!(attach(&host, PARENT, json!({})), json!({}));
}
