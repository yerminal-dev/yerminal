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

    // 2. WM-decorated window: Session writes bare=true BEFORE place strips _MOTIF_WM_HINTS,
    // so crashing between place and the second sync still restores the title bar.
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

    // Wrapper that snapshots the rescue file right before `place` strips decorations, then lets
    // `X11Host::place` strip `_MOTIF_WM_HINTS` on the real X server.
    struct PrePlaceProbe {
        inner: Arc<X11Host>,
        rescue_path: PathBuf,
        pre_place_record: Mutex<Option<RescueWindow>>,
    }
    impl LinuxHost for PrePlaceProbe {
        fn profile(&self) -> HostProfile {
            self.inner.profile()
        }
        fn list(&self) -> Result<Vec<WindowInfo>, HostError> {
            self.inner.list()
        }
        fn attach(&self, w: WindowId, m: WindowId) -> Result<PhysicalRect, HostError> {
            self.inner.attach(w, m)
        }
        fn place(&self, w: WindowId, p: &Placement) -> Result<PhysicalRect, HostError> {
            if let Some(file) = app_panel_rescue::read_file(&self.rescue_path) {
                if let Some(rec) = file.windows.into_iter().find(|r| r.hwnd == w) {
                    *self.pre_place_record.lock().unwrap() = Some(rec);
                }
            }
            self.inner.place(w, p)
        }
        fn visible(&self, w: WindowId, v: bool) -> Result<(), HostError> {
            self.inner.visible(w, v)
        }
        fn capture(&self, w: WindowId) -> Result<Frame, HostError> {
            self.inner.capture(w)
        }
        fn close(&self, w: WindowId) -> Result<(), HostError> {
            self.inner.close(w)
        }
        fn release(&self, w: WindowId, s: PhysicalRect) -> Result<(), HostError> {
            self.inner.release(w, s)
        }
        fn active(&self) -> Result<Option<WindowId>, HostError> {
            self.inner.active()
        }
        fn rescue_state(&self, w: WindowId) -> Option<crate::app_panel_rescue::X11RescueState> {
            self.inner.rescue_state(w)
        }
        fn will_strip_decorations(&self, w: WindowId, p: &Placement) -> bool {
            self.inner.will_strip_decorations(w, p)
        }
    }

    let other = d.other as WindowId;
    let dir2 = tempfile::tempdir().unwrap();
    let path2 = dir2
        .path()
        .join(app_panel_rescue::rescue_file_name(std::process::id()));
    let probe = Arc::new(PrePlaceProbe {
        inner: d.host.clone(),
        rescue_path: path2,
        pre_place_record: Mutex::new(None),
    });
    let mut session2 = Session::new(
        probe.clone(),
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session2.rescue = Rescue::with_spawner(|_| true);
    session2.remember_rescue_dir(dir2.path().to_path_buf());
    let session2 = Arc::new(session2);
    session2.lock_panel().following = true;

    let other_req = OpenRequest {
        id: "other",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session2
        .open_with(
            other_req,
            view(rect(450, 80, 420, 500), 1.0),
            no_hooks(),
            |_| Ok(other),
        )
        .unwrap();

    // Real X11Host stripped decorations, AND the rescue file written BEFORE place already had bare=true.
    assert_eq!(motif_hints(&d, d.other), Some(vec![2, 0, 0, 0, 0]));
    let pre_place = probe
        .pre_place_record
        .lock()
        .unwrap()
        .clone()
        .expect("rescue record written before place");
    let pre_x11 = pre_place.x11.as_ref().expect("x11 rescue state");
    assert!(pre_x11.bare, "bare=true must be recorded before stripping");
    assert_eq!(pre_x11.margins, [0, 30, 0, 0]);
    assert_eq!(pre_x11.motif_hints, None);

    // Rescuing from that pre-second-write record restores the title bar on Xvfb.
    assert_eq!(watchdog.rescue(&pre_place), Ok(true));
    assert_eq!(
        motif_hints(&d, d.other),
        Some(vec![2, 0, 1, 0, 0]),
        "decorations must be switched back on after crash between place and second sync"
    );
    let _ = d.conn.destroy_window(frame_win);
}
