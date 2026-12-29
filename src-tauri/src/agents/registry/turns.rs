//! What the registry knows of a sub-agent's turn: the time it has waited since its last
//! instruction, whether it stopped without a report, and whether its program has connected the
//! report tool.

use std::time::{Duration, Instant};

use super::{AgentRecord, AgentRegistry, AgentStatus, Report};

/// The part of a record that follows the program between instructions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Watch {
    /// When the sub-agent was started.
    pub started: Instant,
    /// Counts the instructions sent to it; a stop seen before the newest one is not recorded.
    pub turn: u32,
    /// Since when its program has waited for input without a break.
    pub waiting_since: Option<Instant>,
    /// The last lines of its screen, when it stopped without a report.
    pub stopped: Option<String>,
    /// Its program called the app, so it has the report tool.
    pub connected: bool,
    /// It did not connect in time.
    pub silent_tool: bool,
    /// Its parent was told of that in a reply.
    pub tool_told: bool,
}

impl Watch {
    pub fn new(started: Instant) -> Self {
        Self {
            started,
            turn: 0,
            waiting_since: None,
            stopped: None,
            connected: false,
            silent_tool: false,
            tool_told: false,
        }
    }
}

/// What [`AgentRegistry::instruct`] changed, to put it back when the line was not typed.
pub struct Undo {
    turn: u32,
    report: Option<Report>,
    previous_report: Option<Report>,
    stopped: Option<String>,
    status: AgentStatus,
}

impl AgentRegistry {
    fn with<T>(&self, id: &str, work: impl FnOnce(&mut AgentRecord) -> T) -> Option<T> {
        self.lock().iter_mut().find(|a| a.id == id).map(work)
    }

    /// The program of `id` called the app.
    pub fn connect(&self, id: &str) {
        self.with(id, |agent| {
            agent.watch.connected = true;
            agent.watch.silent_tool = false;
        });
    }

    /// Notes that `id` has not connected within `grace` of its start; true the first time.
    pub fn expire_report_tool(&self, id: &str, now: Instant, grace: Duration) -> bool {
        self.with(id, |agent| {
            let watch = &mut agent.watch;
            let due = !watch.connected && !watch.silent_tool && now.saturating_duration_since(watch.started) >= grace;
            watch.silent_tool |= due;
            due
        })
        .unwrap_or(false)
    }

    /// The sub-agents of `parent` without the report tool it was not told of; they now count as told.
    pub fn take_silent_tools(&self, parent: &str) -> Vec<AgentRecord> {
        let mut agents = self.lock();
        agents
            .iter_mut()
            .filter(|a| a.parent == parent && a.watch.silent_tool && !a.watch.tool_told)
            .map(|agent| {
                agent.watch.tool_told = true;
                agent.clone()
            })
            .collect()
    }

    /// The program of `id` waits for input at `now`: how long it has done so without a break.
    /// What the user wrote at `last_input` starts the time anew.
    pub fn waited(&self, id: &str, now: Instant, last_input: Option<Instant>) -> Duration {
        self.with(id, |agent| {
            let mut since = agent.watch.waiting_since.unwrap_or(now);
            since = last_input.map_or(since, |input| since.max(input));
            agent.watch.waiting_since = Some(since);
            now.saturating_duration_since(since)
        })
        .unwrap_or_default()
    }

    /// The user's unsent text: the wait starts anew afterwards, a stop already seen stands.
    pub fn hold(&self, id: &str) {
        self.with(id, |agent| agent.watch.waiting_since = None);
    }

    /// The program of `id` goes on; true when it had stopped.
    pub fn resume(&self, id: &str) -> bool {
        self.with(id, |agent| {
            agent.watch.waiting_since = None;
            agent.watch.stopped.take().is_some()
        })
        .unwrap_or(false)
    }

    /// Records that `id` stopped, unless it reported, exited or got an instruction after `turn`.
    pub fn stop(&self, id: &str, turn: u32, last_text: String) -> Option<AgentRecord> {
        let record = self.with(id, |agent| {
            let current = agent.watch.turn == turn && agent.report.is_none() && agent.status != AgentStatus::Exited;
            current.then(|| {
                agent.watch.stopped = Some(last_text);
                agent.clone()
            })
        })??;
        self.changed.notify_waiters();
        Some(record)
    }

    /// A new instruction for `id`: it runs again and its report becomes the previous one.
    pub fn instruct(&self, id: &str) -> Option<Undo> {
        self.with(id, |agent| {
            let undo = Undo {
                turn: agent.watch.turn.wrapping_add(1),
                report: agent.report.clone(),
                previous_report: agent.previous_report.clone(),
                stopped: agent.watch.stopped.take(),
                status: agent.status,
            };
            agent.watch.turn = undo.turn;
            agent.watch.waiting_since = None;
            if let Some(report) = agent.report.take() {
                agent.previous_report = Some(report);
                agent.status = AgentStatus::Running;
            } else if undo.stopped.is_some() {
                agent.status = AgentStatus::Running;
            }
            undo
        })
    }

    /// The instruction was not typed. A report that arrived meanwhile stays.
    pub fn undo(&self, id: &str, undo: Undo) {
        self.with(id, |agent| {
            if agent.watch.turn != undo.turn || agent.report.is_some() || agent.status == AgentStatus::Exited {
                return;
            }
            agent.report = undo.report;
            agent.previous_report = undo.previous_report;
            agent.watch.stopped = undo.stopped;
            agent.status = undo.status;
        });
    }
}
