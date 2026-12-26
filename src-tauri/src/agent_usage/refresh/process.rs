//! Bounded, cancellable, process-tree-contained CLI runner for on-demand usage refresh.
//!
//! Guarantees:
//! - Hard wall-clock timeout across the entire process lifecycle.
//! - Strictly bounded stdout and stderr reads (never buffers unbounded output).
//! - Kills the child and its descendants on success (if still alive), error, timeout, and app exit
//!   (`stop_all_active`), without ever touching processes Yerminal did not start.
//! - Windows: `CREATE_NO_WINDOW` (no flashing console window) and a kill-on-close Job Object.
//! - Unix: dedicated process group (`process_group(0)`) killed with `SIGKILL` before reaping.

use std::ffi::OsStr;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use super::windows_job::JobHandle;

pub const MAX_STDOUT_BYTES: usize = 1024 * 1024;
pub const MAX_STDERR_BYTES: usize = 64 * 1024;
pub(super) const POLL_SLICE: Duration = Duration::from_millis(25);

#[derive(Debug)]
pub enum ProcError {
    NotFound,
    TimedOut,
    Cancelled,
    OutputTooLarge,
    Spawn,
    Io,
}

#[derive(Debug)]
pub struct OneShotOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

static ACTIVE: Mutex<Vec<Arc<ProcessSlot>>> = Mutex::new(Vec::new());

/// Stops every refresh child process currently running (called when the app exits).
pub fn stop_all_active() {
    let slots = {
        let guard = ACTIVE.lock().unwrap_or_else(|p| p.into_inner());
        guard.clone()
    };
    for slot in slots {
        slot.terminate();
    }
}

fn register_slot(slot: &Arc<ProcessSlot>) {
    let mut guard = ACTIVE.lock().unwrap_or_else(|p| p.into_inner());
    guard.push(Arc::clone(slot));
}

fn unregister_slot(slot: &Arc<ProcessSlot>) {
    let mut guard = ACTIVE.lock().unwrap_or_else(|p| p.into_inner());
    guard.retain(|entry| !Arc::ptr_eq(entry, slot));
}

#[cfg(unix)]
struct SlotState {
    pid: Option<u32>,
    cancelled: bool,
}

#[cfg(windows)]
struct SlotState {
    job: Option<JobHandle>,
    cancelled: bool,
}

#[cfg(not(any(unix, windows)))]
struct SlotState {
    cancelled: bool,
}

pub(super) struct ProcessSlot {
    state: Mutex<SlotState>,
}

impl ProcessSlot {
    #[cfg(unix)]
    fn new(pid: u32) -> Self {
        Self {
            state: Mutex::new(SlotState { pid: Some(pid), cancelled: false }),
        }
    }

    #[cfg(windows)]
    fn new(job: Option<JobHandle>) -> Self {
        Self {
            state: Mutex::new(SlotState { job, cancelled: false }),
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn new() -> Self {
        Self {
            state: Mutex::new(SlotState { cancelled: false }),
        }
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.state.lock().unwrap_or_else(|p| p.into_inner()).cancelled
    }

    fn terminate(&self) {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state.cancelled = true;
        #[cfg(unix)]
        if let Some(pid) = state.pid {
            kill_process_group(pid);
        }
        #[cfg(windows)]
        if let Some(job) = state.job.as_ref() {
            job.terminate();
        }
    }
}

#[cfg(unix)]
fn kill_process_group(pid: u32) {
    if let Ok(pgid) = i32::try_from(pid) {
        if pgid > 1 {
            // SAFETY: `pgid` belongs to a child we spawned with `process_group(0)` and have not
            // reaped yet, so the process group id cannot have been reused.
            unsafe {
                let _ = libc::kill(-pgid, libc::SIGKILL);
                let _ = libc::kill(pgid, libc::SIGKILL);
            }
        }
    }
}

pub(super) struct ManagedChild {
    child: Child,
    slot: Arc<ProcessSlot>,
    reaped: bool,
}

impl ManagedChild {
    pub(super) fn spawn(mut cmd: Command) -> Result<Self, ProcError> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = cmd.spawn().map_err(|err| {
            if err.kind() == io::ErrorKind::NotFound {
                ProcError::NotFound
            } else {
                ProcError::Spawn
            }
        })?;
        #[cfg(unix)]
        let slot = Arc::new(ProcessSlot::new(child.id()));
        #[cfg(windows)]
        let slot = {
            let job = JobHandle::kill_on_close()
                .and_then(|job| job.assign(child.id()).map(|()| job))
                .ok();
            Arc::new(ProcessSlot::new(job))
        };
        #[cfg(not(any(unix, windows)))]
        let slot = Arc::new(ProcessSlot::new());

        register_slot(&slot);
        Ok(Self { child, slot, reaped: false })
    }

    pub(super) fn slot(&self) -> &ProcessSlot {
        &self.slot
    }

    pub(super) fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }

    pub(super) fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }

    pub(super) fn take_stderr(&mut self) -> Option<ChildStderr> {
        self.child.stderr.take()
    }

    /// Checks whether the child exited, clearing the tracked PID atomically under the slot lock
    /// if reaped so `stop_all_active` can never signal a reused PID.
    pub(super) fn try_reap(&mut self) -> io::Result<Option<ExitStatus>> {
        if self.reaped {
            return Ok(None);
        }
        let mut state = self.slot.state.lock().unwrap_or_else(|p| p.into_inner());
        match self.child.try_wait()? {
            Some(status) => {
                #[cfg(unix)]
                {
                    state.pid = None;
                }
                self.reaped = true;
                Ok(Some(status))
            }
            None => Ok(None),
        }
    }

    pub(super) fn wait_briefly_then_kill(&mut self, wait: Duration) {
        let deadline = Instant::now() + wait;
        while !self.reaped && Instant::now() < deadline && !self.slot.is_cancelled() {
            if matches!(self.try_reap(), Ok(Some(_))) {
                break;
            }
            thread::sleep(POLL_SLICE);
        }
        self.kill_and_reap();
    }

    pub(super) fn kill_and_reap(&mut self) {
        if !self.reaped {
            {
                let mut state = self.slot.state.lock().unwrap_or_else(|p| p.into_inner());
                #[cfg(unix)]
                if let Some(pid) = state.pid.take() {
                    kill_process_group(pid);
                }
                #[cfg(windows)]
                if let Some(job) = state.job.as_ref() {
                    job.terminate();
                }
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
        unregister_slot(&self.slot);
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        self.kill_and_reap();
    }
}

pub(super) fn base_command(executable: &Path, args: &[&str], path_env: Option<&OsStr>) -> Command {
    let mut cmd = Command::new(executable);
    cmd.args(args)
        .current_dir(std::env::temp_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(path) = path_env {
        cmd.env("PATH", path);
    }
    cmd
}

/// Runs a one-shot CLI command (such as `agy usage --json`) with closed stdin, bounded stdout and
/// stderr, and a hard timeout.
pub fn run_one_shot(
    executable: &Path,
    args: &[&str],
    path_env: Option<&OsStr>,
    timeout: Duration,
) -> Result<OneShotOutput, ProcError> {
    let mut cmd = base_command(executable, args, path_env);
    cmd.stdin(Stdio::null());
    let mut managed = ManagedChild::spawn(cmd)?;
    let stdout_pipe = managed.take_stdout().ok_or(ProcError::Io)?;
    let stderr_pipe = managed.take_stderr().ok_or(ProcError::Io)?;

    let (done_tx, done_rx) = mpsc::channel::<Result<Vec<u8>, ProcError>>();
    let stdout_thread = thread::spawn(move || {
        let res = read_bounded_strict(stdout_pipe, MAX_STDOUT_BYTES);
        let _ = done_tx.send(res);
    });
    let stderr_thread = spawn_stderr_reader(stderr_pipe);

    let deadline = Instant::now() + timeout;
    let mut stdout_result: Option<Result<Vec<u8>, ProcError>> = None;
    let mut exit_status: Option<ExitStatus> = None;

    loop {
        if managed.slot().is_cancelled() {
            managed.kill_and_reap();
            let _ = stdout_thread.join();
            let _ = stderr_thread.join();
            return Err(ProcError::Cancelled);
        }
        if stdout_result.is_none() {
            match done_rx.try_recv() {
                Ok(res) => {
                    if let Err(err) = res {
                        managed.kill_and_reap();
                        let _ = stdout_thread.join();
                        let _ = stderr_thread.join();
                        return Err(err);
                    }
                    stdout_result = Some(res);
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    stdout_result = Some(Err(ProcError::Io));
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        if exit_status.is_none() {
            if let Ok(Some(status)) = managed.try_reap() {
                exit_status = Some(status);
            }
        }
        if exit_status.is_some() && stdout_result.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            managed.kill_and_reap();
            let _ = stdout_thread.join();
            let _ = stderr_thread.join();
            return Err(ProcError::TimedOut);
        }
        thread::sleep(POLL_SLICE);
    }

    managed.kill_and_reap();
    let _ = stdout_thread.join();
    let stderr = stderr_thread.join().unwrap_or_default();
    let stdout = stdout_result.unwrap_or(Err(ProcError::Io))?;
    let status = exit_status.ok_or(ProcError::Io)?;
    Ok(OneShotOutput { status, stdout, stderr })
}

fn read_bounded_strict(mut reader: impl Read, max_bytes: usize) -> Result<Vec<u8>, ProcError> {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = reader.read(&mut buf).map_err(|_| ProcError::Io)?;
        if n == 0 {
            return Ok(out);
        }
        if out.len().saturating_add(n) > max_bytes {
            return Err(ProcError::OutputTooLarge);
        }
        out.extend_from_slice(&buf[..n]);
    }
}

pub(super) fn spawn_stderr_reader(mut reader: impl Read + Send + 'static) -> JoinHandle<String> {
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            let remaining = MAX_STDERR_BYTES.saturating_sub(out.len());
            if remaining > 0 {
                out.extend_from_slice(&buf[..n.min(remaining)]);
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    })
}
