//! A sub-agent that ends its turn without `agent_report` is told of like a report: once per stop,
//! after its program has waited for input, without a menu, for [`STOP_AFTER`]. A turn too small or
//! short to be seen as waiting is told after [`QUIET_AFTER`] without output or input, once per turn.
//! Neither counts while the sub-agent's own sub-agents run. One that never connected the report tool
//! is named as such.

use std::time::{Duration, Instant};

use super::host::AgentHost;
use super::registry::AgentRecord;
use super::screen::last_lines;
use super::typed::typed_name;

/// Unbroken wait for input after which a sub-agent without a report counts as stopped.
pub const STOP_AFTER: Duration = Duration::from_secs(20);
/// Silence after which a turn that was not seen as waiting counts as stopped.
pub const QUIET_AFTER: Duration = Duration::from_secs(60);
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
    let tool = if record.watch.silent_tool {
        format!(" {NO_TOOL_NOTE}")
    } else {
        String::new()
    };
    let name = typed_name(&record.name);
    let what = match record.watch.quiet_at {
        Some(_) => "has been quiet for 60 s without a report (it may still be working on something silent).",
        None => "stopped without a report.",
    };
    format!(
        "{name} {what}{tool} See its last output with agent_read ({}).",
        record.id
    )
}

/// One look at the running sub-agent `record`, taken before `waiting` and `confirming` were read.
pub fn watch<H: AgentHost>(host: &H, record: &AgentRecord, waiting: bool, confirming: bool) {
    let registry = host.registry();
    let id = &record.id;
    let now = host.now();
    if registry.expire_report_tool(id, now, TOOL_GRACE) {
        // A stop line that still waits says it, too. A stop already told is not told again; the
        // parent's next reply names the missing tool.
        let untold = |agent: &AgentRecord| agent.watch.stopped.is_some() && !agent.watch.stop_told;
        if let Some(agent) = registry.find(id).filter(untold) {
            if !host.line_typed(&agent.parent, &stop_key(id)) {
                host.queue_line(&agent.parent, &stop_key(id), &stop_line(&agent));
            }
        }
    }
    if record.report.is_some() {
        return;
    }
    let busy_below = registry.children(id).iter().any(|child| !child.finished());
    if busy_below {
        registry.defer(id, now);
    }
    let activity = host.activity(id);
    // A quiet stop stands until real work or input; a program that was quiet is not waiting.
    let quiet_over = record
        .watch
        .quiet_at
        .is_some_and(|at| activity.last_work.max(activity.last_input) > Some(at));
    let stands = record.watch.quiet_at.is_some() && !quiet_over;
    if confirming || busy_below || quiet_over {
        end(host, record);
    } else if stands {
        // Told already, whatever the program does now.
    } else if activity.held {
        registry.hold(id);
    } else if waiting {
        if registry.waited(id, now, activity.last_input) >= STOP_AFTER {
            announce(host, id, record.watch.turn, None);
        }
    } else {
        end(host, record);
        let since = [activity.last_output, activity.last_input]
            .into_iter()
            .flatten()
            .fold(record.watch.idle_from, Instant::max);
        if !record.watch.quiet_told && now.saturating_duration_since(since) >= QUIET_AFTER {
            announce(host, id, record.watch.turn, Some(now));
        }
    }
}

/// The sub-agent goes on: a stop told or about to be is off.
fn end<H: AgentHost>(host: &H, record: &AgentRecord) {
    if host.registry().resume(&record.id) {
        host.withdraw_line(&record.parent, &stop_key(&record.id));
    }
}

fn announce<H: AgentHost>(host: &H, id: &str, turn: u32, quiet_at: Option<Instant>) {
    let registry = host.registry();
    let Some(mut agent) = registry
        .find(id)
        .filter(|agent| agent.watch.stopped.is_none())
    else {
        return;
    };
    agent.watch.quiet_at = quiet_at;
    let text = host
        .screen(id)
        .map(|source| {
            last_lines(
                source.data.as_bytes(),
                source.cols,
                source.rows,
                LAST_TEXT_LINES,
            )
        })
        .unwrap_or_default();
    let text: String = text
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    // Queued before the stop is recorded: a waiter it wakes reads it and withdraws the line.
    host.queue_line(&agent.parent, &stop_key(id), &stop_line(&agent));
    if registry.stop(id, turn, text, quiet_at).is_none() {
        host.withdraw_line(&agent.parent, &stop_key(id));
    }
}
