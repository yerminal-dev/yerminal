//! The X11 backend against a real server. Start one that nobody uses and name it:
//! `Xvfb :97 -screen 0 1280x800x24 -noreset &` then
//! `YERMINAL_TEST_DISPLAY=:97 cargo test x11_server -- --ignored --test-threads=1`.
//! With a window manager on it (an EWMH one) that one is tested, otherwise a small one in here
//! plays its part: no frames and no title bars, minimized windows are unmapped.
use super::x11_server_desktop::*;
use super::*;
use x11rb::connection::Connection;
use x11rb::protocol::shape::{ConnectionExt as _, SK, SO};
use x11rb::protocol::xproto::*;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_window_is_hosted_and_given_back() {
    let d = Desktop::start();
    let (app, main) = (d.app as WindowId, d.main as WindowId);
    let before = d.info(d.app);
    assert_eq!(before.class, "app.example");
    assert_eq!(before.title, "app");
    assert_eq!(before.pid, std::process::id());
    assert!(before.normal && !before.minimized && !before.moving);
    // The server knows the process, whatever the program says about itself.
    let name = atom(&d.conn, "_NET_WM_PID");
    d.conn.delete_property(d.other, name).unwrap();
    let wrong = [1];
    d.conn
        .change_property32(PropMode::REPLACE, d.app, name, AtomEnum::CARDINAL, &wrong)
        .unwrap();
    d.conn.sync().unwrap();
    for id in [d.other, d.app] {
        assert_eq!(d.info(id).pid, std::process::id());
        assert_eq!(d.info(id).sandbox_id, None);
    }

    let saved = d.attach();
    assert_eq!(saved, before.frame);
    let whole = d.shape(d.app, SK::BOUNDING);
    let origin = d.info(d.main).frame;

    // Placed relative to the main window, larger than what shows of it.
    let window = rect(450, 60, 420, 500);
    let clip = rect(0, 20, 400, 450);
    let placement = Placement::At { window, clip };
    assert_eq!(d.host.place(app, &placement).unwrap(), window);
    let wanted = to_screen(window, (origin.x, origin.y));
    d.until("placed", || d.info(d.app).frame == wanted);
    for kind in [SK::BOUNDING, SK::INPUT] {
        assert_eq!(d.shape(d.app, kind), [clip]);
    }

    // A program that sets its own input shape again does not get out of the clip.
    let all = Rectangle {
        x: 0,
        y: 0,
        width: 420,
        height: 500,
    };
    d.conn
        .shape_rectangles(
            SO::SET,
            SK::INPUT,
            ClipOrdering::UNSORTED,
            d.app,
            0,
            0,
            &[all],
        )
        .unwrap()
        .check()
        .unwrap();
    d.until("clipped again", || {
        d.info(d.app);
        d.shape(d.app, SK::INPUT) == [clip]
    });

    let picture = d.host.capture(app).unwrap();
    assert_eq!((picture.width, picture.height), (420, 500));
    let middle = ((250 * 420 + 200) * 4) as usize;
    assert_eq!(picture.pixels[middle..middle + 3], [0x28, 0x14, 0xC8]);

    d.host
        .place(app, &Placement::Clip(rect(0, 0, 50, 60)))
        .unwrap();
    assert_eq!(d.shape(d.app, SK::BOUNDING), [rect(0, 0, 50, 60)]);
    d.host.place(app, &Placement::Unbound).unwrap();
    assert_eq!(d.shape(d.app, SK::BOUNDING), [rect(0, 0, 420, 500)]);

    d.host.place(app, &placement).unwrap();
    d.host.release(app, saved).unwrap();
    d.until("given back", || d.info(d.app).frame == saved);
    assert_eq!(d.shape(d.app, SK::BOUNDING), whole);
    assert_eq!(d.shape(d.app, SK::INPUT), whole);
    d.host.release(app, saved).unwrap();
    assert!(d.host.place(app, &placement).is_err());
    assert!(d.host.attach(app, main).is_ok());
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn hiding_minimizes_and_showing_leaves_the_focus() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let saved = d.attach();
    d.host.visible(app, false).unwrap();
    d.until("hidden", || d.info(d.app).minimized);
    d.until("without focus", || d.host.active().unwrap() != Some(app));
    let focused = d.host.active().unwrap();

    d.host.visible(app, true).unwrap();
    d.until("shown", || {
        let w = d.info(d.app);
        w.visible && !w.minimized
    });
    if focused.is_some() {
        d.until("focus back", || d.host.active().unwrap() == focused);
    } else {
        assert_ne!(d.host.active().unwrap(), Some(app));
    }

    d.host.visible(app, false).unwrap();
    d.until("hidden", || d.info(d.app).minimized);
    d.host.release(app, saved).unwrap();
    d.until("shown again", || !d.info(d.app).minimized);
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_maximized_window_is_placed_and_maximized_again() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let sides = ["HORZ", "VERT"].map(|s| atom(&d.conn, &format!("_NET_WM_STATE_MAXIMIZED_{s}")));
    let state = atom(&d.conn, "_NET_WM_STATE");
    let data = [1, sides[0], sides[1], 2, 0];
    let event = ClientMessageEvent::new(32, d.app, state, data);
    let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
    d.conn.send_event(false, d.root, mask, event).unwrap();
    d.conn.flush().unwrap();
    d.until("maximized", || d.info(d.app).maximized);

    let saved = d.attach();
    let origin = d.info(d.main).frame;
    let window = rect(400, 50, 400, 500);
    d.host.place(app, &at(window)).unwrap();
    d.until("placed", || {
        let w = d.info(d.app);
        !w.maximized && w.frame == to_screen(window, (origin.x, origin.y))
    });
    d.host.release(app, saved).unwrap();
    d.until("maximized again", || d.info(d.app).maximized);
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn windows_are_stacked_next_to_each_other() {
    let d = Desktop::start();
    let (app, main, other) = (d.app as WindowId, d.main as WindowId, d.other as WindowId);
    d.attach();
    d.until("in order", || d.order() == [other, main, app]);
    let below = ZAction::MainBelowApp;
    let above = ZAction::AppAboveMain { after: None };
    // The app window over the one that is at the bottom, then its main window behind it.
    d.host.restack(app, other, above).unwrap();
    d.until("app low", || d.order() == [other, app, main]);
    d.host.restack(app, main, below).unwrap();
    d.until("main below", || d.order() == [other, main, app]);
    d.host.restack(app, other, above).unwrap();
    d.until("app low", || d.order() == [other, app, main]);
    d.host.restack(app, main, above).unwrap();
    d.until("app above", || d.order() == [other, main, app]);
    // A click on the app window while a third one covers its main window.
    d.conn
        .send_event(
            false,
            d.root,
            EventMask::SUBSTRUCTURE_REDIRECT,
            d.behind(d.main, d.other),
        )
        .unwrap();
    d.conn.flush().unwrap();
    d.until("main covered", || d.order() == [main, other, app]);
    d.host.restack(app, main, below).unwrap();
    d.until("main follows", || d.order() == [other, main, app]);
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn closing_asks_and_a_dead_window_is_gone() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let saved = d.attach();
    d.host.close(app).unwrap();
    let delete = atom(&d.conn, "WM_DELETE_WINDOW");
    d.until("asked to close", || {
        std::iter::from_fn(|| d.conn.poll_for_event().unwrap()).any(|e| {
            matches!(e, Event::ClientMessage(m)
                if m.window == d.app && m.data.as_data32()[0] == delete)
        })
    });
    assert!(d.find(d.app).is_some(), "asking closes nothing by itself");

    // Gone between two calls: every call says so, giving it back is fine.
    d.conn.destroy_window(d.app).unwrap().check().unwrap();
    let whole = at(rect(0, 0, 50, 50));
    assert_eq!(d.host.place(app, &whole), Err(HostError::Gone));
    assert_eq!(d.host.visible(app, false), Err(HostError::Gone));
    assert_eq!(d.host.capture(app), Err(HostError::Gone));
    assert_eq!(d.host.close(app), Err(HostError::Gone));
    assert_eq!(d.host.attach(app, d.main as WindowId), Err(HostError::Gone));
    assert_eq!(d.host.release(app, saved), Ok(()));
    d.until("not listed", || d.find(d.app).is_none());
}

/// Keeps the server from answering anybody but the test. False: this one does not honor that.
fn grabbed(d: &Desktop) -> bool {
    d.conn.grab_server().unwrap().check().unwrap();
    // Xwayland lets everybody else go on, so nothing can be shown there.
    let (sender, answered) = std::sync::mpsc::channel();
    let name = display();
    std::thread::spawn(move || sender.send(RustConnection::connect(Some(&name)).is_ok()));
    let honored = answered.recv_timeout(Duration::from_millis(300)) != Ok(true);
    if !honored {
        eprintln!("skipped: this server does not honor a grab");
    }
    honored
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_window_whose_release_failed_is_not_cut_again() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let saved = d.attach();
    let window = rect(450, 60, 420, 500);
    let clip = rect(0, 20, 400, 450);
    d.host.place(app, &Placement::At { window, clip }).unwrap();
    assert_eq!(d.shape(d.app, SK::BOUNDING), [clip]);
    if !grabbed(&d) {
        return;
    }
    assert_eq!(d.host.release(app, saved), Err(HostError::NotAnswering));
    d.conn.ungrab_server().unwrap().check().unwrap();
    d.until("listed again", || d.host.list().is_ok());

    // As a try that got half way leaves it. `list` repairs a hosted window every 200 ms.
    let whole = rect(0, 0, 420, 500);
    let all = Rectangle {
        x: 0,
        y: 0,
        width: 420,
        height: 500,
    };
    for kind in [SK::BOUNDING, SK::INPUT] {
        d.conn
            .shape_rectangles(SO::SET, kind, ClipOrdering::UNSORTED, d.app, 0, 0, &[all])
            .unwrap()
            .check()
            .unwrap();
    }
    let end = Instant::now() + Duration::from_millis(700);
    while Instant::now() < end {
        d.host.list().unwrap();
        for kind in [SK::BOUNDING, SK::INPUT] {
            assert_eq!(d.shape(d.app, kind), [whole]);
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    // The next try still knows what to give back.
    d.host.release(app, saved).unwrap();
    d.until("given back", || d.info(d.app).frame == saved);
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_server_that_does_not_answer_is_given_up_in_time() {
    let d = Desktop::start();
    let saved = d.attach();
    if !grabbed(&d) {
        return;
    }
    let started = Instant::now();
    assert_eq!(d.host.list(), Err(HostError::NotAnswering));
    assert!(started.elapsed() < Duration::from_millis(1000));
    d.conn.ungrab_server().unwrap().check().unwrap();
    // The next call connects again and still knows the window.
    d.until("listed again", || d.host.list().is_ok());
    assert_eq!(d.attach(), saved);
    d.host
        .place(d.app as WindowId, &at(rect(10, 10, 200, 200)))
        .unwrap();
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn the_session_hosts_a_window_on_the_dock_box() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let session = session_on(d.host.clone());
    let saved = d.info(d.app).frame;
    let dock = rect(480, 80, 400, 500);
    let request = OpenRequest {
        id: "app",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    // With the follow thread, as in the app.
    session
        .open_with(request, view(dock, 1.0), no_hooks(), |_| Ok(app))
        .unwrap();
    let on_dock = || {
        let main = d.info(d.main).frame;
        d.info(d.app).frame == to_screen(dock, (main.x, main.y))
    };
    d.until("on the dock box", on_dock);

    // The main window moves, the hosted one follows.
    let to = ConfigureWindowAux::new().x(150).y(130);
    let start = d.info(d.main).frame;
    d.conn
        .configure_window(d.main, &to)
        .unwrap()
        .check()
        .unwrap();
    d.until("moved", || d.info(d.main).frame != start);
    d.until("following", on_dock);

    session.set_visible(false, 1);
    d.until("hidden", || d.info(d.app).minimized);
    session.set_visible(true, 2);
    d.until("back on the dock box", || {
        !d.info(d.app).minimized && on_dock()
    });

    session.release_all(false);
    d.until("given back", || d.info(d.app).frame == saved);
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_title_bar_is_switched_off_and_comes_back() {
    let d = Desktop::start();
    let app = d.app as WindowId;
    let hints = atom(&d.conn, "_MOTIF_WM_HINTS");
    let all = [2, 0, 1, 0, 0];
    d.conn
        .change_property32(PropMode::REPLACE, d.app, hints, hints, &all)
        .unwrap();
    d.conn.sync().unwrap();
    let end = Instant::now() + Duration::from_secs(2);
    while d.info(d.app).caption == 0 {
        if Instant::now() > end {
            eprintln!("skipped: this window manager draws no title bars");
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    // The frame settles after the title bar was added.
    std::thread::sleep(Duration::from_millis(300));
    // Most programs have no such hints.
    d.conn.delete_property(d.app, hints).unwrap();
    d.conn.sync().unwrap();
    let saved = d.attach();
    let caption = d.info(d.app).caption;
    let origin = d.info(d.main).frame;

    let window = rect(450, 60 - caption, 420, 500 + caption);
    let clip = rect(0, caption, 420, 500);
    d.host.place(app, &Placement::At { window, clip }).unwrap();
    let inside = to_screen(rect(450, 60, 420, 500), (origin.x, origin.y));
    d.until("content on the box", || d.info(d.app).frame == inside);
    assert_eq!(d.info(d.app).caption, 0);
    assert_eq!(d.shape(d.app, SK::BOUNDING), [rect(0, 0, 420, 500)]);

    d.host.release(app, saved).unwrap();
    d.until("given back with its title", || {
        let w = d.info(d.app);
        w.caption == caption && w.frame == saved
    });
}
