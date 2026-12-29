//! The PATH of the user's shell, for sub-agents. An app started from the desktop lacks what the
//! shell's start files add (nvm, for one), and a sub-agent is started without a shell. The shell is
//! asked once per run, as an interactive login shell with no terminal; only PATH is taken over and
//! nothing is logged.

use std::collections::hash_map::RandomState;
use std::ffi::{OsStr, OsString};
use std::hash::{BuildHasher, Hasher};
use std::io::Read;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, LazyLock, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use super::job::ProcessJob;

/// Longest the shell may take; also the longest a start can wait for it.
const LIMIT: Duration = Duration::from_secs(5);
/// Most output kept while looking for the answer.
const MAX_OUTPUT: usize = 1 << 20;
const FALLBACK_SHELL: &str = "/bin/bash";

static CACHE: LazyLock<Arc<PathCache>> = LazyLock::new(Arc::default);

/// Asks the shell in the background, once per run.
pub(super) fn start() {
    CACHE.start(LIMIT, || probe(&choose_shell(std::env::var_os("SHELL").as_deref()), &[], LIMIT));
}

/// The PATH a sub-agent gets: the shell's first, then what the app's own adds. `None` when the
/// shell gave none; the app's own then stays.
pub(super) fn sub_agent_path() -> Option<OsString> {
    start();
    merge(&CACHE.get()?, std::env::var_os("PATH").as_deref())
}

/// `shell` (`$SHELL`) when it is one that can be asked, else bash.
fn choose_shell(shell: Option<&OsStr>) -> PathBuf {
    shell
        .map(Path::new)
        .filter(|path| {
            let known = path.file_name().and_then(OsStr::to_str).is_some_and(|name| ["bash", "zsh", "fish", "sh"].contains(&name));
            known
                && path.is_absolute()
                && path.metadata().is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
        .map_or_else(|| PathBuf::from(FALLBACK_SHELL), Path::to_path_buf)
}

/// The command, in words every handled shell knows. A login bash reads `.bashrc` only when a login
/// file sources it, so without any login file it is sourced here, as the usual `.profile` does.
fn script(shell: &Path, home: Option<&Path>, begin: &str, end: &str) -> String {
    let ask = format!("echo {begin}; /usr/bin/printenv PATH; echo {end}");
    let bashrc_only = shell.file_name() == Some(OsStr::new("bash"))
        && home.is_some_and(|home| {
            home.join(".bashrc").is_file()
                && [".bash_profile", ".bash_login", ".profile"].iter().all(|file| !home.join(file).exists())
        });
    if bashrc_only {
        format!(". ~/.bashrc; {ask}")
    } else {
        ask
    }
}

/// A marker no start file prints by chance.
fn marker() -> String {
    format!("yerminal-{:016x}", RandomState::new().build_hasher().finish())
}

/// The PATH `shell` has after its start files, or `None` when it did not say within `limit`.
/// `envs` are set on top of the app's environment.
fn probe(shell: &Path, envs: &[(&str, &OsStr)], limit: Duration) -> Option<OsString> {
    let deadline = Instant::now() + limit;
    let home = envs.iter().find(|(key, _)| *key == "HOME").map(|(_, value)| PathBuf::from(value));
    let home = home.or_else(|| std::env::var_os("HOME").map(PathBuf::from));
    let (begin, end) = (marker(), marker());
    let mut command = Command::new(shell);
    command
        .args(["-l", "-i", "-c"])
        .arg(script(shell, home.as_deref(), &begin, &end))
        .envs(envs.iter().copied())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // A session of its own: no controlling terminal, and one group to kill.
    // SAFETY: `setsid` is async-signal-safe and touches no memory of the parent.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    #[cfg(target_os = "linux")]
    let tag = super::job::TerminalTag::new();
    #[cfg(target_os = "linux")]
    command.env(tag.env().0, tag.env().1);
    let mut child = command.spawn().ok()?;
    #[cfg(target_os = "linux")]
    let job = ProcessJob::for_session(Some(child.id()), tag);
    #[cfg(not(target_os = "linux"))]
    let job = ProcessJob::for_session(Some(child.id()));
    let answer = child.stdout.take().and_then(|stdout| {
        let (sender, receiver) = mpsc::channel();
        // Read apart: a program a start file left behind may hold the pipe open for ever.
        thread::spawn(move || sender.send(between(stdout, &begin, &end)));
        receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?
    });
    let answered = answer.is_some();
    thread::spawn(move || finish(child, job, answered, deadline));
    answer.filter(|path| !path.is_empty()).map(OsString::from_vec)
}

/// Reaps the shell. One that does not end by itself is killed with everything it started.
fn finish(mut child: Child, job: Option<ProcessJob>, answered: bool, deadline: Instant) {
    while answered && Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    // Before the shell is reaped: its process id, and group, cannot have been reused yet.
    if let Some(job) = job {
        job.terminate();
    }
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: the group of a child that is not reaped yet.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The line between the two marker lines of `output`, as soon as both are there.
fn between(mut output: impl Read, begin: &str, end: &str) -> Option<Vec<u8>> {
    let find = |all: &[u8], part: &[u8]| all.windows(part.len()).position(|window| window == part);
    let (begin, end) = (format!("{begin}\n"), format!("\n{end}\n"));
    let mut all = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = output.read(&mut chunk).ok().filter(|read| *read > 0)?;
        all.extend_from_slice(&chunk[..read]);
        if let Some(start) = find(&all, begin.as_bytes()).map(|at| at + begin.len()) {
            if let Some(length) = find(&all[start..], end.as_bytes()) {
                return Some(all[start..start + length].to_vec());
            }
        }
        if all.len() > MAX_OUTPUT {
            all.drain(..all.len() - MAX_OUTPUT / 2);
        }
    }
}

/// `shell`'s entries, then those only `own` has; absolute ones only. `None` when the shell's PATH
/// has none.
fn merge(shell: &OsStr, own: Option<&OsStr>) -> Option<OsString> {
    let mut entries: Vec<PathBuf> = Vec::new();
    let mut add = |path: &OsStr| {
        for entry in std::env::split_paths(OsStr::from_bytes(path.as_bytes())) {
            if entry.is_absolute() && !entries.contains(&entry) {
                entries.push(entry);
            }
        }
        entries.len()
    };
    if add(shell) == 0 {
        return None;
    }
    own.map(&mut add);
    std::env::join_paths(entries).ok()
}

#[derive(Default)]
struct PathState {
    deadline: Option<Instant>,
    /// Set once the shell answered or failed.
    answer: Option<Option<OsString>>,
}

/// The one answer of the shell.
#[derive(Default)]
struct PathCache {
    state: Mutex<PathState>,
    answered: Condvar,
}

impl PathCache {
    fn start(self: &Arc<Self>, limit: Duration, probe: impl FnOnce() -> Option<OsString> + Send + 'static) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.deadline.is_some() {
            return;
        }
        state.deadline = Some(Instant::now() + limit);
        let cache = Arc::clone(self);
        thread::spawn(move || {
            let answer = probe();
            cache.state.lock().unwrap_or_else(PoisonError::into_inner).answer = Some(answer);
            cache.answered.notify_all();
        });
    }

    /// The answer, waiting for it until the limit at most.
    fn get(&self) -> Option<OsString> {
        let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let left = state.deadline?.saturating_duration_since(Instant::now());
        let (state, _) = self
            .answered
            .wait_timeout_while(state, left, |state| state.answer.is_none())
            .unwrap_or_else(PoisonError::into_inner);
        state.answer.clone().flatten()
    }
}

#[cfg(test)]
mod tests;
