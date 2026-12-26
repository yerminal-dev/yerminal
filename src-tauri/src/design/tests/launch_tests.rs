//! Checking the programs `design_open` starts, and walking a process tree.

use crate::design::launch::{host_id, pids_to_stop, tree_of, validate, LaunchSpec, ProcInfo, LAUNCHED_PREFIX, MAX_ARGS};
use crate::design::DesignError;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|a| (*a).to_owned()).collect()
}

#[test]
fn validate_defaults_cwd_to_the_project_and_joins_relative_folders() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("ui")).unwrap();
    let spec = validate("  app.exe ", &args(&["a b", "--x"]), None, root.path()).unwrap();
    assert_eq!(spec, LaunchSpec { command: "app.exe".into(), args: args(&["a b", "--x"]), cwd: root.path().to_path_buf() });
    let spec = validate("app.exe", &[], Some("ui"), root.path()).unwrap();
    assert_eq!(spec.cwd, root.path().join("ui"));
    let absolute = root.path().join("ui");
    let spec = validate("app.exe", &[], Some(absolute.to_str().unwrap()), root.path()).unwrap();
    assert_eq!(spec.cwd, absolute);
}

#[test]
fn validate_refuses_bad_input() {
    let root = tempfile::tempdir().unwrap();
    let many: Vec<String> = (0..=MAX_ARGS).map(|i| i.to_string()).collect();
    let cases: Vec<(&str, Vec<String>, Option<&str>)> = vec![
        ("", vec![], None),
        ("x\u{7}.exe", vec![], None),
        ("tool.bat", vec![], None),
        ("C:/x/TOOL.Cmd", vec![], None),
        ("a.exe", many, None),
        ("a.exe", args(&["a\0b"]), None),
        ("a.exe", vec![], Some("nope")),
        ("a.exe", vec![], Some("a\nb")),
    ];
    for (command, list, cwd) in cases {
        let result = validate(command, &list, cwd, root.path());
        assert!(matches!(result, Err(DesignError::BadInput(_))), "{command:?} {cwd:?}: {result:?}");
    }
}

#[test]
fn names_and_ids() {
    let spec = |c: &str| LaunchSpec { command: c.into(), args: vec![], cwd: Default::default() };
    assert_eq!(spec("C:\\apps\\My App.exe").name(), "My App");
    assert_eq!(spec("./bin/tool").name(), "tool");
    assert_eq!(spec(".hidden").name(), ".hidden");
    assert_eq!(host_id(12), format!("{LAUNCHED_PREFIX}12"));
}

#[test]
fn tree_lists_children_before_parents_and_survives_cycles() {
    let parents = [(2, 1), (3, 2), (4, 1), (9, 8), (1, 3)];
    let tree = tree_of(1, &parents);
    assert_eq!(tree.last(), Some(&1));
    assert!(!tree.contains(&9));
    let at = |pid| tree.iter().position(|p| *p == pid).unwrap();
    assert!(at(3) < at(2) && at(2) < at(1) && at(4) < at(1));
    assert_eq!(tree.len(), 4);
}

fn proc_info(pid: u32, ppid: Option<u32>, pgrp: Option<u32>, start_time: u64) -> ProcInfo {
    ProcInfo { pid, ppid, pgrp, start_time }
}

#[test]
fn pids_to_stop_targets_only_our_tree_and_refuses_reused_or_own_pids() {
    let procs = [
        proc_info(10, Some(1), Some(10), 100),   // own yerminal
        proc_info(50, Some(1), Some(50), 150),   // unrelated app
        proc_info(100, Some(10), Some(100), 200), // launched root
        proc_info(101, Some(100), Some(100), 201), // direct child
        proc_info(102, Some(1), Some(100), 202), // orphaned grandchild in same pgrp
        proc_info(103, Some(100), Some(100), 150), // older than root: ignored
    ];
    let stop = pids_to_stop(100, Some(200), 10, Some(10), &procs);
    assert!(stop.contains(&100) && stop.contains(&101) && stop.contains(&102));
    assert!(!stop.contains(&10) && !stop.contains(&50) && !stop.contains(&103));
    assert_eq!(stop.last(), Some(&100));

    // Mismatched start_time (reused PID) stops nothing.
    assert!(pids_to_stop(100, Some(999), 10, Some(10), &procs).is_empty());
    // Unknown start_time refuses to signal anything even when root is present.
    assert!(pids_to_stop(100, None, 10, Some(10), &procs).is_empty());
    // Refuses to target own PID or own process group.
    assert!(pids_to_stop(10, Some(100), 10, Some(10), &procs).is_empty());
    let in_own_group = [
        proc_info(10, Some(1), Some(10), 100),
        proc_info(100, Some(10), Some(10), 200),
        proc_info(101, Some(100), Some(10), 201),
    ];
    assert!(pids_to_stop(100, Some(200), 10, Some(10), &in_own_group).is_empty());

    // Wrapper exited, orphaned child in pgrp 100 (and its own child) is still stopped when born is known.
    let without_root = [
        proc_info(10, Some(1), Some(10), 100),
        proc_info(50, Some(1), Some(50), 150),
        proc_info(102, Some(1), Some(100), 202),
        proc_info(103, Some(102), Some(103), 203),
    ];
    let stopped = pids_to_stop(100, Some(200), 10, Some(10), &without_root);
    assert_eq!(stopped, vec![103, 102]);
    // Without known start_time, orphaned child is not touched either.
    assert!(pids_to_stop(100, None, 10, Some(10), &without_root).is_empty());
}

#[cfg(target_os = "linux")]
#[test]
fn stop_tree_stops_orphaned_app_after_wrapper_exits_and_keeps_bystander() {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    // Wrapper spawns a real long-running child in our process group and exits immediately.
    let wrapper = Command::new("sh")
        .args(["-c", "sleep 30 >/dev/null & echo $!"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("spawn wrapper");
    let wrapper_pid = wrapper.id();
    // Capture start_time BEFORE reaping the wrapper, just like spawn_with_start.
    let born = crate::design::launch::process_start(wrapper_pid);
    assert!(born.is_some(), "start_time must be captured while wrapper is unreaped");
    let out = wrapper.wait_with_output().expect("wait wrapper");
    let real_pid: u32 = String::from_utf8_lossy(&out.stdout).trim().parse().expect("child pid");

    let mut bystander = Command::new("sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("spawn bystander");

    // Remember with the captured start_time (not re-read after wrapper exited), then stop().
    let id = crate::design::launch::remember(crate::design::launch::Started {
        pid: wrapper_pid,
        hwnd: 123,
        start_time: born,
    });
    assert!(crate::design::launch::stop(&id));

    let deadline = Instant::now() + Duration::from_secs(2);
    let real_dead = loop {
        if !std::path::Path::new(&format!("/proc/{real_pid}")).exists() {
            break true;
        }
        // Check if zombie (cannot reap grandchild directly; dead or gone counts).
        if let Ok(stat) = std::fs::read_to_string(format!("/proc/{real_pid}/stat")) {
            if stat.rsplit_once(')').and_then(|(_, r)| r.split_whitespace().next()) == Some("Z") {
                break true;
            }
        }
        if Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let bystander_alive = matches!(bystander.try_wait(), Ok(None));

    // Clean up bystander (and real_pid if test ever failed).
    let _ = bystander.kill();
    let _ = bystander.wait();
    if !real_dead {
        let _ = Command::new("kill").args(["-9", &real_pid.to_string()]).status();
    }
    assert!(real_dead, "real child must be stopped even after wrapper exited");
    assert!(bystander_alive, "unrelated process must stay alive");
}

#[cfg(target_os = "linux")]
#[test]
fn stop_tree_kills_only_our_started_tree_and_leaves_unrelated_process() {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let mut ours = Command::new("sh")
        .args(["-c", "sleep 30 & sleep 30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("spawn tree");
    let mut bystander = Command::new("sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("spawn bystander");

    // Let the shell spawn its background child.
    std::thread::sleep(Duration::from_millis(80));
    let tree_pid = ours.id();
    let born = crate::design::launch::process_start(tree_pid);
    crate::design::launch::stop_tree(tree_pid, born);

    let deadline = Instant::now() + Duration::from_secs(2);
    let exited = loop {
        if let Ok(Some(_)) = ours.try_wait() {
            break true;
        }
        if Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let bystander_alive = matches!(bystander.try_wait(), Ok(None));

    // Always clean up the bystander we started.
    let _ = bystander.kill();
    let _ = bystander.wait();
    if !exited {
        let _ = ours.kill();
        let _ = ours.wait();
    }
    assert!(exited, "our started tree should have stopped");
    assert!(bystander_alive, "unrelated process must stay alive");
}
