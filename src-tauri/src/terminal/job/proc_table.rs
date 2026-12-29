//! The parts of `/proc` the terminal tree needs, and signals that cannot hit a reused pid.

use std::{fs, io, ptr::null};

/// A process, told apart from a later one with the same pid by its start time (clock ticks).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Identity {
    pub(super) pid: i32,
    pub(super) start: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Process {
    pub(super) identity: Identity,
    pub(super) parent: i32,
    pub(super) session: i32,
    pub(super) uid: u32,
    /// False for a process that has exited but was not reaped yet.
    pub(super) running: bool,
    /// Value of the tag variable; `None` when it is not set or not readable.
    pub(super) tags: Option<String>,
}

struct Stat {
    running: bool,
    parent: i32,
    session: i32,
    start: u64,
}

/// Every process on the machine, with the value of `tag_env` for those that show it.
pub(super) fn read_all(tag_env: &str) -> Vec<Process> {
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse().ok())
        .filter_map(|pid| read_process(pid, tag_env))
        .collect()
}

pub(super) fn identity(pid: i32) -> Option<Identity> {
    read_stat(pid).map(|stat| Identity { pid, start: stat.start })
}

pub(super) fn is_running(identity: Identity) -> bool {
    read_stat(identity.pid).is_some_and(|stat| stat.start == identity.start && stat.running)
}

fn read_process(pid: i32, tag_env: &str) -> Option<Process> {
    let stat = read_stat(pid)?;
    Some(Process {
        identity: Identity { pid, start: stat.start },
        parent: stat.parent,
        session: stat.session,
        uid: read_real_uid(pid)?,
        running: stat.running,
        // Other users' environments are not readable; that only means "no tag known".
        tags: fs::read(format!("/proc/{pid}/environ"))
            .ok()
            .and_then(|environ| find_variable(&environ, tag_env)),
    })
}

fn read_stat(pid: i32) -> Option<Stat> {
    parse_stat(&fs::read(format!("/proc/{pid}/stat")).ok()?)
}

/// The program name (field 2) may hold spaces and parentheses, so fields are counted after its end.
fn parse_stat(stat: &[u8]) -> Option<Stat> {
    let name_end = stat.iter().rposition(|byte| *byte == b')')?;
    let fields = std::str::from_utf8(stat.get(name_end + 1..)?).ok()?;
    let mut fields = fields.split_ascii_whitespace();
    let state = fields.next()?;
    let parent = fields.next()?.parse().ok()?;
    let session = fields.nth(1)?.parse().ok()?;
    let start = fields.nth(15)?.parse().ok()?;
    Some(Stat { running: !matches!(state, "Z" | "X" | "x"), parent, session, start })
}

fn read_real_uid(pid: i32) -> Option<u32> {
    let status = fs::read(format!("/proc/{pid}/status")).ok()?;
    let status = String::from_utf8_lossy(&status);
    let line = status.lines().find_map(|line| line.strip_prefix("Uid:"))?;
    line.split_ascii_whitespace().next()?.parse().ok()
}

fn find_variable(environ: &[u8], name: &str) -> Option<String> {
    environ.split(|byte| *byte == 0).find_map(|entry| {
        let value = entry.strip_prefix(name.as_bytes())?.strip_prefix(b"=")?;
        Some(String::from_utf8_lossy(value).into_owned())
    })
}

/// Sends `signals` to exactly this process. The pidfd is opened before the start time is checked,
/// so the pid cannot change hands in between. Failures mean the process is gone or not ours.
pub(super) fn signal(identity: Identity, signals: &[i32]) {
    // SAFETY: pidfd_open takes a pid and flags and returns a new descriptor or -1.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, identity.pid, 0) } as libc::c_int;
    let no_pidfd = fd < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::ENOSYS);
    if is_running(identity) {
        for signal in signals {
            if fd >= 0 {
                // SAFETY: `fd` is an open pidfd; a null siginfo asks for a plain kill().
                unsafe { libc::syscall(libc::SYS_pidfd_send_signal, fd, *signal, null::<libc::siginfo_t>(), 0) };
            } else if no_pidfd {
                // Kernels before 5.3: the start time was checked just now.
                // SAFETY: plain FFI; the pid is positive, so no process group is addressed.
                unsafe { libc::kill(identity.pid, *signal) };
            }
        }
    }
    if fd >= 0 {
        // SAFETY: `fd` was opened above and is closed exactly once.
        unsafe { libc::close(fd) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stat_fields_are_counted_after_a_name_with_spaces_and_parentheses() {
        let line = b"42 (a) b (c) S 7 42 40 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 1 0 98765 1000 2";
        let stat = parse_stat(line).expect("parse stat");
        assert_eq!((stat.parent, stat.session, stat.start), (7, 40, 98765));
        assert!(stat.running);
        assert!(parse_stat(b"42 (gone) Z").is_none());
    }

    #[test]
    fn a_variable_is_found_by_its_whole_name() {
        let environ = b"XTAGS=no\0TAGS_MORE=no\0TAGS=a/b\0";
        assert_eq!(find_variable(environ, "TAGS").as_deref(), Some("a/b"));
        assert_eq!(find_variable(environ, "TAG"), None);
    }

    #[test]
    fn a_reused_pid_is_not_signalled() {
        let mut child = std::process::Command::new("sleep").arg("30").spawn().expect("start sleep");
        let real = identity(child.id() as i32).expect("child identity");
        signal(Identity { start: real.start + 1, ..real }, &[libc::SIGKILL]);
        let survived = is_running(real);
        signal(real, &[libc::SIGKILL]);
        let status = child.wait().expect("reap sleep");
        assert!(survived, "a process with another start time was signalled");
        assert!(!status.success());
    }
}
