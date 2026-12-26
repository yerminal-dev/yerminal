//! The desktop the X server tests run on.
use super::x11::X11Host;
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use x11rb::connection::Connection;
use x11rb::protocol::shape::{ConnectionExt as _, SK};
use x11rb::protocol::xproto::*;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

const ROOT_EVENTS: EventMask = EventMask::SUBSTRUCTURE_REDIRECT;

pub fn display() -> String {
    let name = std::env::var("YERMINAL_TEST_DISPLAY").expect("YERMINAL_TEST_DISPLAY");
    let own = std::env::var("DISPLAY").unwrap_or_default();
    assert_ne!(name, own, "never on the display somebody works on");
    name
}

pub fn atom(conn: &RustConnection, name: &str) -> Atom {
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

/// Opens a window without decorations. `class`: both parts, each with its closing zero.
pub fn open_window(
    conn: &RustConnection,
    root: Window,
    name: &str,
    class: &str,
    at: PhysicalRect,
    color: u32,
) -> Window {
    let id = conn.generate_id().unwrap();
    let look = CreateWindowAux::new()
        .background_pixel(color)
        .event_mask(EventMask::STRUCTURE_NOTIFY);
    conn.create_window(
        x11rb::COPY_DEPTH_FROM_PARENT,
        id,
        root,
        at.x as i16,
        at.y as i16,
        at.width as u16,
        at.height as u16,
        0,
        WindowClass::INPUT_OUTPUT,
        x11rb::COPY_FROM_PARENT,
        &look,
    )
    .unwrap();
    for (property, text) in [(AtomEnum::WM_NAME, name), (AtomEnum::WM_CLASS, class)] {
        let text = text.as_bytes();
        conn.change_property8(PropMode::REPLACE, id, property, AtomEnum::STRING, text)
            .unwrap();
    }
    let hints = atom(conn, "_MOTIF_WM_HINTS");
    let pid = atom(conn, "_NET_WM_PID");
    let protocols = atom(conn, "WM_PROTOCOLS");
    let delete = atom(conn, "WM_DELETE_WINDOW");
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
        conn.change_property32(PropMode::REPLACE, id, name, kind, values)
            .unwrap();
    }
    conn.map_window(id).unwrap().check().unwrap();
    id
}

/// A server with yerminal's window and two programs' windows on it.
pub struct Desktop {
    pub conn: RustConnection,
    pub root: Window,
    pub main: Window,
    pub app: Window,
    pub other: Window,
    pub host: Arc<X11Host>,
    stop: Arc<AtomicBool>,
    manager: Option<std::thread::JoinHandle<()>>,
}

pub const RED: u32 = 0x00C8_1428;

impl Desktop {
    pub fn start() -> Desktop {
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

    fn open(&self, name: &str, at: PhysicalRect, color: u32) -> Window {
        let class = format!("{name}.example\0Browser\0");
        let id = open_window(&self.conn, self.root, name, &class, at, color);
        self.until("managed", || self.find(id).is_some_and(|w| w.visible));
        id
    }

    pub fn find(&self, id: Window) -> Option<WindowInfo> {
        let windows = self.host.list().unwrap();
        windows.into_iter().find(|w| w.id == id as WindowId)
    }

    pub fn info(&self, id: Window) -> WindowInfo {
        self.find(id).expect("listed")
    }

    pub fn until(&self, what: &str, mut done: impl FnMut() -> bool) {
        let end = Instant::now() + Duration::from_secs(4);
        while !done() {
            assert!(Instant::now() < end, "never {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    pub fn shape(&self, id: Window, kind: SK) -> Vec<PhysicalRect> {
        let reply = self.conn.shape_get_rectangles(id, kind).unwrap().reply();
        let all = reply.unwrap().rectangles.into_iter();
        all.map(|r| rect(r.x.into(), r.y.into(), r.width.into(), r.height.into()))
            .collect()
    }

    pub fn order(&self) -> Vec<WindowId> {
        let ours = [self.main, self.app, self.other].map(|w| w as WindowId);
        let windows = self.host.list().unwrap();
        let ids = windows.iter().map(|w| w.id);
        ids.filter(|id| ours.contains(id)).collect()
    }

    /// The request to put `window` below `sibling`.
    pub fn behind(&self, window: Window, sibling: Window) -> ConfigureRequestEvent {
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

    pub fn attach(&self) -> PhysicalRect {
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
