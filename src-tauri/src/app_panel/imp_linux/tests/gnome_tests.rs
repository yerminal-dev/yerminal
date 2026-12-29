//! The client of the GNOME Shell extension against a service in memory.
use super::*;
use crate::app_panel::imp_linux::gnome::{events, picture, windows, *};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use zbus::blocking::{connection::Builder, Connection};
use zbus::DBusError;

#[derive(Debug, DBusError)]
#[zbus(prefix = "io.github.yerminal_dev.Host1.Error")]
enum Refusal {
    #[zbus(error)]
    ZBus(zbus::Error),
    Gone(String),
    Denied(String),
}

type Quad = (i32, i32, i32, i32);
type Heard = Arc<Mutex<Vec<String>>>;

/// Plays the extension: window 7 exists, others are gone.
struct Service {
    heard: Heard,
}

impl Service {
    fn hear(&self, id: u64, what: String) -> Result<(), Refusal> {
        self.heard.lock().unwrap().push(what);
        match id {
            7 => Ok(()),
            8 => Err(Refusal::Denied("the window is not attached".to_owned())),
            _ => Err(Refusal::Gone("no such window".to_owned())),
        }
    }
}

#[zbus::interface(name = "io.github.yerminal_dev.Host1")]
impl Service {
    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }
    fn list(&self) -> String {
        LIST.to_owned()
    }
    fn active(&self) -> u64 {
        0
    }
    fn attach(&self, window: u64, main: u64) -> Result<(Quad,), Refusal> {
        self.hear(window, format!("attach {window} {main}"))?;
        Ok(((1, 2, 3, 4),))
    }
    fn place(&self, window: u64, rect: Quad, clip: Quad) -> Result<(), Refusal> {
        self.hear(window, format!("place {rect:?} {clip:?}"))
    }
    fn clip(&self, window: u64, clip: Quad) -> Result<(Quad,), Refusal> {
        self.hear(window, format!("clip {clip:?}"))?;
        Ok(((5, 6, 7, 8),))
    }
    fn unbind(&self, window: u64) -> Result<(Quad,), Refusal> {
        self.hear(window, "unbind".to_owned())?;
        Ok(((9, 9, 9, 9),))
    }
    fn show(&self, window: u64, shown: bool) -> Result<(), Refusal> {
        self.hear(window, format!("show {shown}"))
    }
    fn release(&self, window: u64) -> Result<(), Refusal> {
        self.hear(window, "release".to_owned())
    }
    /// Never answers in time.
    fn close(&self, _window: u64) {
        std::thread::sleep(Duration::from_millis(400));
    }
}

const LIST: &str = r#"[
 {"id":7,"pid":42,"wayland":true,"instance":"","class":"brave-example.org__a-Default","title":"A",
  "sandbox":null,"frame":[10,20,300,400],"normal":true,"visible":true,"minimized":false,
  "maximized":false,"fullscreen":false,"moving":true},
 {"id":18446744073709551615,"pid":-1,"wayland":true,"instance":"","class":"","title":"",
  "sandbox":null,"frame":[0,0,1,1],"normal":true,"visible":true,"minimized":false,
  "maximized":false,"fullscreen":false,"moving":false},
 {"id":9,"pid":-1,"wayland":false,"instance":"code","class":"Code","title":"B",
  "sandbox":"com.example.Code","frame":[0,0,5,5],"normal":false,"visible":true,"minimized":true,
  "maximized":true,"fullscreen":false,"moving":false}]"#;

fn connect(timeout: Duration) -> (GnomeHost, Heard, Connection) {
    let (ours, theirs) = std::os::unix::net::UnixStream::pair().unwrap();
    let heard = Heard::default();
    let service = Service {
        heard: Arc::clone(&heard),
    };
    let server = std::thread::spawn(move || {
        Builder::async_io_unix_stream(theirs)
            .server(zbus::Guid::generate())
            .and_then(|b| b.p2p().serve_at(OBJECT_PATH, service)?.build())
            .unwrap()
    });
    let client = Builder::async_io_unix_stream(ours)
        .p2p()
        .method_timeout(timeout);
    let client = client.build().unwrap();
    (GnomeHost::over(client), heard, server.join().unwrap())
}

#[test]
fn calls_reach_the_extension() {
    let (host, heard, _server) = connect(Duration::from_secs(5));
    assert_eq!(host.version(), Ok(3));
    assert_eq!(host.attach(7, 1), Ok(rect(1, 2, 3, 4)));
    let (window, clip) = (rect(400, 50, 450, 500), rect(0, 22, 450, 478));
    let at = Placement::At { window, clip };
    assert_eq!(host.place(7, &at), Ok(window));
    assert_eq!(host.place(7, &Placement::Clip(clip)), Ok(rect(5, 6, 7, 8)));
    assert_eq!(host.place(7, &Placement::Unbound), Ok(rect(9, 9, 9, 9)));
    assert_eq!(host.visible(7, false), Ok(()));
    assert_eq!(host.release(7, rect(0, 0, 1, 1)), Ok(()));
    assert_eq!(host.active(), Ok(None));
    assert_eq!(
        *heard.lock().unwrap(),
        [
            "attach 7 1",
            "place (400, 50, 450, 500) (0, 22, 450, 478)",
            "clip (0, 22, 450, 478)",
            "unbind",
            "show false",
            "release"
        ]
    );
}

#[test]
fn refusals_keep_their_meaning() {
    let (host, _, _server) = connect(Duration::from_secs(5));
    assert_eq!(host.visible(5, true), Err(HostError::Gone));
    assert_eq!(host.visible(-5, true), Err(HostError::Gone));
    assert!(
        matches!(host.attach(8, 1), Err(HostError::Failed(why)) if why.contains("not attached"))
    );
    // A window that is gone needs no giving back.
    assert_eq!(host.release(5, rect(0, 0, 1, 1)), Ok(()));
}

#[test]
fn a_silent_shell_is_not_waited_for() {
    let (host, _, _server) = connect(Duration::from_millis(100));
    assert_eq!(host.close(7), Err(HostError::NotAnswering));
}

#[test]
fn a_closed_connection_means_the_backend_is_missing() {
    let (host, _, server) = connect(Duration::from_secs(5));
    server.close().unwrap();
    assert!(matches!(host.list(), Err(HostError::Unavailable(_))));
}

#[test]
fn windows_are_read_from_the_list() {
    let (host, _, _server) = connect(Duration::from_secs(5));
    let list = host.list().unwrap();
    // The id that does not fit is left out.
    assert_eq!(list.iter().map(|w| w.id).collect::<Vec<_>>(), [7, 9]);
    let app = &list[0];
    assert_eq!((app.pid, app.frame), (42, rect(10, 20, 300, 400)));
    assert_eq!(app.class, "brave-example.org__a-Default");
    assert_eq!(app.program_class, app.class);
    assert!(app.normal && app.visible && app.moving && !app.minimized);
    let other = &list[1];
    assert_eq!((other.pid, other.caption), (0, 0));
    assert_eq!((&*other.class, &*other.program_class), ("code", "Code"));
    assert_eq!(other.sandbox_id.as_deref(), Some("com.example.Code"));
    assert!(!other.normal && other.minimized && other.maximized);
    assert!(windows::parse("{}").is_err());
}

#[test]
fn only_a_browser_app_window_has_a_strip_to_cut() {
    let caption = |json: &str| windows::parse(json).unwrap()[0].caption;
    assert_eq!(caption(LIST), 22);
    // Its page fills the screen.
    let full = LIST.replacen(r#""fullscreen":false"#, r#""fullscreen":true"#, 1);
    assert_eq!(caption(&full), 0);
    let plain = LIST.replacen("brave-example.org__a-Default", "brave-browser", 1);
    assert_eq!(caption(&plain), 0);
}

fn png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(rgba).unwrap();
    writer.finish().unwrap();
    bytes
}

#[test]
fn a_picture_comes_in_the_pixels_of_the_main_window() {
    let two = png(2, 1, &[10, 20, 30, 255, 50, 60, 70, 255]);
    let frame = |size, scale, wayland| picture::frame(&(two.clone(), size, scale, wayland));
    let same = frame((2, 1), 1.0, true).unwrap();
    assert_eq!((same.width, same.height), (2, 1));
    assert_eq!(same.pixels, [30, 20, 10, 255, 70, 60, 50, 255]);
    // GTK draws at the next whole scale.
    let fine = frame((2, 1), 1.25, true).unwrap();
    assert_eq!((fine.width, fine.height), (4, 2));
    assert_eq!(fine.pixels.len(), 4 * 2 * 4);
    assert_eq!(fine.pixels[..4], [30, 20, 10, 255]);
    assert_eq!(fine.pixels[4 * 7..], [70, 60, 50, 255]);
    // Not under XWayland.
    assert_eq!(frame((2, 1), 1.25, false).unwrap(), same);
    let half = frame((1, 1), 1.0, true).unwrap();
    assert_eq!(half.pixels, [50, 40, 30, 255]);
}

#[test]
fn a_useless_picture_is_refused() {
    let good = png(1, 1, &[0, 0, 0, 255]);
    for size in [(0, 1), (1, -1), (i32::MAX, 1)] {
        assert!(picture::frame(&(good.clone(), size, 2.0, true)).is_err());
    }
    assert!(picture::frame(&(b"no png".to_vec(), (1, 1), 1.0, true)).is_err());
}

fn signal(sender: &str, interface: &str, member: &str) -> zbus::message::Builder<'static> {
    zbus::Message::signal(OBJECT_PATH, interface.to_owned(), member.to_owned())
        .and_then(|b| b.sender(sender.to_owned()))
        .unwrap()
}

#[test]
fn signals_become_events() {
    let of = |member| events::event(&signal(":1.5", INTERFACE, member).build(&7u64).unwrap());
    assert_eq!(of("Changed"), Some(HostEvent::Changed(7)));
    assert_eq!(of("Gone"), Some(HostEvent::Gone(7)));
    assert_eq!(of("Other"), None);

    let owner = |sender, name: &str, old: &str| {
        let body = (name, old, "");
        let built = signal(sender, "org.freedesktop.DBus", "NameOwnerChanged").build(&body);
        events::event(&built.unwrap())
    };
    let bus = "org.freedesktop.DBus";
    assert_eq!(owner(bus, BUS_NAME, ":1.5"), Some(HostEvent::Lost));
    assert_eq!(owner(bus, BUS_NAME, ""), None);
    assert_eq!(owner(bus, "org.example.Other", ":1.5"), None);
    // Only the bus itself can say so.
    assert_eq!(owner(":1.9", BUS_NAME, ":1.5"), None);
}

/// 0 stands for no answer.
fn presence(version: &Arc<AtomicU32>) -> (Presence, Arc<AtomicU32>) {
    let (version, asked) = (Arc::clone(version), Arc::new(AtomicU32::new(0)));
    let count = Arc::clone(&asked);
    let presence = Presence::new(move || {
        count.fetch_add(1, Ordering::SeqCst);
        Some(version.load(Ordering::SeqCst)).filter(|v| *v != 0)
    });
    (presence, asked)
}

#[test]
fn the_extension_is_noticed_when_it_comes_and_goes() {
    let version = Arc::new(AtomicU32::new(0));
    let (presence, asked) = presence(&version);
    let start = Instant::now();
    assert!(!presence.ready_at(start));
    version.store(1, Ordering::SeqCst);
    assert!(!presence.ready_at(start + Duration::from_millis(500)));
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert!(presence.ready_at(start + Duration::from_secs(1)));
    version.store(0, Ordering::SeqCst);
    assert!(!presence.ready_at(start + Duration::from_secs(2)));
}

#[test]
fn open_tabs_keep_their_backend() {
    let version = Arc::new(AtomicU32::new(0));
    let (presence, asked) = presence(&version);
    let (_host, session) = start(HostProfile {
        follow: Follow::Host,
        units: Units::Logical,
    });
    // Other desktops have nothing to wait for.
    assert!(usable(&session, None));
    assert!(!usable(&session, Some(&presence)));
    host_window(&session, "a", APP);
    asked.store(0, Ordering::SeqCst);
    assert!(usable(&session, Some(&presence)));
    assert_eq!(asked.load(Ordering::SeqCst), 0);
}
