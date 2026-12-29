//! A sub-agent that ends its turn without `agent_report` is told of like a report: once per stop,
//! after its program has waited for input, without a menu, for [`STOP_AFTER`]. One that never
//! connected the report tool is named as such.

use std::time::Duration;

use super::host::AgentHost;
use super::registry::AgentRecord;
use super::screen::last_lines;
use super::typed::typed_name;

/// Unbroken wait for input after which a sub-agent without a report counts as stopped.
pub const STOP_AFTER: Duration = Duration::from_secs(20);
/// Time after its start within which a sub-agent's program connects the report tool.
pub const TOOL_GRACE: Duration = Duration::from_secs(60);
/// Lines of the screen kept as `last_text`.
const LAST_TEXT_LINES: usize = 20;

/// Said of a sub-agent whose program did not call the app.
pub const NO_TOOL_NOTE: &str = "Its program has not connected the Yerminal report tool.";

/// Key of the queued line about the stop of `id`.
pub fn stop_key(id: &str) -> String {
    format!("stop:{id}")
}

fn stop_line(record: &AgentRecord) -> String {
    let tool = if record.watch.silent_tool { format!(" {NO_TOOL_NOTE}") } else { String::new() };
    format!(
        "{} stopped without a report.{tool} See its last output with agent_read ({}).",
        typed_name(&record.name),
        record.id
    )
}

/// One look at the running sub-agent `record`, taken before `waiting` and `confirming` were read.
pub fn watch<H: AgentHost>(host: &H, record: &AgentRecord, waiting: bool, confirming: bool) {
    let registry = host.registry();
    let id = &record.id;
    let now = host.now();
    if registry.expire_report_tool(id, now, TOOL_GRACE) {
        // A stop line that still waits says it, too.
        if let Some(agent) = registry.find(id).filter(|agent| agent.watch.stopped.is_some()) {
            if !host.line_typed(&agent.parent, &stop_key(id)) {
                host.queue_line(&agent.parent, &stop_key(id), &stop_line(&agent));
            }
        }
    }
    if record.report.is_some() {
        return;
    }
    let input = host.input_state(id);
    if confirming || !(waiting || input.held) {
        if registry.resume(id) {
            host.withdraw_line(&record.parent, &stop_key(id));
        }
    } else if input.held {
        registry.hold(id);
    } else if registry.waited(id, now, input.last_input) >= STOP_AFTER {
        announce(host, id, record.watch.turn);
    }
}

fn announce<H: AgentHost>(host: &H, id: &str, turn: u32) {
    let registry = host.registry();
    let Some(agent) = registry.find(id).filter(|agent| agent.watch.stopped.is_none()) else { return };
    let text = host
        .screen(id)
        .map(|source| last_lines(source.data.as_bytes(), source.cols, source.rows, LAST_TEXT_LINES))
        .unwrap_or_default();
    let text: String = text.chars().filter(|c| *c == '\n' || !c.is_control()).collect();
    // Queued before the stop is recorded: a waiter it wakes reads it and withdraws the line.
    host.queue_line(&agent.parent, &stop_key(id), &stop_line(&agent));
    if registry.stop(id, turn, text).is_none() {
        host.withdraw_line(&agent.parent, &stop_key(id));
    }
}
