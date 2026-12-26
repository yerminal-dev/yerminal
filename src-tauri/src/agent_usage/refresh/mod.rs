//! On-demand rate-limit refresh via the user's installed official CLI.
//!
//! Only runs on an explicit user click (never polled, never automatic). Never sends a prompt or
//! starts a model turn, and never reads credential, token, keyring, or cookie files: the CLI
//! performs its own authenticated read and returns numeric limits.
//!
//! - Codex (`codex app-server`): JSON-RPC `initialize` -> `initialized` -> `account/rateLimits/read`.
//! - Antigravity (`agy usage --json`): official non-interactive quota subcommand (`num_turns: 0`).
//! - Claude: not supported (no non-prompt CLI limit read exists).

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fmt;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use tauri::AppHandle;

use super::types::RefreshedLimits;

pub(crate) mod cli;
pub(crate) mod codex_rpc;
pub(crate) mod parse;
pub(crate) mod process;
#[cfg(windows)]
mod windows_job;

/// Hard wall-clock limit for one on-demand CLI refresh.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RefreshTool {
    Codex,
    Agy,
}

impl RefreshTool {
    pub fn parse(id: &str) -> Option<Self> {
        match id {
            "codex" => Some(Self::Codex),
            "agy" => Some(Self::Agy),
            _ => None,
        }
    }

    pub fn profile_id(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Agy => "antigravity",
        }
    }

    pub fn default_command(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    pub fn cli_name(self) -> &'static str {
        match self {
            Self::Codex => "Codex CLI",
            Self::Agy => "Antigravity CLI",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefreshError {
    Unsupported,
    Disabled,
    AlreadyRunning(RefreshTool),
    CliNotFound(RefreshTool),
    NotSignedIn(RefreshTool),
    TooOld(RefreshTool),
    TimedOut(RefreshTool),
    NoLimits(RefreshTool),
    Failed(RefreshTool, String),
}

impl fmt::Display for RefreshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported => write!(f, "Live refresh is not available for this tool."),
            Self::Disabled => write!(f, "Agent usage is off."),
            Self::AlreadyRunning(tool) => write!(f, "{} refresh is already running.", tool.cli_name()),
            Self::CliNotFound(tool) => write!(f, "{} not found.", tool.cli_name()),
            Self::NotSignedIn(tool) => write!(f, "{} is not signed in.", tool.cli_name()),
            Self::TooOld(tool) => write!(f, "{} is too old for live refresh.", tool.cli_name()),
            Self::TimedOut(tool) => write!(f, "{} refresh timed out.", tool.cli_name()),
            Self::NoLimits(tool) => write!(f, "No limits returned by {}.", tool.cli_name()),
            Self::Failed(_, message) => write!(f, "{message}"),
        }
    }
}

static IN_FLIGHT: LazyLock<Mutex<HashSet<RefreshTool>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

struct InFlightGuard(RefreshTool);

impl InFlightGuard {
    fn acquire(tool: RefreshTool) -> Result<Self, RefreshError> {
        let mut guard = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
        if !guard.insert(tool) {
            return Err(RefreshError::AlreadyRunning(tool));
        }
        Ok(Self(tool))
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let mut guard = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
        guard.remove(&self.0);
    }
}

/// Runs one on-demand limit refresh for `tool_id` (`"codex"` or `"agy"`).
pub fn refresh_limits(
    app: &AppHandle,
    tool_id: &str,
    timeout: Duration,
) -> Result<RefreshedLimits, RefreshError> {
    let tool = RefreshTool::parse(tool_id).ok_or(RefreshError::Unsupported)?;
    let _in_flight = InFlightGuard::acquire(tool)?;
    let resolved = cli::resolve_cli(app, tool)?;
    run_tool_refresh(tool, &resolved.executable, resolved.path_env.as_deref(), timeout, || {
        chrono::Local::now().timestamp_millis()
    })
}

/// Runs a refresh against an explicit executable (used by fake-CLI tests).
#[cfg(test)]
pub(crate) fn refresh_with_command(
    tool: RefreshTool,
    executable: &Path,
    path_env: Option<&OsStr>,
    timeout: Duration,
    now_ms: i64,
) -> Result<RefreshedLimits, RefreshError> {
    let _in_flight = InFlightGuard::acquire(tool)?;
    run_tool_refresh(tool, executable, path_env, timeout, || now_ms)
}

fn run_tool_refresh(
    tool: RefreshTool,
    executable: &Path,
    path_env: Option<&OsStr>,
    timeout: Duration,
    observed_at: impl FnOnce() -> i64,
) -> Result<RefreshedLimits, RefreshError> {
    match tool {
        RefreshTool::Codex => {
            let output = codex_rpc::run_codex_rpc(executable, path_env, timeout)
                .map_err(|err| map_proc_error(tool, err))?;
            let observed_at_ms = observed_at();
            match output {
                codex_rpc::CodexRpcOutput::Result(val) => {
                    parse::parse_codex_rpc_response(&val, observed_at_ms)
                }
                codex_rpc::CodexRpcOutput::RpcError { code, message } => {
                    Err(parse::classify_codex_rpc_error(code, &message))
                }
                codex_rpc::CodexRpcOutput::Exited { stderr } => {
                    Err(parse::classify_codex_process_error(&stderr))
                }
            }
        }
        RefreshTool::Agy => {
            let output = process::run_one_shot(executable, &["usage", "--json"], path_env, timeout)
                .map_err(|err| map_proc_error(tool, err))?;
            let observed_at_ms = observed_at();
            if !output.status.success() {
                return Err(parse::classify_agy_process_error(&output.stdout, &output.stderr));
            }
            parse::parse_agy_usage_output(&output.stdout, observed_at_ms)
        }
    }
}

fn map_proc_error(tool: RefreshTool, err: process::ProcError) -> RefreshError {
    match err {
        process::ProcError::NotFound => RefreshError::CliNotFound(tool),
        process::ProcError::TimedOut => RefreshError::TimedOut(tool),
        process::ProcError::Cancelled => RefreshError::Failed(tool, "Refresh cancelled.".to_owned()),
        process::ProcError::OutputTooLarge => {
            RefreshError::Failed(tool, format!("{} output was too large.", tool.cli_name()))
        }
        process::ProcError::Spawn | process::ProcError::Io => {
            RefreshError::Failed(tool, format!("Could not run {}.", tool.cli_name()))
        }
    }
}

/// Stops any active on-demand refresh child processes (called on app exit).
pub fn stop_all_refreshes() {
    process::stop_all_active();
}
