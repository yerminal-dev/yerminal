//! A turn the waiting signal misses (little output, over fast) is told after 60 quiet seconds, and
//! a sub-agent with running sub-agents of its own is not told at all.

use serde_json::{json, Value};

use super::{done, host, spawn, spawn_under, PARENT};
use crate::agents::fake::FakeHost;
use crate::agents::host::AgentHost;
use crate::agents::service::STATUS_EVENT;
use crate::agents::{service, watcher};

fn quiet(id: &str) -> String {
    format!(
        "t has been quiet for 60 s without a report (it may still be working on something silent). \
         See its last output with agent_read ({id})."
    )
}

fn after(host: &FakeHost, seconds: u64) {
    watcher::tick(host);
    host.advance(seconds);
    watcher::tick(host);
}

fn connected(host: &FakeHost) -> String {
    let id = spawn(host, "t");
    host.registry().connect(&id);
    id
}

fn view(host: &FakeHost, id: &str) -> Value {
    host.registry().find(id).unwrap().view()
}

#[test]
fn a_quiet_turn_is_told_after_60_seconds_and_only_once() {
    let host = host();
    let id = connected(&host);
    host.advance(10);
    host.print(&id);
    after(&host, 59);
    assert!(host.queued_for(PARENT).is_empty());
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT), [quiet(&id)]);
    assert_eq!(view(&host, &id)["stopped"], true);
    assert_eq!(view(&host, &id)["status"], "running");
    host.type_queued(PARENT);
    after(&host, 300);
    assert!(host.queued_for(PARENT).is_empty(), "once");
}

#[test]
fn a_redraw_does_not_end_a_quiet_stop_but_work_does() {
    let host = host();
    let id = connected(&host);
    after(&host, 60);
    host.print(&id);
    after(&host, 1);
    assert_eq!(view(&host, &id)["stopped"], true);
    assert_eq!(host.queued_for(PARENT), [quiet(&id)]);
    host.work(&id);
    watcher::tick(&host);
    assert_eq!(view(&host, &id).get("stopped"), None);
    assert_eq!(view(&host, &id)["status"], "running");
    assert!(host.queued_for(PARENT).is_empty());
    after(&host, 120);
    assert!(host.queued_for(PARENT).is_empty(), "once per turn");
    host.set_waiting(&id, true);
    after(&host, 20);
    assert!(
        host.queued_for(PARENT)[0].contains("stopped without a report"),
        "a real stop is still told"
    );
}

#[test]
fn a_new_instruction_is_a_new_quiet_turn() {
    let host = host();
    let id = connected(&host);
    after(&host, 60);
    service::send(&host, PARENT, &id, "go on").unwrap();
    assert!(host.queued_for(PARENT).is_empty());
    after(&host, 59);
    assert!(host.queued_for(PARENT).is_empty(), "counted from the send");
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(host.queued_for(PARENT), [quiet(&id)]);
}

#[test]
fn typing_a_menu_a_report_or_an_exit_keep_it_from_being_quiet() {
    let host = host();
    let (typed, menu, reported, exited) = (
        connected(&host),
        connected(&host),
        connected(&host),
        connected(&host),
    );
    host.set_confirming(&menu, true);
    after(&host, 30);
    host.type_keys(&typed, false);
    service::report(&host, &reported, done("ok")).unwrap();
    host.set_running(&exited, Some(false));
    after(&host, 40);
    for id in [&typed, &menu, &reported, &exited] {
        assert_eq!(view(&host, id).get("stopped"), None, "{id}");
    }
}

/// A sub-agent `t` with its own sub-agent, waiting for input.
fn pair(host: &FakeHost) -> (String, String) {
    let middle = connected(host);
    host.place(300, &middle, "/work/repo");
    let leaf = spawn_under(host, &middle, "leaf");
    host.registry().connect(&leaf);
    crate::agents::notices::attach(host, PARENT, json!({}));
    host.set_waiting(&middle, true);
    (middle, leaf)
}

#[test]
fn a_sub_agent_with_running_sub_agents_is_not_stopped() {
    let host = host();
    let (middle, leaf) = pair(&host);
    host.set_confirming(&leaf, true);
    after(&host, 600);
    assert_eq!(view(&host, &middle).get("stopped"), None);
    assert!(host.queued_for(PARENT).is_empty());
    host.set_confirming(&leaf, false);
    service::report(&host, &leaf, done("ok")).unwrap();
    after(&host, 19);
    assert!(
        host.queued_for(PARENT).is_empty(),
        "counted from the end of the last one"
    );
    host.advance(1);
    watcher::tick(&host);
    assert_eq!(view(&host, &middle)["stopped"], true);
}

#[test]
fn quiet_is_counted_from_the_end_of_the_last_sub_agent() {
    let host = host();
    let (middle, leaf) = pair(&host);
    host.set_waiting(&middle, false);
    host.set_confirming(&leaf, true);
    after(&host, 600);
    host.set_running(&leaf, Some(false));
    after(&host, 59);
    assert_eq!(view(&host, &middle).get("stopped"), None);
    host.advance(2);
    watcher::tick(&host);
    assert_eq!(view(&host, &middle)["stopped"], true);
}

#[test]
fn a_quiet_stop_keeps_the_status_running_and_is_still_done_for_agent_wait() {
    let host = host();
    let id = connected(&host);
    after(&host, 60);
    let seen = view(&host, &id);
    assert_eq!(seen["stopped"], true);
    assert!(seen["last_text"].is_string());
    assert_eq!(
        seen["status"], "running",
        "a quiet program is not shown as waiting"
    );
    let statuses: Vec<Value> = host
        .events_named(STATUS_EVENT)
        .iter()
        .map(|event| event["status"].clone())
        .collect();
    assert!(!statuses.contains(&json!("waiting")), "{statuses:?}");
    assert_eq!(host.queued_for(PARENT), [quiet(&id)]);
    let reply = super::block_on(service::wait(
        &host,
        PARENT,
        Some(vec![id.clone()]),
        std::time::Duration::ZERO,
    ))
    .unwrap();
    assert_eq!(reply["done"][0]["id"], json!(id));
}
