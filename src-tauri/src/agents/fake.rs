//! A fake [`AgentHost`] for the tests: terminals, processes and events are plain maps.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::defaults::SubAgentDefaults;
use super::host::{AgentHost, AnswerStep, ResolvedProfile, StartSpec};
use super::permission::{PermissionArgs, DEFAULT_MAX};
use super::registry::{AgentRegistry, Limits, Report};
use crate::terminal::{Activity, LineError, ScreenSource};

static EPOCH: LazyLock<Instant> = LazyLock::new(Instant::now);

#[derive(Default)]
pub struct State {
    pub pids: HashMap<u32, String>,
    pub profiles: Vec<ResolvedProfile>,
    pub dirs: HashMap<String, String>,
    pub starts: Vec<StartSpec>,
    pub start_error: Option<String>,
    pub screens: HashMap<String, ScreenSource>,
    pub writes: Vec<(String, String)>,
    /// What the next lines typed answer instead of being written.
    pub line_error: Option<LineError>,
    pub closed: Vec<String>,
    pub close_error: Option<String>,
    /// `(terminal, key, line)`.
    pub queued: Vec<(String, String, String)>,
    /// `(terminal, key)` of the lines [`FakeHost::type_queued`] typed.
    pub typed: Vec<(String, String)>,
    /// Keys queued when their sub-agent was already recorded as finished (a waiter may have read it).
    pub queued_late: Vec<String>,
    pub running: HashMap<String, bool>,
    pub waiting: HashSet<String>,
    pub confirming: HashSet<String>,
    pub events: Vec<(String, Value)>,
    pub defaults: SubAgentDefaults,
    /// `(terminal, key, text)` of the menus answered.
    pub answers: Vec<(String, String, Option<String>)>,
    /// The terminal shows this when the answer is about to be typed.
    pub screen_on_answer: Option<(String, String)>,
    /// The terminal shows this after the key, when the text is about to be typed.
    pub screen_before_text: Option<(String, String)>,
    /// Agent-tree limits; the defaults unless a test sets them.
    pub limits: Limits,
    /// How far the test clock was moved on.
    pub clock: Duration,
    pub activities: HashMap<String, Activity>,
    /// The sub-agent reports while a line is typed into it.
    pub report_on_write: Option<Report>,
    /// The sub-agent reports right after this key was queued.
    pub report_on_queue: Option<(String, String, Report)>,
}

#[derive(Clone, Default)]
pub struct FakeHost {
    state: Arc<Mutex<State>>,
    registry: Arc<AgentRegistry>,
}

impl FakeHost {
    /// A host with the `claude` profile (a plain executable) and the `cmdtool` profile (a batch shim).
    pub fn new() -> Self {
        let host = Self::default();
        host.add_profile("claude", "claude.exe");
        host.add_profile("cmdtool", "cmdtool.cmd");
        host
    }

    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    pub fn add_profile(&self, id: &str, executable: &str) {
        let profile = ResolvedProfile {
            id: id.into(),
            args: vec!["--flag".into()],
            prompt_flag: None,
            permission_args: PermissionArgs::default(),
            max_permission: DEFAULT_MAX,
            model_flag: None,
            approve_args: Vec::new(),
            model_args: Vec::new(),
            permission_env: Default::default(),
            executable: executable.into(),
        };
        self.state().profiles.push(profile);
    }

    /// Gives the profile `id` the flags `edits` and `full` (empty: unsupported), no `auto`, and the
    /// ceiling `max`.
    pub fn set_permissions(&self, id: &str, edits: &[&str], full: &[&str], max: super::permission::Level) {
        let list = |flags: &[&str]| (!flags.is_empty()).then(|| flags.iter().map(|f| (*f).to_owned()).collect());
        let mut state = self.state();
        let profile = state.profiles.iter_mut().find(|p| p.id == id).expect("known profile");
        profile.permission_args = PermissionArgs { ask: None, edits: list(edits), auto: None, full: list(full) };
        profile.max_permission = max;
    }

    /// Gives the profile `id` the flag `flag` for `auto`.
    pub fn set_auto(&self, id: &str, flag: &str) {
        let mut state = self.state();
        let profile = state.profiles.iter_mut().find(|p| p.id == id).expect("known profile");
        profile.permission_args.auto = Some(vec![flag.to_owned()]);
    }

    /// The terminal `terminal`, open in `cwd`, runs the client process `pid`.
    pub fn place(&self, pid: u32, terminal: &str, cwd: &str) {
        let mut state = self.state();
        state.pids.insert(pid, terminal.into());
        state.dirs.insert(terminal.into(), cwd.into());
        state.running.insert(terminal.into(), true);
    }

    pub fn set_running(&self, terminal: &str, running: Option<bool>) {
        let mut state = self.state();
        match running {
            Some(running) => state.running.insert(terminal.into(), running),
            None => state.running.remove(terminal),
        };
    }

    pub fn set_waiting(&self, terminal: &str, waiting: bool) {
        let mut state = self.state();
        if waiting {
            state.waiting.insert(terminal.into());
        } else {
            state.waiting.remove(terminal);
        }
    }

    /// Moves the clock on by `seconds`.
    pub fn advance(&self, seconds: u64) {
        self.state().clock += Duration::from_secs(seconds);
    }

    /// The user writes to `terminal` now; `held` leaves text in its input box unsubmitted.
    pub fn type_keys(&self, terminal: &str, held: bool) {
        let now = self.now();
        let mut state = self.state();
        let activity = state.activities.entry(terminal.into()).or_default();
        activity.held = held;
        activity.last_input = Some(now);
    }

    /// The program in `terminal` prints a little now.
    pub fn print(&self, terminal: &str) {
        let now = self.now();
        self.state()
            .activities
            .entry(terminal.into())
            .or_default()
            .last_output = Some(now);
    }

    /// The program in `terminal` prints like a program at work now.
    pub fn work(&self, terminal: &str) {
        let now = self.now();
        let mut state = self.state();
        let activity = state.activities.entry(terminal.into()).or_default();
        activity.last_output = Some(now);
        activity.last_work = Some(now);
    }

    /// The program in `terminal` shows a menu (then it also waits), or no longer does.
    pub fn set_confirming(&self, terminal: &str, confirming: bool) {
        self.set_waiting(terminal, confirming);
        let mut state = self.state();
        if confirming {
            state.confirming.insert(terminal.into());
        } else {
            state.confirming.remove(terminal);
        }
    }

    pub fn set_screen(&self, terminal: &str, data: &str, cols: u16, rows: u16) {
        self.state().screens.insert(terminal.into(), ScreenSource { data: data.into(), cols, rows });
    }

    pub fn events_named(&self, name: &str) -> Vec<Value> {
        self.state().events.iter().filter(|(n, _)| n == name).map(|(_, p)| p.clone()).collect()
    }

    /// Types every line queued for `terminal`, as the attention monitor does.
    pub fn type_queued(&self, terminal: &str) {
        let mut state = self.state();
        let keys: Vec<_> = state.queued.iter().filter(|(t, _, _)| t == terminal).map(|(t, k, _)| (t.clone(), k.clone())).collect();
        state.typed.extend(keys);
        state.queued.retain(|(t, _, _)| t != terminal);
    }

    pub fn queued_for(&self, terminal: &str) -> Vec<String> {
        self.state().queued.iter().filter(|(t, _, _)| t == terminal).map(|(_, _, l)| l.clone()).collect()
    }
}

impl AgentHost for FakeHost {
    fn registry(&self) -> Arc<AgentRegistry> {
        Arc::clone(&self.registry)
    }

    fn defaults(&self) -> SubAgentDefaults {
        self.state().defaults.clone()
    }

    fn answer_menu(
        &self,
        terminal: &str,
        key: &str,
        text: Option<&str>,
        same: impl Fn(&ScreenSource, AnswerStep) -> bool + Send + Sync + 'static,
    ) -> Result<(), LineError> {
        let change = self.state().screen_on_answer.take();
        if let Some((id, screen)) = change {
            self.set_screen(&id, &screen, 120, 40);
        }
        if !self.screen(terminal).is_some_and(|source| same(&source, AnswerStep::Key)) {
            return Err(LineError::MenuChanged);
        }
        let change = self.state().screen_before_text.take();
        if let (Some(_), Some((id, screen))) = (text, change) {
            self.set_screen(&id, &screen, 120, 40);
            if !self.screen(terminal).is_some_and(|source| same(&source, AnswerStep::Text)) {
                return Err(LineError::MenuChanged);
            }
        }
        self.state().answers.push((terminal.into(), key.into(), text.map(str::to_owned)));
        Ok(())
    }

    fn limits(&self) -> Limits {
        self.state().limits
    }

    fn terminal_of(&self, pid: u32) -> Option<String> {
        self.state().pids.get(&pid).cloned()
    }

    fn resolve_profile(&self, tool: &str) -> Result<Option<ResolvedProfile>, String> {
        Ok(self.state().profiles.iter().find(|p| p.id == tool).cloned())
    }

    fn working_directory(&self, terminal: &str) -> Option<String> {
        self.state().dirs.get(terminal).cloned()
    }

    fn resolve_directory(&self, path: &str) -> Result<String, String> {
        if path.contains("missing") {
            return Err(format!("Folder not found: {path}"));
        }
        Ok(path.replace('\\', "/"))
    }

    fn start(&self, spec: &StartSpec) -> Result<(), String> {
        let mut state = self.state();
        if let Some(error) = state.start_error.clone() {
            return Err(error);
        }
        state.starts.push(spec.clone());
        state.running.insert(spec.id.clone(), true);
        state.dirs.insert(spec.id.clone(), spec.cwd.clone());
        Ok(())
    }

    fn screen(&self, terminal: &str) -> Option<ScreenSource> {
        let state = self.state();
        let source = state.screens.get(terminal)?;
        Some(ScreenSource { data: source.data.clone(), cols: source.cols, rows: source.rows })
    }

    fn close(&self, terminal: &str) -> Result<(), String> {
        let mut state = self.state();
        if let Some(error) = state.close_error.clone() {
            return Err(error);
        }
        state.closed.push(terminal.into());
        state.running.remove(terminal);
        state.screens.remove(terminal);
        Ok(())
    }

    fn write_line(&self, terminal: &str, text: &str) -> Result<(), LineError> {
        if let Some(error) = self.state().line_error.clone() {
            return Err(error);
        }
        self.state().writes.push((terminal.into(), text.into()));
        let report = self.state().report_on_write.take();
        if let Some(report) = report {
            super::service::report(self, terminal, report).expect("report");
        }
        Ok(())
    }

    fn queue_line(&self, terminal: &str, key: &str, line: &str) {
        let late = self.registry.find(key).is_some_and(|agent| agent.finished());
        let mut state = self.state();
        if late {
            state.queued_late.push(key.into());
        }
        state.queued.retain(|(t, k, _)| !(t == terminal && k == key));
        // As the real inbox does: a line queued anew was not typed yet.
        state.typed.retain(|(t, k)| !(t == terminal && k == key));
        state.queued.push((terminal.into(), key.into(), line.into()));
        let due = state.report_on_queue.take_if(|(wanted, _, _)| wanted == key);
        drop(state);
        if let Some((_, child, report)) = due {
            super::service::report(self, &child, report).expect("report");
        }
    }

    fn withdraw_line(&self, terminal: &str, key: &str) {
        self.state().queued.retain(|(t, k, _)| !(t == terminal && k == key));
    }

    fn line_typed(&self, terminal: &str, key: &str) -> bool {
        self.state().typed.iter().any(|(t, k)| t == terminal && k == key)
    }

    fn is_running(&self, terminal: &str) -> Option<bool> {
        self.state().running.get(terminal).copied()
    }

    fn is_waiting(&self, terminal: &str) -> bool {
        self.state().waiting.contains(terminal)
    }

    fn is_confirming(&self, terminal: &str) -> bool {
        self.state().confirming.contains(terminal)
    }

    fn now(&self) -> Instant {
        *EPOCH + self.state().clock
    }

    fn activity(&self, terminal: &str) -> Activity {
        self.state()
            .activities
            .get(terminal)
            .copied()
            .unwrap_or_default()
    }

    fn emit(&self, event: &str, payload: Value) {
        self.state().events.push((event.into(), payload));
    }
}
