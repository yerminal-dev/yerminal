//! Real X11 rescue tests against an isolated X server (Xvfb/Xephyr):
//! `Xvfb :97 -screen 0 1280x800x24 -noreset &` then
//! `YERMINAL_TEST_DISPLAY=:97 cargo test x11_server_rescue -- --ignored --test-threads=1`.
use super::super::rescue::Rescue;
use super::x11::X11Host;
use super::x11_server_desktop::*;
use super::*;
use crate::app_panel_rescue::{self, RescueWindow};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use x11rb::connection::Connection;
use x11rb::protocol::shape::SK;
use x11rb::protocol::xproto::{
    AtomEnum, ClientMessageEvent, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, Window,
    WindowClass,
};
use x11rb::wrapper::ConnectionExt as _;

fn motif_hints(d: &Desktop, window: Window) -> Option<Vec<u32>> {
    let name = atom(&d.conn, "_MOTIF_WM_HINTS");
    let reply = d
        .conn
        .get_property(false, window, name, AtomEnum::ANY, 0, 16)
        .unwrap()
        .reply()
        .unwrap();
    reply.value32().map(Iterator::collect)
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_crashed_x11_session_window_is_rescued_and_mismatches_are_skipped() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let saved = d.info(d.app).frame;
    let whole = d.shape(d.app, SK::BOUNDING);
    let csd_hints = motif_hints(&d, d.app);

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
    assert!(!record.x11.as_ref().expect("x11 rescue state").bare);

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

    // Matching record rescues the window without adding WM decorations to a CSD window.
    assert_eq!(watchdog.rescue(&record), Ok(true));
    d.until("rescued", || {
        let w = d.info(d.app);
        !w.minimized && w.visible && w.frame == saved
    });
    assert_eq!(d.shape(d.app, SK::BOUNDING), whole);
    assert_eq!(d.shape(d.app, SK::INPUT), whole);
    assert_eq!(
        motif_hints(&d, d.app),
        csd_hints,
        "CSD window must not gain WM decorations"
    );

    // An old-format record (no x11 field, no recorded class) still rescues when pid matches.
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
        x11: None,
    };
    assert_eq!(watchdog.rescue(&no_class), Ok(true));
    d.until("other rescued", || d.info(d.other).frame == other_saved);

    // A destroyed window is skipped cleanly without error.
    d.conn.destroy_window(d.other).unwrap().check().unwrap();
    assert_eq!(watchdog.rescue(&no_class), Ok(false));
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_rescued_x11_window_restores_decorations_and_maximized_state() {
    let d = Desktop::start();
    let app = d.app as WindowId;

    // 1. Maximized window: hosting unmaximizes it; crash rescue restores maximized state.
    let sides = ["HORZ", "VERT"].map(|s| atom(&d.conn, &format!("_NET_WM_STATE_MAXIMIZED_{s}")));
    let state_atom = atom(&d.conn, "_NET_WM_STATE");
    let event = ClientMessageEvent::new(32, d.app, state_atom, [1, sides[0], sides[1], 2, 0]);
    let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
    d.conn.send_event(false, d.root, mask, event).unwrap();
    d.conn.flush().unwrap();
    d.until("maximized", || d.info(d.app).maximized);

    let dir = tempfile::tempdir().unwrap();
    let mut session = Session::new(
        d.host.clone(),
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session.rescue = Rescue::with_spawner(|_| true);
    session.remember_rescue_dir(dir.path().to_path_buf());
    let session = Arc::new(session);
    session.lock_panel().following = true;

    let dock = rect(400, 60, 420, 480);
    let request = OpenRequest {
        id: "app",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session
        .open_with(request, view(dock, 1.0), no_hooks(), |_| Ok(app))
        .unwrap();
    d.until("unmaximized on dock", || !d.info(d.app).maximized);

    let path = dir
        .path()
        .join(app_panel_rescue::rescue_file_name(std::process::id()));
    let file = app_panel_rescue::read_file(&path).expect("rescue file written");
    let record = &file.windows[0];
    assert!(record.x11.as_ref().expect("x11 state").maximized);

    let watchdog = X11Host::on(&display());
    assert_eq!(watchdog.rescue(record), Ok(true));
    d.until("maximized restored", || d.info(d.app).maximized);

    // 2. WM-decorated window whose title bar was removed: crash rescue restores _MOTIF_WM_HINTS.
    let frame_win = d.conn.generate_id().unwrap();
    d.conn
        .create_window(
            x11rb::COPY_DEPTH_FROM_PARENT,
            frame_win,
            d.root,
            30,
            40,
            200,
            180,
            0,
            WindowClass::INPUT_OUTPUT,
            x11rb::COPY_FROM_PARENT,
            &CreateWindowAux::new(),
        )
        .unwrap();
    d.conn.map_window(frame_win).unwrap();
    d.conn.reparent_window(d.other, frame_win, 0, 30).unwrap();
    let extents = atom(&d.conn, "_NET_FRAME_EXTENTS");
    d.conn
        .change_property32(
            PropMode::REPLACE,
            d.other,
            extents,
            AtomEnum::CARDINAL,
            &[0, 0, 30, 0],
        )
        .unwrap();
    let hints_atom = atom(&d.conn, "_MOTIF_WM_HINTS");
    d.conn.delete_property(d.other, hints_atom).unwrap();
    d.conn.sync().unwrap();

    let other = d.other as WindowId;
    let saved = d.host.attach(other, d.main as WindowId).unwrap();
    // Clip cuts away the 30 px WM title bar so X11Host switches decorations off (`bare = true`).
    let placement = Placement::At {
        window: rect(450, 50, 420, 530),
        clip: rect(0, 30, 420, 500),
    };
    d.host.place(other, &placement).unwrap();
    assert_eq!(motif_hints(&d, d.other), Some(vec![2, 0, 0, 0, 0]));
    let x11_state = d.host.rescue_state(other).expect("attached x11 state");
    assert!(x11_state.bare);
    assert_eq!(x11_state.margins, [0, 30, 0, 0]);
    assert_eq!(x11_state.motif_hints, None);

    let decorated_record = RescueWindow {
        hwnd: other,
        pid: std::process::id(),
        class: "other.example".to_owned(),
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
        backdrop: None,
        hidden: false,
        x11: Some(x11_state),
    };
    assert_eq!(watchdog.rescue(&decorated_record), Ok(true));
    assert_eq!(
        motif_hints(&d, d.other),
        Some(vec![2, 0, 1, 0, 0]),
        "decorations must be switched back on after crash rescue"
    );
    let _ = d.conn.destroy_window(frame_win);
}
