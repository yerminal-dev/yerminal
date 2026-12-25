//! Measures real child processes: sysinfo lists threads as processes on Linux.

use std::process::{Child, Command, Stdio};
use std::time::Duration;

use super::super::*;
use super::root;

const HELPER_ENV: &str = "YERMINAL_TEST_THREADED_HELPER";
const HELPER_THREADS: usize = 8;

/// Kills and reaps the child when a test ends, also when it fails.
struct Running(Child);

impl Running {
    fn start(command: &mut Command) -> Self {
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start test process");
        Self(child)
    }

    fn root(&self) -> TerminalProcessRoot {
        let pid = self.0.id();
        root("child", Some(pid), read_process_start_time(pid), true)
    }

    fn thread_count(&self) -> usize {
        std::fs::read_dir(format!("/proc/{}/task", self.0.id())).map_or(0, |tasks| tasks.count())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Not a test: the body of the child process started by the thread test below.
#[test]
fn threaded_helper() {
    if std::env::var_os(HELPER_ENV).is_none() {
        return;
    }
    for _ in 0..HELPER_THREADS {
        std::thread::spawn(|| std::thread::sleep(Duration::from_secs(20)));
    }
    std::thread::sleep(Duration::from_secs(20));
}

fn start_threaded_helper() -> Running {
    let module = module_path!().split_once("::").expect("module path").1;
    let helper = Running::start(
        Command::new(std::env::current_exe().expect("test binary"))
            .args(["--exact", &format!("{module}::threaded_helper")])
            .env(HELPER_ENV, "1"),
    );
    for _ in 0..200 {
        if helper.thread_count() > HELPER_THREADS {
            return helper;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("the helper never started its threads");
}

#[test]
fn threads_of_a_process_are_not_counted_as_processes() {
    let helper = start_threaded_helper();
    let mut monitor = TerminalResourceMonitor::default();
    let report = monitor.collect_report(vec![helper.root()], vec![helper.root()]);
    assert!(report.sessions[0].available);
    assert_eq!(report.sessions[0].process_count, 1);
    assert_eq!(report.total.process_count, 1);
}

#[test]
fn threads_do_not_count_as_descendants() {
    let helper = start_threaded_helper();
    let mut system = System::new().expect("process table");
    assert!(roots_with_descendants(&mut system, &[helper.root()]).is_empty());
}
