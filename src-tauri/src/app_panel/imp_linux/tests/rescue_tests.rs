use super::super::rescue::{spawn_detached, Rescue};
use super::*;
use crate::app_panel_rescue::{self, RescueWindow};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

fn start_with_rescue(
    profile: HostProfile,
    dir: &Path,
) -> (Arc<FakeHost>, Arc<Session>, Arc<AtomicUsize>) {
    let mut main = window(MAIN, rect(50, 40, 1000, 800));
    (main.pid, main.title) = (std::process::id(), "yerminal".to_owned());
    let mut app = window(APP, rect(5, 6, 300, 200));
    (app.pid, app.class) = (4242, "app.example".to_owned());
    let mut other = window(OTHER, rect(7, 8, 320, 240));
    (other.pid, other.class) = (5353, "other.example".to_owned());
    let host = Arc::new(FakeHost {
        profile,
        desk: Mutex::new(Desk {
            windows: vec![main, app, other],
            calls: Vec::new(),
            active: Some(MAIN),
            list_fails: false,
            place_fails: false,
            vetoes_close: false,
            release_fails: (0, HostError::NotAnswering),
            size_answer: None,
            events: None,
        }),
    });
    let spawned = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&spawned);
    let mut session = Session::new(
        host.clone(),
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session.close_wait = Duration::from_millis(60);
    session.retry_every = Duration::from_millis(20);
    session.rescue = Rescue::with_spawner(move |path| {
        assert!(
            path.exists(),
            "rescue file must exist before watchdog starts"
        );
        count.fetch_add(1, Ordering::SeqCst);
        true
    });
    session.remember_rescue_dir(dir.to_path_buf());
    (host, Arc::new(session), spawned)
}

fn rescue_file_path(dir: &Path) -> PathBuf {
    dir.join(app_panel_rescue::rescue_file_name(std::process::id()))
}

#[test]
fn x11_session_updates_rescue_file_on_attach_and_giveback() {
    let dir = tempfile::tempdir().unwrap();
    let (_host, session, spawned) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    assert!(!path.exists());

    host_window(&session, "a", APP);
    let first = app_panel_rescue::read_file(&path).expect("rescue file after first attach");
    assert_eq!(first.owner_pid, std::process::id());
    assert_eq!(first.owner_started, app_panel_rescue::own_start_time());
    assert_eq!(
        first.windows,
        [RescueWindow {
            hwnd: APP,
            pid: 4242,
            class: "app.example".to_owned(),
            x: 5,
            y: 6,
            width: 300,
            height: 200,
            backdrop: None,
            hidden: false,
        }]
    );
    assert_eq!(spawned.load(Ordering::SeqCst), 1, "watchdog started once");

    // Second hosted window updates the file without starting a second watchdog.
    host_window(&session, "b", OTHER);
    let second = app_panel_rescue::read_file(&path).expect("rescue file after second attach");
    assert_eq!(second.windows.len(), 2);
    assert_eq!(second.windows[0].hwnd, APP);
    assert!(second.windows[0].hidden);
    assert_eq!(second.windows[1].hwnd, OTHER);
    assert_eq!(second.windows[1].pid, 5353);
    assert_eq!(second.windows[1].class, "other.example");
    assert!(!second.windows[1].hidden);
    assert_eq!(spawned.load(Ordering::SeqCst), 1, "still only one watchdog");

    // Closing one window removes it from the rescue file while keeping the remaining one.
    session.close("b", view(DOCK, 1.0));
    let after_one = app_panel_rescue::read_file(&path).expect("rescue file still needed");
    assert_eq!(after_one.windows.len(), 1);
    assert_eq!(after_one.windows[0].hwnd, APP);
    assert!(!after_one.windows[0].hidden);

    // Clean close of the last window removes the rescue file.
    session.close("a", view(DOCK, 1.0));
    assert!(!path.exists(), "rescue file removed when no windows remain");
}

#[test]
fn x11_session_keeps_window_in_rescue_file_while_giveback_retries() {
    let dir = tempfile::tempdir().unwrap();
    let (host, session, _) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    host_window(&session, "a", APP);

    {
        let mut desk = host.desk();
        desk.vetoes_close = true;
        desk.release_fails = (1, HostError::NotAnswering);
    }
    session.close("a", view(DOCK, 1.0));
    // Give-back failed once, so APP is still leaving and must stay in the rescue file.
    let pending = app_panel_rescue::read_file(&path).expect("leaving window kept in rescue file");
    assert_eq!(pending.windows.len(), 1);
    assert_eq!(pending.windows[0].hwnd, APP);
    assert_eq!(pending.windows[0].pid, 4242);
    assert_eq!(pending.windows[0].class, "app.example");

    std::thread::sleep(session.retry_every * 2);
    session.retry_release();
    session.apply_now();
    assert!(
        !path.exists(),
        "file removed once retry gives the window back"
    );
}

#[test]
fn x11_release_all_removes_file_on_clean_exit_and_keeps_it_on_failure() {
    let dir = tempfile::tempdir().unwrap();
    let (_host, session, _) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    host_window(&session, "a", APP);
    assert!(path.exists());
    session.release_all(false);
    assert!(!path.exists(), "clean give-back deletes rescue file");

    let dir2 = tempfile::tempdir().unwrap();
    let (host2, session2, _) = start_with_rescue(POLL, dir2.path());
    let path2 = rescue_file_path(dir2.path());
    host_window(&session2, "a", APP);
    host2.desk().release_fails = (1, HostError::NotAnswering);
    session2.release_all(false);
    assert!(path2.exists(), "failed release keeps file for watchdog");
    // Second exit call (RunEvent::Exit after Destroyed) must not remove the abandoned file.
    session2.release_all(false);
    assert!(
        path2.exists(),
        "abandoned file must stay across second exit call"
    );
}

#[test]
fn gnome_session_writes_no_rescue_file_and_starts_no_watchdog() {
    let dir = tempfile::tempdir().unwrap();
    let (_host, session, spawned) = start_with_rescue(HOST, dir.path());
    let empty_dir = || std::fs::read_dir(dir.path()).unwrap().count() == 0;

    host_window(&session, "a", APP);
    assert!(empty_dir());
    assert_eq!(spawned.load(Ordering::SeqCst), 0);

    host_window(&session, "b", OTHER);
    session.set_visible(false, 1);
    session.set_visible(true, 2);
    session.close("b", view(DOCK, 1.0));
    session.release_all(false);

    assert!(empty_dir(), "GNOME must never write a rescue file");
    assert_eq!(
        spawned.load(Ordering::SeqCst),
        0,
        "GNOME must never spawn a watchdog"
    );
}

#[test]
fn detached_watchdog_has_own_session_null_stdio_and_no_zombie() {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("info");
    let mut cmd = Command::new("/bin/sh");
    cmd.args([
        "-c",
        "exec 3>\"$1.fds\" && (readlink /proc/$$/fd/0 /proc/$$/fd/1 /proc/$$/fd/2) >&3 && cp /proc/$$/stat \"$1.stat\"",
        "--",
    ])
    .arg(&out);
    spawn_detached(&mut cmd).unwrap();

    let stat_path = dir.path().join("info.stat");
    let fds_path = dir.path().join("info.fds");
    let deadline = Instant::now() + Duration::from_secs(5);
    while (!stat_path.exists()
        || std::fs::read_to_string(&stat_path)
            .unwrap_or_default()
            .is_empty())
        && Instant::now() < deadline
    {
        std::thread::sleep(Duration::from_millis(20));
    }

    let child_stat = std::fs::read_to_string(&stat_path).expect("child stat written");
    let own_stat = std::fs::read_to_string("/proc/self/stat").unwrap();
    let ids = |stat: &str| -> (u32, u32, u32) {
        let close = stat.rfind(')').unwrap();
        let mut f = stat[close + 1..].split_whitespace();
        let _state = f.next().unwrap();
        let ppid: u32 = f.next().unwrap().parse().unwrap();
        let pgrp: u32 = f.next().unwrap().parse().unwrap();
        let sid: u32 = f.next().unwrap().parse().unwrap();
        (ppid, pgrp, sid)
    };
    let (child_ppid, child_pgrp, child_sid) = ids(&child_stat);
    let (_, own_pgrp, own_sid) = ids(&own_stat);

    assert_ne!(
        child_ppid,
        std::process::id(),
        "reparented so it cannot become our zombie"
    );
    assert_ne!(child_pgrp, own_pgrp, "must have its own process group");
    assert_ne!(child_sid, own_sid, "must have its own session");

    let fds = std::fs::read_to_string(&fds_path).unwrap();
    let lines: Vec<&str> = fds.lines().collect();
    assert_eq!(lines, ["/dev/null", "/dev/null", "/dev/null"]);
}

#[test]
fn proc_stat_parses_comm_with_spaces_and_parentheses() {
    let plain = "56142 (cat) R 1 1 1 0 1 0 0 0 0 0 0 0 0 0 20 0 1 0 416350 18210816 1940";
    assert_eq!(
        app_panel_rescue::parse_proc_stat(plain),
        Some(('R', 416350))
    );

    let tricky =
        "1234 (my (weird) app) name) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 987654 20";
    assert_eq!(
        app_panel_rescue::parse_proc_stat(tricky),
        Some(('S', 987654))
    );

    let zombie = "99 (dead) Z 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 555 20";
    assert_eq!(app_panel_rescue::parse_proc_stat(zombie), Some(('Z', 555)));

    assert_eq!(app_panel_rescue::parse_proc_stat(""), None);
    assert_eq!(
        app_panel_rescue::parse_proc_stat("123 no parens R 1 2 3"),
        None
    );
    assert_eq!(
        app_panel_rescue::parse_proc_stat("123 (short) R 1 2 3"),
        None
    );
    assert_eq!(
        app_panel_rescue::parse_proc_stat(
            "123 (bad) R 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 nope 20"
        ),
        None
    );
}

#[test]
fn proc_stat_alive_handles_pid_reuse_and_zombies() {
    assert!(app_panel_rescue::proc_stat_is_alive(
        Some(('S', 416350)),
        416350
    ));
    assert!(app_panel_rescue::proc_stat_is_alive(
        Some(('R', 416350)),
        416350
    ));
    assert!(!app_panel_rescue::proc_stat_is_alive(
        Some(('S', 999999)),
        416350
    ));
    assert!(!app_panel_rescue::proc_stat_is_alive(
        Some(('Z', 416350)),
        416350
    ));
    assert!(!app_panel_rescue::proc_stat_is_alive(
        Some(('X', 416350)),
        416350
    ));
    assert!(!app_panel_rescue::proc_stat_is_alive(Some(('S', 0)), 0));
    assert!(!app_panel_rescue::proc_stat_is_alive(None, 416350));
}

#[test]
fn x11_window_matching_checks_pid_and_recorded_class() {
    let mut record = RescueWindow {
        hwnd: 0x0120_0007,
        pid: 99,
        class: "app.example".to_owned(),
        x: 10,
        y: 20,
        width: 800,
        height: 600,
        backdrop: None,
        hidden: true,
    };
    assert!(app_panel_rescue::matches_x11_window(
        &record,
        99,
        "app.example"
    ));
    assert!(!app_panel_rescue::matches_x11_window(
        &record,
        100,
        "app.example"
    ));
    assert!(!app_panel_rescue::matches_x11_window(
        &record,
        99,
        "other.example"
    ));
    assert!(!app_panel_rescue::matches_x11_window(&record, 99, ""));

    // When no class was recorded, matching pid is enough.
    record.class.clear();
    assert!(app_panel_rescue::matches_x11_window(
        &record, 99, "anything"
    ));
    assert!(app_panel_rescue::matches_x11_window(&record, 99, ""));
    assert!(!app_panel_rescue::matches_x11_window(
        &record, 100, "anything"
    ));

    // Unknown recorded pid never matches.
    record.pid = 0;
    assert!(!app_panel_rescue::matches_x11_window(&record, 0, ""));
}

#[test]
fn linux_process_start_time_and_pid_reuse() {
    let own = std::process::id();
    let started = app_panel_rescue::own_start_time();
    assert!(started > 0);
    assert!(app_panel_rescue::process_alive(own, started));
    assert!(!app_panel_rescue::process_alive(own, started + 1));
    assert!(!app_panel_rescue::process_alive(0, started));

    // Wrong start time for a live pid returns at once instead of blocking.
    let t0 = Instant::now();
    app_panel_rescue::wait_for_process_started(own, Some(started + 1));
    assert!(t0.elapsed() < Duration::from_secs(1));

    // Waiting for a short-lived child returns promptly after it exits.
    let mut child = Command::new("/bin/sh")
        .args(["-c", "sleep 0.05"])
        .spawn()
        .unwrap();
    let child_pid = child.id();
    let child_started = app_panel_rescue::process_started(child_pid);
    let t1 = Instant::now();
    app_panel_rescue::wait_for_process_started(child_pid, child_started);
    let _ = child.wait();
    assert!(t1.elapsed() < Duration::from_secs(3));
}

#[test]
fn linux_rescue_orphans_keeps_live_and_clears_reused_or_dead() {
    let dir = tempfile::tempdir().unwrap();
    let mut live_child = Command::new("/bin/sh")
        .args(["-c", "sleep 30"])
        .spawn()
        .unwrap();
    let mut reused_child = Command::new("/bin/sh")
        .args(["-c", "sleep 30"])
        .spawn()
        .unwrap();

    let live_pid = live_child.id();
    let live_started = app_panel_rescue::process_started(live_pid).unwrap();
    let reused_pid = reused_child.id();
    let reused_started = app_panel_rescue::process_started(reused_pid).unwrap();
    let dead_pid = 4_000_000u32;

    let live_path = dir
        .path()
        .join(app_panel_rescue::rescue_file_name(live_pid));
    let reused_path = dir
        .path()
        .join(app_panel_rescue::rescue_file_name(reused_pid));
    let dead_path = dir
        .path()
        .join(app_panel_rescue::rescue_file_name(dead_pid));

    let empty = |owner_pid, owner_started| RescueFile {
        owner_pid,
        owner_started,
        windows: Vec::new(),
    };
    app_panel_rescue::write_atomic(&live_path, &empty(live_pid, live_started)).unwrap();
    app_panel_rescue::write_atomic(&reused_path, &empty(reused_pid, reused_started + 1)).unwrap();
    app_panel_rescue::write_atomic(&dead_path, &empty(dead_pid, 12345)).unwrap();

    app_panel_rescue::rescue_orphans(dir.path());

    let _ = live_child.kill();
    let _ = live_child.wait();
    let _ = reused_child.kill();
    let _ = reused_child.wait();

    assert!(live_path.exists(), "live owner's file must stay");
    assert!(
        !reused_path.exists(),
        "reused pid's stale file must be rescued"
    );
    assert!(!dead_path.exists(), "dead owner's file must be rescued");
}
