//! Runs a tool's own command: no shell, a time limit, and nothing of what it prints.

use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::{Env, Tool};

/// The command's output is never read: it can quote the tool's settings, tokens included. The page
/// gets one of Yerminal's own sentences.
pub(super) fn run(env: &Env, tool: Tool, program: &Path, args: &[String]) -> Result<(), String> {
    let label = tool.label();
    let mut command = Command::new(program);
    command
        .args(args)
        .env("PATH", &env.path)
        // The same home the result is read from.
        .env(
            if cfg!(windows) { "USERPROFILE" } else { "HOME" },
            &env.home,
        )
        // Not a project folder, so no tool picks up a local config.
        .current_dir(&env.home)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|_| {
        format!("{label} could not be started. Run the command in a terminal to see why.")
    })?;
    let deadline = Instant::now() + env.limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                stop(&mut child);
                let seconds = env.limit.as_secs();
                return Err(format!("{label} did not finish in {seconds} seconds."));
            }
        }
    };
    if status.success() {
        return Ok(());
    }
    let code = exit_code(status);
    Err(format!(
        "{label} could not do this (exit code {code}). Run the command in a terminal to see why."
    ))
}

/// The exit code, or for a command ended by a signal the number a shell would show.
fn exit_code(status: ExitStatus) -> i32 {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return 128 + signal;
    }
    status.code().unwrap_or(-1)
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: the group of a child that is not reaped yet.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}
