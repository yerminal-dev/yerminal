//! Bounded, cancellable, process-tree-contained CLI runner for on-demand usage refresh.
//!
//! Guarantees:
//! - Hard wall-clock timeout across the entire process lifecycle.
//! - Strictly bounded stdout/stderr reads and bounded reader-thread joins, so a surviving
//!   descendant holding pipes open can never wedge the caller or `InFlightGuard`.
//! - Kills the child and its descendants on normal exit, error, timeout, and app exit
//!   (`stop_all_active`), without ever touching processes Yerminal did not start.
//! - Unix: dedicated process group (`process_group(0)`); leader exit is probed with `waitid`
//!   (`WNOWAIT`) so the leader stays unreaped (preventing PID/PGID reuse) until `-pgid` is killed.
//! - Windows: `CREATE_NO_WINDOW | CREATE_SUSPENDED`, assigned to a kill-on-close Job Object before
//!   resuming; fails spawn instead of running unconfined.

use std::ffi::OsStr;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use super::windows_job::{resume_process_threads, JobHandle, SPAWN_FLAGS};

pub const MAX_STDOUT_BYTES: usize = 1024 * 1024;
pub const MAX_STDERR_BYTES: usize = 64 * 1024;
pub(super) const POLL_SLICE: Duration = Duration::from_millis(20);
pub(super) const JOIN_BOUND: Duration = Duration::from_millis(500);
pub(super) const LEADER_EXIT_DRAIN: Duration = Duration::from_millis(150);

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
    fn new(job: JobHandle) -> Self {
        Self {
            state: Mutex::new(SlotState { job: Some(job), cancelled: false }),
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

#[cfg(unix)]
fn leader_exited_unreaped(pid: u32) -> bool {
    // SAFETY: zero-initialized `siginfo_t` as required by POSIX `waitid` with `WNOHANG`.
    // `WNOWAIT` leaves the child unreaped so its PID/PGID cannot be reused before cleanup.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::waitid(
            libc::P_PID,
            pid as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    rc == 0 && info.si_signo != 0
}

pub(super) struct ManagedChild {
    child: Child,
    slot: Arc<ProcessSlot>,
    status: Option<ExitStatus>,
    cleaned: bool,
}

impl ManagedChild {
    pub(super) fn spawn(mut cmd: Command) -> Result<Self, ProcError> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        let job = {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(SPAWN_FLAGS);
            JobHandle::kill_on_close().map_err(|_| ProcError::Spawn)?
        };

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
            use std::os::windows::io::AsRawHandle;
            if job.assign_process_handle(child.as_raw_handle() as _).is_err()
                || resume_process_threads(child.id()).is_err()
            {
                job.terminate();
                let mut child = child;
                let _ = child.kill();
                let _ = child.wait();
                return Err(ProcError::Spawn);
            }
            Arc::new(ProcessSlot::new(job))
        };
        #[cfg(not(any(unix, windows)))]
        let slot = Arc::new(ProcessSlot::new());

        register_slot(&slot);
        Ok(Self {
            child,
            slot,
            status: None,
            cleaned: false,
        })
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

    /// True once the direct child process has exited. On Unix this uses `waitid(..., WNOWAIT)` so
    /// the child remains unreaped and its PGID cannot be reused before `terminate_and_reap`.
    pub(super) fn leader_has_exited(&mut self) -> bool {
        if self.status.is_some() {
            return true;
        }
        #[cfg(unix)]
        {
            leader_exited_unreaped(self.child.id())
        }
        #[cfg(not(unix))]
        {
            if let Ok(Some(status)) = self.child.try_wait() {
                self.status = Some(status);
                return true;
            }
            false
        }
    }

    pub(super) fn wait_briefly_then_kill(&mut self, wait: Duration) {
        let deadline = Instant::now() + wait;
        while !self.leader_has_exited() && Instant::now() < deadline && !self.slot.is_cancelled() {
            thread::sleep(POLL_SLICE);
        }
        let _ = self.terminate_and_reap();
    }

    /// Terminates the entire process group / Windows job (even if the leader already exited) and
    /// reaps the leader, returning its exit status when available.
    pub(super) fn terminate_and_reap(&mut self) -> Option<ExitStatus> {
        if !self.cleaned {
            self.cleaned = true;
            {
                let mut state = self.slot.state.lock().unwrap_or_else(|p| p.into_inner());
                #[cfg(unix)]
                if let Some(pid) = state.pid.take() {
                    kill_process_group(pid);
                }
                #[cfg(windows)]
                if let Some(job) = state.job.take() {
                    job.terminate();
                    drop(job);
                }
                #[cfg(not(any(unix, windows)))]
                let _ = &mut state;
            }
            if self.status.is_none() {
                if !self.leader_has_exited() {
                    let _ = self.child.kill();
                }
                if let Ok(status) = self.child.wait() {
                    self.status = Some(status);
                }
            }
            unregister_slot(&self.slot);
        }
        self.status
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        let _ = self.terminate_and_reap();
    }
}

/// Reader thread paired with a completion channel so joins are always strictly time-bounded.
pub(super) struct BoundedThread<T> {
    rx: mpsc::Receiver<T>,
    handle: JoinHandle<()>,
    received: bool,
}

impl<T: Send + 'static> BoundedThread<T> {
    pub(super) fn spawn(work: impl FnOnce() -> T + Send + 'static) -> Self {
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            let value = work();
            let _ = tx.send(value);
        });
        Self { rx, handle, received: false }
    }

    pub(super) fn try_recv(&mut self) -> Result<T, mpsc::TryRecvError> {
        let result = self.rx.try_recv();
        if result.is_ok() {
            self.received = true;
        }
        result
    }

    /// Waits at most `limit` for the thread to finish; joins only if it finished in time so a
    /// rogue process holding an inherited pipe fd can never wedge the caller.
    pub(super) fn finish_within(self, limit: Duration) -> Option<T> {
        if self.received {
            if matches!(self.rx.recv_timeout(limit), Err(mpsc::RecvTimeoutError::Disconnected)) {
                let _ = self.handle.join();
            }
            return None;
        }
        let value = self.rx.recv_timeout(limit).ok()?;
        let _ = self.handle.join();
        Some(value)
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
/// stderr, and a hard timeout. Descendants are always killed on normal exit, error, timeout, and
/// app exit.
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

    let mut stdout_thread = BoundedThread::spawn(move || read_bounded_strict(stdout_pipe, MAX_STDOUT_BYTES));
    let stderr_thread = spawn_stderr_reader(stderr_pipe);

    let deadline = Instant::now() + timeout;
    let mut stdout_result: Option<Result<Vec<u8>, ProcError>> = None;
    let mut leader_drain_until: Option<Instant> = None;

    loop {
        if managed.slot().is_cancelled() {
            let _ = managed.terminate_and_reap();
            let _ = stdout_thread.finish_within(JOIN_BOUND);
            let _ = stderr_thread.finish_within(JOIN_BOUND);
            return Err(ProcError::Cancelled);
        }
        if stdout_result.is_none() {
            match stdout_thread.try_recv() {
                Ok(res) => {
                    if let Err(err) = res {
                        let _ = managed.terminate_and_reap();
                        let _ = stdout_thread.finish_within(JOIN_BOUND);
                        let _ = stderr_thread.finish_within(JOIN_BOUND);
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
        let leader_done = managed.leader_has_exited();
        if leader_done && stdout_result.is_some() {
            break;
        }
        let now = Instant::now();
        if leader_done {
            let drain_end = *leader_drain_until.get_or_insert_with(|| (now + LEADER_EXIT_DRAIN).min(deadline));
            if now >= drain_end {
                break;
            }
        }
        if now >= deadline {
            let _ = managed.terminate_and_reap();
            let _ = stdout_thread.finish_within(JOIN_BOUND);
            let _ = stderr_thread.finish_within(JOIN_BOUND);
            return Err(ProcError::TimedOut);
        }
        thread::sleep(POLL_SLICE);
    }

    // Always kill descendants before reaping so surviving children holding pipes open die now.
    let status = managed.terminate_and_reap();
    if managed.slot().is_cancelled() {
        let _ = stdout_thread.finish_within(JOIN_BOUND);
        let _ = stderr_thread.finish_within(JOIN_BOUND);
        return Err(ProcError::Cancelled);
    }
    let stdout = match stdout_result {
        Some(res) => {
            let _ = stdout_thread.finish_within(JOIN_BOUND);
            res?
        }
        None => stdout_thread.finish_within(JOIN_BOUND).ok_or(ProcError::TimedOut)??,
    };
    let stderr = stderr_thread.finish_within(JOIN_BOUND).unwrap_or_default();
    let status = status.ok_or(ProcError::Io)?;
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

pub(super) fn spawn_stderr_reader(mut reader: impl Read + Send + 'static) -> BoundedThread<String> {
    BoundedThread::spawn(move || {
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
