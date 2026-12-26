use super::*;
use crate::app_panel_rescue::{self, RescueWindow, X11RescueState};
use std::process::Command;

#[test]
fn old_rescue_file_without_x11_field_loads_cleanly() {
    let old_json = r#"{"owner_pid":42,"owner_started":1234,"windows":[{"hwnd":4660,"pid":99,"class":"Chrome_WidgetWin_1","x":10,"y":20,"width":800,"height":600,"backdrop":2,"hidden":true}]}"#;
    let parsed: RescueFile = serde_json::from_str(old_json).unwrap();
    assert_eq!(parsed.owner_pid, 42);
    assert_eq!(parsed.owner_started, 1234);
    assert_eq!(parsed.windows.len(), 1);
    assert_eq!(parsed.windows[0].x11, None);
    assert_eq!(parsed.windows[0].hwnd, 0x1234);
    assert_eq!(parsed.windows[0].backdrop, Some(2));
}

#[test]
fn windows_style_record_serializes_byte_identically_without_x11() {
    let expected = r#"{"owner_pid":42,"owner_started":1234,"windows":[{"hwnd":4660,"pid":99,"class":"Chrome_WidgetWin_1","x":10,"y":20,"width":800,"height":600,"backdrop":2,"hidden":true}]}"#;
    let file = RescueFile {
        owner_pid: 42,
        owner_started: 1234,
        windows: vec![RescueWindow {
            hwnd: 0x1234,
            pid: 99,
            class: "Chrome_WidgetWin_1".to_owned(),
            x: 10,
            y: 20,
            width: 800,
            height: 600,
            backdrop: Some(2),
            hidden: true,
            x11: None,
        }],
    };
    let encoded = serde_json::to_string(&file).unwrap();
    assert_eq!(encoded, expected, "Windows format must stay byte-identical");
}

#[test]
fn x11_rescue_state_round_trips_and_skips_absent_motif_hints() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(app_panel_rescue::rescue_file_name(77));
    let with_hints = RescueFile {
        owner_pid: 77,
        owner_started: 5555,
        windows: vec![
            RescueWindow {
                hwnd: 0x0240_0001,
                pid: 88,
                class: "app.example".to_owned(),
                x: 100,
                y: 200,
                width: 640,
                height: 480,
                backdrop: None,
                hidden: false,
                x11: Some(X11RescueState {
                    margins: [0, 30, 0, 0],
                    maximized: true,
                    fullscreen: false,
                    bare: true,
                    motif_hints: Some(vec![2, 0, 1, 0, 0]),
                }),
            },
            RescueWindow {
                hwnd: 0x0240_0002,
                pid: 89,
                class: "csd.example".to_owned(),
                x: 10,
                y: 20,
                width: 400,
                height: 300,
                backdrop: None,
                hidden: true,
                x11: Some(X11RescueState {
                    margins: [-10, -10, -10, -10],
                    maximized: false,
                    fullscreen: true,
                    bare: false,
                    motif_hints: None,
                }),
            },
        ],
    };
    app_panel_rescue::write_atomic(&path, &with_hints).unwrap();
    assert_eq!(app_panel_rescue::read_file(&path), Some(with_hints));
    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(raw.contains(r#""motif_hints":[2,0,1,0,0]"#));
    assert_eq!(
        raw.matches("motif_hints").count(),
        1,
        "absent motif_hints must be skipped"
    );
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
        x11: None,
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
