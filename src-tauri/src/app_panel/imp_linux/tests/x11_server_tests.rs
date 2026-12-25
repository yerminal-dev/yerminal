//! The X11 backend against a real server. Start one that nobody uses and name it:
//! `Xvfb :97 -screen 0 1280x800x24 &` then
//! `YERMINAL_TEST_DISPLAY=:97 cargo test x11_server -- --ignored --test-threads=1`.
//! With a window manager on it (an EWMH one) that one is tested, otherwise a small one in here
//! plays its part: no frames and no title bars, minimized windows are unmapped.
use super::x11::X11Host;
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use x11rb::connection::Connection;
use x11rb::protocol::shape::{ConnectionExt as _, SK, SO};
use x11rb::protocol::xproto::*;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

const ROOT_EVENTS: EventMask = EventMask::SUBSTRUCTURE_REDIRECT;

fn display() -> String {
    let name = std::env::var("YERMINAL_TEST_DISPLAY").expect("YERMINAL_TEST_DISPLAY");
    let own = std::env::var("DISPLAY").unwrap_or_default();
    assert_ne!(name, own, "never on the display somebody works on");
    name
}

fn atom(conn: &RustConnection, name: &str) -> Atom {
    let cookie = conn.intern_atom(false, name.as_bytes()).unwrap();
    cookie.reply().unwrap().atom
}

/// The part of a window manager the backend talks to.
struct Manager {
    conn: RustConnection,
    root: Window,
    /// Bottom first.
    stack: Vec<Window>,
    states: Vec<(Window, Atom)>,
}

impl Manager {
    /// None: the display has a window manager already.
    fn start(display: &str, stop: Arc<AtomicBool>) -> Option<std::thread::JoinHandle<()>> {
        let (conn, screen) = RustConnection::connect(Some(display)).unwrap();
        let root = conn.setup().roots[screen].root;
        let events = ChangeWindowAttributesAux::new()
            .event_mask(ROOT_EVENTS | EventMask::SUBSTRUCTURE_NOTIFY);
        let taken = conn.change_window_attributes(root, &events).unwrap();
        taken.check().ok()?;
        let mut wm = Manager {
            conn,
            root,
            stack: Vec::new(),
            states: Vec::new(),
        };
        let supported: Vec<Atom> = [
            "_NET_WM_STATE_HIDDEN",
            "_NET_MOVERESIZE_WINDOW",
            "_NET_CLOSE_WINDOW",
        ]
        .map(|name| atom(&wm.conn, name))
        .into();
        wm.set(root, "_NET_SUPPORTED", AtomEnum::ATOM, &supported);
        wm.publish();
        Some(std::thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                while let Some(event) = wm.conn.poll_for_event().unwrap() {
                    wm.handle(&event);
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }))
    }

    fn set(&self, window: Window, name: &str, kind: AtomEnum, values: &[u32]) {
        let name = atom(&self.conn, name);
        let _ = self
            .conn
            .change_property32(PropMode::REPLACE, window, name, kind, values);
        self.conn.flush().unwrap();
    }

    fn publish(&self) {
        let list = "_NET_CLIENT_LIST_STACKING";
        self.set(self.root, list, AtomEnum::WINDOW, &self.stack);
    }

    fn focus(&self, window: Window) {
        self.set(self.root, "_NET_ACTIVE_WINDOW", AtomEnum::WINDOW, &[window]);
    }

    fn state(&mut self, window: Window, name: &str, on: bool) {
        let state = atom(&self.conn, name);
        self.states.retain(|s| *s != (window, state));
        if on {
            self.states.push((window, state));
        }
        let own = self.states.iter().filter(|s| s.0 == window);
        let own: Vec<Atom> = own.map(|s| s.1).collect();
        self.set(window, "_NET_WM_STATE", AtomEnum::ATOM, &own);
    }

    /// Like Mutter: a window that is on that side already stays where it is.
    fn restack(&mut self, window: Window, sibling: Window, above: bool) {
        let place = |id| self.stack.iter().position(|w| *w == id).unwrap();
        if (place(window) > place(sibling)) == above {
            return;
        }
        self.stack.retain(|w| *w != window);
        let at = self.stack.iter().position(|w| *w == sibling).unwrap();
        self.stack.insert(at + usize::from(above), window);
        let mode = if above {
            StackMode::ABOVE
        } else {
            StackMode::BELOW
        };
        let to = ConfigureWindowAux::new().sibling(sibling).stack_mode(mode);
        self.conn.configure_window(window, &to).unwrap();
        self.publish();
    }

    fn handle(&mut self, event: &Event) {
        match event {
            Event::MapRequest(e) => {
                self.conn.map_window(e.window).unwrap();
                self.state(e.window, "_NET_WM_STATE_HIDDEN", false);
                if !self.stack.contains(&e.window) {
                    self.stack.push(e.window);
                    self.focus(e.window);
                }
                self.publish();
            }
            Event::DestroyNotify(e) => {
                self.stack.retain(|w| *w != e.window);
                self.publish();
            }
            Event::ConfigureRequest(e) if e.sibling != x11rb::NONE => {
                self.restack(e.window, e.sibling, e.stack_mode == StackMode::ABOVE);
            }
            Event::ConfigureRequest(e) => {
                let to = ConfigureWindowAux::from_configure_request(e);
                self.conn.configure_window(e.window, &to).unwrap();
            }
            Event::ClientMessage(e) => self.message(e.window, e.type_, e.data.as_data32()),
            _ => {}
        }
        self.conn.flush().unwrap();
    }

    fn message(&mut self, window: Window, kind: Atom, data: [u32; 5]) {
        let is = |name| kind == atom(&self.conn, name);
        if is("_NET_MOVERESIZE_WINDOW") {
            let to = ConfigureWindowAux::new()
                .x(data[1] as i32)
                .y(data[2] as i32)
                .width(data[3])
                .height(data[4]);
            self.conn.configure_window(window, &to).unwrap();
        } else if is("WM_CHANGE_STATE") {
            self.conn.unmap_window(window).unwrap();
            self.state(window, "_NET_WM_STATE_HIDDEN", true);
            self.focus(x11rb::NONE);
        } else if is("_NET_ACTIVE_WINDOW") {
            self.focus(window);
        } else if is("_NET_CLOSE_WINDOW") {
            let protocols = atom(&self.conn, "WM_PROTOCOLS");
            let data = [atom(&self.conn, "WM_DELETE_WINDOW"), 0, 0, 0, 0];
            let event = ClientMessageEvent::new(32, window, protocols, data);
            let sent = self
                .conn
                .send_event(false, window, EventMask::NO_EVENT, event);
            sent.unwrap();
        } else if is("_NET_WM_STATE") {
            for name in [
                "_NET_WM_STATE_MAXIMIZED_HORZ",
                "_NET_WM_STATE_MAXIMIZED_VERT",
                "_NET_WM_STATE_FULLSCREEN",
            ] {
                if data[1..3].contains(&atom(&self.conn, name)) {
                    self.state(window, name, data[0] == 1);
                }
            }
        }
    }
}

/// A server with yerminal's window and two programs' windows on it.
struct Desktop {
    conn: RustConnection,
    root: Window,
    main: Window,
    app: Window,
    other: Window,
    host: Arc<X11Host>,
    stop: Arc<AtomicBool>,
    manager: Option<std::thread::JoinHandle<()>>,
}

const RED: u32 = 0x00C8_1428;

impl Desktop {
    fn start() -> Desktop {
        let name = display();
        let stop = Arc::new(AtomicBool::new(false));
        let manager = Manager::start(&name, Arc::clone(&stop));
        let (conn, screen) = RustConnection::connect(Some(&name)).unwrap();
        let mut desktop = Desktop {
            root: conn.setup().roots[screen].root,
            conn,
            main: 0,
            app: 0,
            other: 0,
            host: Arc::new(X11Host::on(&name)),
            stop,
            manager,
        };
        desktop.other = desktop.open("other", rect(30, 40, 200, 150), 0x0000_FF00);
        desktop.main = desktop.open("yerminal", rect(100, 100, 900, 600), 0x0000_00FF);
        desktop.app = desktop.open("app", rect(300, 200, 400, 300), RED);
        desktop
    }

    /// Opens a window without decorations, and waits until it is managed.
    fn open(&self, name: &str, at: PhysicalRect, color: u32) -> Window {
        let id = self.conn.generate_id().unwrap();
        let look = CreateWindowAux::new()
            .background_pixel(color)
            .event_mask(EventMask::STRUCTURE_NOTIFY);
        let (width, height) = (at.width as u16, at.height as u16);
        self.conn
            .create_window(
                x11rb::COPY_DEPTH_FROM_PARENT,
                id,
                self.root,
                at.x as i16,
                at.y as i16,
                width,
                height,
                0,
                WindowClass::INPUT_OUTPUT,
                x11rb::COPY_FROM_PARENT,
                &look,
            )
            .unwrap();
        let class = format!("{name}.example\0Browser\0");
        for (property, text) in [
            (AtomEnum::WM_NAME, name),
            (AtomEnum::WM_CLASS, class.as_str()),
        ] {
            self.conn
                .change_property8(
                    PropMode::REPLACE,
                    id,
                    property,
                    AtomEnum::STRING,
                    text.as_bytes(),
                )
                .unwrap();
        }
        let hints = atom(&self.conn, "_MOTIF_WM_HINTS");
        let pid = atom(&self.conn, "_NET_WM_PID");
        let protocols = atom(&self.conn, "WM_PROTOCOLS");
        let delete = atom(&self.conn, "WM_DELETE_WINDOW");
        // WM_NORMAL_HINTS: the position was chosen by the program (USPosition | PPosition).
        let mut size = [0u32; 18];
        size[0] = 1 | 4;
        for (name, kind, values) in [
            (hints, hints, &[2, 0, 0, 0, 0][..]),
            (pid, AtomEnum::CARDINAL.into(), &[std::process::id()]),
            (protocols, AtomEnum::ATOM.into(), &[delete]),
            (
                AtomEnum::WM_NORMAL_HINTS.into(),
                AtomEnum::WM_SIZE_HINTS.into(),
                &size,
            ),
        ] {
            self.conn
                .change_property32(PropMode::REPLACE, id, name, kind, values)
                .unwrap();
        }
        self.conn.map_window(id).unwrap().check().unwrap();
        self.until("managed", || self.find(id).is_some_and(|w| w.visible));
        id
    }

    fn find(&self, id: Window) -> Option<WindowInfo> {
        let windows = self.host.list().unwrap();
        windows.into_iter().find(|w| w.id == id as WindowId)
    }

    fn info(&self, id: Window) -> WindowInfo {
        self.find(id).expect("listed")
    }

    fn until(&self, what: &str, mut done: impl FnMut() -> bool) {
        let end = Instant::now() + Duration::from_secs(4);
        while !done() {
            assert!(Instant::now() < end, "never {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn shape(&self, id: Window, kind: SK) -> Vec<PhysicalRect> {
        let reply = self.conn.shape_get_rectangles(id, kind).unwrap().reply();
        let all = reply.unwrap().rectangles.into_iter();
        all.map(|r| rect(r.x.into(), r.y.into(), r.width.into(), r.height.into()))
            .collect()
    }

    fn order(&self) -> Vec<WindowId> {
        let ours = [self.main, self.app, self.other].map(|w| w as WindowId);
        let windows = self.host.list().unwrap();
        let ids = windows.iter().map(|w| w.id);
        ids.filter(|id| ours.contains(id)).collect()
    }

    /// The request to put `window` below `sibling`.
    fn behind(&self, window: Window, sibling: Window) -> ConfigureRequestEvent {
        ConfigureRequestEvent {
            response_type: CONFIGURE_REQUEST_EVENT,
            stack_mode: StackMode::BELOW,
            sequence: 0,
            parent: self.root,
            window,
            sibling,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            border_width: 0,
            value_mask: ConfigWindow::SIBLING | ConfigWindow::STACK_MODE,
        }
    }

    fn attach(&self) -> PhysicalRect {
        self.host
            .attach(self.app as WindowId, self.main as WindowId)
            .unwrap()
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        for window in [self.app, self.other, self.main] {
            let _ = self.conn.destroy_window(window);
        }
        let _ = self.conn.sync();
        self.stop.store(true, Ordering::SeqCst);
        if let Some(manager) = self.manager.take() {
            let _ = manager.join();
        }
    }
}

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

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_server_that_does_not_answer_is_given_up_in_time() {
    let d = Desktop::start();
    let saved = d.attach();
    d.conn.grab_server().unwrap().check().unwrap();
    // Xwayland lets everybody else go on, so nothing can be shown there.
    let (sender, answered) = std::sync::mpsc::channel();
    let name = display();
    std::thread::spawn(move || sender.send(RustConnection::connect(Some(&name)).is_ok()));
    if answered.recv_timeout(Duration::from_millis(300)) == Ok(true) {
        eprintln!("skipped: this server does not honor a grab");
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
    let mut session = Session::new(
        d.host.clone(),
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session.close_wait = Duration::from_millis(60);
    let session = Arc::new(session);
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
