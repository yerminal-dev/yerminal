use super::super::giveback::MAX_TRIES;
use super::super::rescue::{spawn_detached, Rescue};
use super::*;
use crate::app_panel_rescue::{self, RescueWindow, X11RescueState};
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
            on_change: None,
            rescue_states: std::collections::HashMap::new(),
            strip_decorations: Vec::new(),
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
            x11: None,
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
fn x11_rescue_file_and_watchdog_exist_before_first_window_change() {
    let dir = tempfile::tempdir().unwrap();
    let (host, session, spawned) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    let seen = Arc::new(AtomicUsize::new(0));
    let check_path = path.clone();
    let check_spawned = Arc::clone(&spawned);
    let check_seen = Arc::clone(&seen);
    host.desk().on_change = Some(Box::new(move |call| {
        let file = app_panel_rescue::read_file(&check_path)
            .expect("rescue file must already be written before touching the window");
        assert_eq!(file.windows.len(), 1);
        assert_eq!(file.windows[0].hwnd, APP);
        assert_eq!(file.windows[0].pid, 4242);
        assert_eq!(
            check_spawned.load(Ordering::SeqCst),
            1,
            "watchdog must already be started before {call:?}"
        );
        check_seen.fetch_add(1, Ordering::SeqCst);
    }));

    host_window(&session, "a", APP);
    assert!(
        seen.load(Ordering::SeqCst) >= 2,
        "observer must have checked both Visible and Place"
    );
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
fn x11_window_kept_in_rescue_file_after_max_tries_giveback_failure() {
    let dir = tempfile::tempdir().unwrap();
    let (host, session, _) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    let state = X11RescueState {
        margins: [0, 28, 0, 0],
        maximized: true,
        fullscreen: false,
        bare: true,
        motif_hints: Some(vec![2, 0, 1, 0, 0]),
    };
    host.desk().rescue_states.insert(APP, state.clone());

    let request = OpenRequest {
        id: "a",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session
        .open_with(request, view(DOCK, 1.0), no_hooks(), |_| Ok(APP))
        .unwrap();
    {
        let mut desk = host.desk();
        desk.vetoes_close = true;
        desk.release_fails = (u32::MAX, HostError::NotAnswering);
    }
    session.close_all();

    let deadline = Instant::now() + Duration::from_secs(5);
    while session.lock_panel().following && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        !session.lock_panel().following,
        "retries stop after MAX_TRIES"
    );
    let release_calls = host
        .desk()
        .calls
        .iter()
        .filter(|c| matches!(c, Call::Release(id, _) if *id == APP))
        .count();
    assert_eq!(release_calls, MAX_TRIES as usize);

    // Even after retries stop, the still-alive unreleased window must stay in the rescue file.
    let kept = app_panel_rescue::read_file(&path)
        .expect("rescue file must stay when give-back exhausted MAX_TRIES");
    assert_eq!(kept.windows.len(), 1);
    assert_eq!(kept.windows[0].hwnd, APP);
    assert_eq!(kept.windows[0].pid, 4242);
    assert_eq!(kept.windows[0].class, "app.example");
    assert_eq!(kept.windows[0].x11, Some(state));

    // Hosting and cleanly closing another window must not drop APP from the rescue file.
    {
        let mut desk = host.desk();
        desk.vetoes_close = false;
        desk.release_fails.0 = 0;
    }
    host_window(&session, "b", OTHER);
    session.close("b", view(DOCK, 1.0));
    let still_kept = app_panel_rescue::read_file(&path).expect("unreleased APP still kept");
    assert_eq!(still_kept.windows.len(), 1);
    assert_eq!(still_kept.windows[0].hwnd, APP);

    // On clean exit once release succeeds again, APP is released and the file is deleted.
    session.release_all(false);
    assert!(
        !path.exists(),
        "file deleted once exit releases APP cleanly"
    );
}

#[test]
fn x11_giveback_stores_unreleased_before_removing_from_leaving() {
    let dir = tempfile::tempdir().unwrap();
    let (host, session, _) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    host_window(&session, "a", APP);
    {
        let mut desk = host.desk();
        desk.vetoes_close = true;
        desk.release_fails = (u32::MAX, HostError::NotAnswering);
    }
    // Try 1 happens in `close`, then MAX_TRIES - 2 more retries bring `tries` to MAX_TRIES - 1.
    session.close("a", view(DOCK, 1.0));
    for _ in 0..(MAX_TRIES - 2) {
        session.give_back(APP);
    }
    assert_eq!(session.lock_leaving().len(), 1);
    host.calls();

    // Hold `unreleased` so the MAX_TRIES-th give_back blocks right before inserting into it.
    let hold_unreleased = session.rescue.unreleased.lock().unwrap();
    let worker_session = Arc::clone(&session);
    let worker = std::thread::spawn(move || worker_session.give_back(APP));

    let deadline = Instant::now() + Duration::from_secs(3);
    while !host
        .desk()
        .calls
        .iter()
        .any(|c| matches!(c, Call::Release(id, _) if *id == APP))
    {
        assert!(Instant::now() < deadline, "never attempted final release");
        std::thread::sleep(Duration::from_millis(5));
    }
    // Give the worker a moment to reach `remember_unreleased` and block on `unreleased`.
    std::thread::sleep(Duration::from_millis(30));
    assert!(
        session.lock_leaving().iter().any(|l| l.window == APP),
        "leaving must still hold APP until it has been stored in unreleased"
    );

    drop(hold_unreleased);
    worker.join().unwrap();

    assert!(session.lock_leaving().is_empty());
    assert!(session
        .rescue
        .unreleased
        .lock()
        .unwrap()
        .iter()
        .any(|(id, _)| *id == APP));
    session.apply_now();
    let kept = app_panel_rescue::read_file(&path).expect("APP still in rescue file");
    assert_eq!(kept.windows.len(), 1);
    assert_eq!(kept.windows[0].hwnd, APP);
}

#[test]
fn x11_rescue_file_records_bare_before_stripping_and_not_for_csd() {
    let dir = tempfile::tempdir().unwrap();
    let (host, session, _) = start_with_rescue(POLL, dir.path());
    let path = rescue_file_path(dir.path());
    let wm_state = X11RescueState {
        margins: [0, 30, 0, 0],
        maximized: false,
        fullscreen: false,
        bare: false,
        motif_hints: None,
    };
    let csd_state = X11RescueState {
        margins: [0, 0, 0, 0],
        maximized: false,
        fullscreen: false,
        bare: false,
        motif_hints: Some(vec![2, 0, 0, 0, 0]),
    };
    {
        let mut desk = host.desk();
        desk.rescue_states.insert(APP, wm_state);
        desk.rescue_states.insert(OTHER, csd_state);
        desk.strip_decorations.push(APP);
        desk.place_fails = true;
    }

    let saw_app_place = Arc::new(AtomicUsize::new(0));
    let saw_csd_place = Arc::new(AtomicUsize::new(0));
    let check_path = path.clone();
    let app_hits = Arc::clone(&saw_app_place);
    let csd_hits = Arc::clone(&saw_csd_place);
    host.desk().on_change = Some(Box::new(move |call| match *call {
        Call::Place(APP, Placement::At { .. }) => {
            let file = app_panel_rescue::read_file(&check_path).expect("rescue file on disk");
            let rec = file.windows.iter().find(|w| w.hwnd == APP).unwrap();
            assert!(
                rec.x11.as_ref().expect("x11 state").bare,
                "intent bare=true must be written before place strips the title bar"
            );
            app_hits.fetch_add(1, Ordering::SeqCst);
        }
        Call::Place(OTHER, Placement::At { .. }) => {
            let file = app_panel_rescue::read_file(&check_path).expect("rescue file on disk");
            let rec = file.windows.iter().find(|w| w.hwnd == OTHER).unwrap();
            assert!(
                !rec.x11.as_ref().expect("x11 state").bare,
                "CSD window must stay bare=false"
            );
            csd_hits.fetch_add(1, Ordering::SeqCst);
        }
        _ => {}
    }));

    // When place fails before stripping, the post-pass sync reverts bare back to false.
    host_window(&session, "a", APP);
    assert_eq!(saw_app_place.load(Ordering::SeqCst), 1);
    let after_fail = app_panel_rescue::read_file(&path).unwrap();
    assert!(!after_fail.windows[0].x11.as_ref().unwrap().bare);

    // CSD window never sets bare=true before or after placement.
    host.desk().place_fails = false;
    host_window(&session, "b", OTHER);
    assert_eq!(saw_csd_place.load(Ordering::SeqCst), 1);
    let after_csd = app_panel_rescue::read_file(&path).unwrap();
    let other_rec = after_csd.windows.iter().find(|w| w.hwnd == OTHER).unwrap();
    assert!(!other_rec.x11.as_ref().unwrap().bare);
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
