//! App exit with real processes that detached from their terminal.

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};

use super::*;
use crate::terminal::job::{ProcessJob, TerminalTag};
use crate::terminal::test_support::fake_session_with_job;

/// A real shell in a session of its own that starts one `nohup`ed process; both ignore a hangup.
fn session_with_a_detached_process(tag: TerminalTag) -> (Arc<TerminalSession>, u32) {
    let mut shell = Command::new("setsid")
        .args(["sh", "-c", "nohup sleep 300 >/dev/null 2>&1 & echo $!; wait"])
        .env(tag.env().0, tag.env().1)
        .stdout(Stdio::piped())
        .spawn()
        .expect("start shell");
    let mut line = String::new();
    BufReader::new(shell.stdout.take().expect("shell output"))
        .read_line(&mut line)
        .expect("read pid");
    let job = ProcessJob::for_session(Some(shell.id()), tag);
    let child = FakeChild { exited: false, try_wait_fails: false };
    let session = fake_session_with_job(child, None, job);
    // Reaps the shell once it is gone.
    std::thread::spawn(move || shell.wait());
    (session, line.trim().parse().expect("a pid"))
}

/// Whether the process is still running; stops it in that case, so a failing test leaves nothing.
fn survived(pid: u32) -> bool {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).unwrap_or_default();
    let alive = status.contains("PPid:") && !status.contains("State:\tZ");
    if alive {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
    alive
}

#[test]
fn app_exit_stops_detached_processes_of_open_and_just_closed_terminals() {
    let (open, open_pid) = session_with_a_detached_process(TerminalTag::new());
    let (closed, closed_pid) = session_with_a_detached_process(TerminalTag::new());
    let mut manager = SessionManager::default();
    manager.sessions.insert("open".to_owned(), open);
    manager.sessions.insert("closed".to_owned(), closed);
    let manager = Mutex::new(manager);

    close_session(&manager, "closed").expect("close session");
    let pending = manager.lock().unwrap().close_all();
    reap_all_on_exit(pending);
    let left = [survived(open_pid), survived(closed_pid)];
    assert_eq!(left, [false, false]);
}
