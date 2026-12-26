//! Real X11 rescue test against an isolated X server (Xvfb/Xephyr):
//! `Xvfb :97 -screen 0 1280x800x24 -noreset &` then
//! `YERMINAL_TEST_DISPLAY=:97 cargo test x11_server_rescue -- --ignored --test-threads=1`.
use super::super::rescue::Rescue;
use super::x11::X11Host;
use super::x11_server_desktop::*;
use super::*;
use crate::app_panel_rescue::{self, RescueWindow};
use std::sync::atomic::{AtomicUsize, Ordering};
use x11rb::protocol::shape::SK;
use x11rb::protocol::xproto::ConnectionExt;

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_crashed_x11_session_window_is_rescued_and_mismatches_are_skipped() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let saved = d.info(d.app).frame;
    let whole = d.shape(d.app, SK::BOUNDING);

    let dir = tempfile::tempdir().unwrap();
    let spawned = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&spawned);
    let mut session = Session::new(
        d.host.clone(),
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session.rescue = Rescue::with_spawner(move |_| {
        count.fetch_add(1, Ordering::SeqCst);
        true
    });
    session.remember_rescue_dir(dir.path().to_path_buf());
    let session = Arc::new(session);

    // Host the window, clip it and hide it, then drop without release_all (simulating a crash).
    let dock = rect(480, 80, 400, 500);
    let clip = rect(0, 20, 380, 460);
    let request = OpenRequest {
        id: "app",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session.lock_panel().following = true;
    session
        .open_with(request, view(dock, 1.0), no_hooks(), |_| Ok(app))
        .unwrap();
    let main = d.info(d.main).frame;
    d.until("placed on dock", || {
        d.info(d.app).frame == to_screen(dock, (main.x, main.y))
    });
    d.host.place(app, &Placement::Clip(clip)).unwrap();
    assert_eq!(d.shape(d.app, SK::BOUNDING), [clip]);
    session.set_visible(false, 1);
    d.until("minimized", || d.info(d.app).minimized);

    let path = dir
        .path()
        .join(app_panel_rescue::rescue_file_name(std::process::id()));
    let file = app_panel_rescue::read_file(&path).expect("rescue file written");
    assert_eq!(spawned.load(Ordering::SeqCst), 1);
    assert_eq!(file.windows.len(), 1);
    let record = file.windows[0].clone();
    assert_eq!(record.hwnd, app);
    assert_eq!(record.pid, std::process::id());
    assert_eq!(record.class, "app.example");
    assert_eq!(rect(record.x, record.y, record.width, record.height), saved);

    // A brand-new X11Host (like the watchdog process) has no in-memory attached state.
    let watchdog = X11Host::on(&display());

    // Wrong pid or wrong class must skip the window without touching it.
    let mut wrong_pid = record.clone();
    wrong_pid.pid += 1;
    assert_eq!(watchdog.rescue(&wrong_pid), Ok(false));
    assert!(d.info(d.app).minimized);
    assert_eq!(d.shape(d.app, SK::BOUNDING), [clip]);

    let mut wrong_class = record.clone();
    wrong_class.class = "other.example".to_owned();
    assert_eq!(watchdog.rescue(&wrong_class), Ok(false));
    assert!(d.info(d.app).minimized);
    assert_eq!(d.shape(d.app, SK::BOUNDING), [clip]);

    // Matching record rescues the window: unclipped, visible, at its saved frame.
    assert_eq!(watchdog.rescue(&record), Ok(true));
    d.until("rescued", || {
        let w = d.info(d.app);
        !w.minimized && w.visible && w.frame == saved
    });
    assert_eq!(d.shape(d.app, SK::BOUNDING), whole);
    assert_eq!(d.shape(d.app, SK::INPUT), whole);

    // A record with no recorded class still rescues when pid matches.
    let other_saved = d.info(d.other).frame;
    d.host
        .attach(d.other as WindowId, d.main as WindowId)
        .unwrap();
    d.host
        .place(
            d.other as WindowId,
            &Placement::At {
                window: rect(200, 120, 260, 180),
                clip: rect(0, 0, 200, 140),
            },
        )
        .unwrap();
    let no_class = RescueWindow {
        hwnd: d.other as WindowId,
        pid: std::process::id(),
        class: String::new(),
        x: other_saved.x,
        y: other_saved.y,
        width: other_saved.width,
        height: other_saved.height,
        backdrop: None,
        hidden: false,
    };
    assert_eq!(watchdog.rescue(&no_class), Ok(true));
    d.until("other rescued", || d.info(d.other).frame == other_saved);

    // A destroyed window is skipped cleanly without error.
    d.conn.destroy_window(d.other).unwrap().check().unwrap();
    assert_eq!(watchdog.rescue(&no_class), Ok(false));
}
