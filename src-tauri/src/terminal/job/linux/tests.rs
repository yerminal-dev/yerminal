//! Every test starts real processes; `Started` stops them again, also when a test fails.

use std::{
    collections::HashSet,
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use super::*;
use crate::terminal::job::proc_table::{identity, is_running, signal};

const WAIT: Duration = Duration::from_secs(5);

/// A stand-in for a terminal's shell: a session leader that prints one pid per started process.
struct Started {
    shell: Child,
    tree: TerminalTree,
    processes: Vec<Identity>,
}

impl Started {
    /// Runs `script`, which must print `count` pids, in a terminal tagged `tag`.
    fn run(tag: TerminalTag, script: &str, count: usize) -> Self {
        let mut shell = Command::new("setsid")
            .args(["sh", "-c", script])
            .env(tag.env().0, tag.env().1)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("start shell");
        let tree = TerminalTree::new(tag, Some(shell.id()));
        let output = BufReader::new(shell.stdout.take().expect("shell output"));
        let mut started = Self { shell, tree, processes: Vec::new() };
        for line in output.lines().take(count) {
            let pid = line.expect("read pid").trim().parse().expect("a pid");
            started.processes.push(identity(pid).expect("started process is alive"));
        }
        assert_eq!(started.processes.len(), count, "the script ended early");
        started
    }

    fn running(&self) -> Vec<Identity> {
        self.processes.iter().copied().filter(|process| is_running(*process)).collect()
    }

    fn shell_is_running(&self) -> bool {
        self.tree.shell.is_some_and(is_running)
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        for process in &self.processes {
            signal(*process, &[libc::SIGKILL]);
        }
        let _ = self.shell.kill();
        let _ = self.shell.wait();
    }
}

fn wait_until(mut condition: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + WAIT;
    while !condition() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    true
}

#[test]
fn every_way_of_detaching_from_the_terminal_is_stopped() {
    for (name, script) in [
        ("plain child", "sleep 300 & echo $!; wait"),
        ("nohup", "nohup sleep 300 >/dev/null 2>&1 & echo $!; wait"),
        ("own session", "setsid sh -c 'echo $$; exec sleep 300' & wait"),
        ("ignored signals", "sh -c 'trap \"\" HUP TERM INT; echo $$; sleep 300; sleep 300' & wait"),
        ("double fork", "(setsid sh -c 'echo $$; exec sleep 300' &); sleep 300"),
        ("cleaned environment", "env -i \"$(command -v sleep)\" 300 & echo $!; wait"),
        ("stopped", "sleep 300 & echo $!; kill -STOP $!; wait"),
    ] {
        let started = Started::run(TerminalTag::nested_in(None), script, 1);
        terminate(&[&started.tree]);
        assert!(started.running().is_empty(), "{name}: the process survived");
        assert!(!started.shell_is_running(), "{name}: the shell survived");
    }
}

#[test]
fn a_daemon_is_stopped_after_its_shell_has_exited() {
    let mut started = Started::run(
        TerminalTag::nested_in(None),
        "(setsid sh -c 'echo $$; exec sleep 300' &)",
        1,
    );
    started.shell.wait().expect("the shell exits by itself");
    assert_eq!(started.running().len(), 1);
    terminate(&[&started.tree]);
    assert!(started.running().is_empty());
}

#[test]
fn a_process_that_keeps_forking_is_stopped() {
    // Each generation starts the next one in a new session and exits.
    let script = "f='echo $$; sleep 0.02; setsid sh -c \"$f\" & exit'; export f; trap '' HUP TERM; \
                  setsid sh -c \"$f\" & sleep 300";
    let started = Started::run(TerminalTag::nested_in(None), script, 3);
    terminate(&[&started.tree]);
    let mut known = HashSet::new();
    assert!(find_targets(&[&started.tree], &mut known).is_empty());
}

#[test]
fn programs_may_exit_on_their_own_and_the_wait_ends_with_them() {
    let folder = tempfile::tempdir().expect("temp folder");
    let file = folder.path().join("saved");
    let script = format!(
        "sh -c 'trap \"echo saved > {}; exit\" TERM; echo $$; while :; do sleep 0.05; done' & wait",
        file.display()
    );
    let started = Started::run(TerminalTag::nested_in(None), &script, 1);
    terminate(&[&started.tree]);
    assert!(file.exists(), "the program was killed before it could save");
    assert!(started.running().is_empty());
}

#[test]
fn another_terminal_and_unrelated_processes_are_left_alone() {
    let closed = Started::run(TerminalTag::nested_in(None), "sleep 300 & echo $!; wait", 1);
    let other = Started::run(
        TerminalTag::nested_in(None),
        "nohup sleep 300 >/dev/null 2>&1 & echo $!; wait",
        1,
    );
    terminate(&[&closed.tree]);
    assert!(closed.running().is_empty());
    assert_eq!(other.running().len(), 1);
    assert!(other.shell_is_running());

    terminate(&[&other.tree]);
    assert!(other.running().is_empty());
}

#[test]
fn a_nested_terminal_ends_with_the_outer_one_but_not_the_other_way_round() {
    let script = "nohup sleep 300 >/dev/null 2>&1 & echo $!; wait";
    let outer_tag = TerminalTag::nested_in(None);
    let inner_tag = TerminalTag::nested_in(Some(outer_tag.env().1));
    let outer = Started::run(outer_tag, script, 1);
    let inner = Started::run(inner_tag.clone(), script, 1);
    terminate(&[&inner.tree]);
    assert!(inner.running().is_empty());
    assert_eq!(outer.running().len(), 1, "closing the inner terminal reached the outer one");

    let inner = Started::run(inner_tag, script, 1);
    terminate(&[&outer.tree]);
    assert!(outer.running().is_empty());
    assert!(wait_until(|| inner.running().is_empty()), "the inner terminal survived");
}

fn process(pid: i32, parent: i32, session: i32, tags: Option<&str>) -> Process {
    Process {
        identity: Identity { pid, start: 1 },
        parent,
        session,
        uid: 1000,
        running: true,
        tags: tags.map(str::to_owned),
    }
}

fn member_pids(processes: &[Process], tag: &TerminalTag, known: &[Identity], own_pid: i32) -> Vec<i32> {
    members(processes, &[tag], &known.iter().copied().collect(), own_pid)
        .iter()
        .map(|process| process.identity.pid)
        .collect()
}

#[test]
fn members_are_tagged_processes_and_what_is_linked_to_them() {
    let tag = TerminalTag::nested_in(None);
    let own = tag.env().1.to_owned();
    let processes = [
        process(10, 1, 10, Some(&own)),
        process(11, 10, 10, None),
        process(12, 11, 12, None),
        process(13, 1, 12, None),
        process(20, 1, 20, None),
        process(21, 10, 10, Some("another-terminal")),
    ];
    assert_eq!(member_pids(&processes, &tag, &[], 500), [10, 11, 12, 13]);
}

#[test]
fn the_app_its_ancestors_and_init_are_never_members() {
    let tag = TerminalTag::nested_in(None);
    let own = tag.env().1.to_owned();
    // Everything carries the tag, as if the app ran inside the terminal it closes.
    let processes = [
        process(1, 0, 1, Some(&own)),
        process(30, 1, 30, Some(&own)),
        process(31, 30, 30, Some(&own)),
        process(32, 31, 30, Some(&own)),
        process(33, 32, 33, Some(&own)),
    ];
    assert_eq!(member_pids(&processes, &tag, &[], 32), [33]);
}

#[test]
fn a_known_member_counts_only_with_the_same_start_time() {
    let tag = TerminalTag::nested_in(None);
    let processes = [process(40, 1, 40, None), process(41, 40, 40, None)];
    assert_eq!(member_pids(&processes, &tag, &[Identity { pid: 40, start: 1 }], 500), [40, 41]);
    assert!(member_pids(&processes, &tag, &[Identity { pid: 40, start: 9 }], 500).is_empty());
}
