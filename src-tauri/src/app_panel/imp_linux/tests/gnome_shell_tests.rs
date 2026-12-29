//! yerminal's extension in a real GNOME Shell without a screen, which the test starts and stops
//! itself: `cargo test gnome_shell -- --ignored`. It needs `gnome-shell` and `dbus-daemon`.
use super::gnome_shell_desktop::*;
use super::*;
use crate::app_panel::imp_linux::gnome::{extension_version, GnomeHost, Presence};
use gtk::prelude::*;
use std::process::Command;
use std::sync::mpsc::{channel, Receiver};

const TEST: &str =
    "app_panel::imp_linux::tests::gnome_shell_tests::windows_are_hosted_in_gnome_shell";

/// The same program plays every part: only a file called yerminal is served.
#[test]
#[ignore = "starts a GNOME Shell of its own"]
fn windows_are_hosted_in_gnome_shell() {
    match std::env::var(ROLE).as_deref() {
        Err(_) => {
            let desktop = GnomeDesktop::start();
            desktop.play_yerminal(TEST, "yerminal");
        }
        Ok(title @ ("site" | "stubborn")) => show_window(title),
        Ok("stranger") => stranger(),
        Ok("killed") => killed(),
        Ok(_) => yerminal(),
    }
}

/// Runs until it is killed or the window is closed.
pub fn show_window(title: &str) {
    gtk::glib::set_prgname(Some(title));
    gtk::init().unwrap();
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title(title);
    window.set_default_size(500, 400);
    if title == "site" {
        let bar = gtk::HeaderBar::new();
        bar.set_title(Some(title));
        bar.set_show_close_button(true);
        window.set_titlebar(Some(&bar));
        let page = gtk::DrawingArea::new();
        page.connect_draw(|_, painter| {
            painter.set_source_rgb(1.0, 0.0, 0.0);
            painter.paint().unwrap();
            gtk::glib::Propagation::Proceed
        });
        window.add(&page);
    } else {
        window.set_decorated(false);
        window.set_default_size(900, 600);
    }
    if title == "stubborn" {
        // More than it is asked to be.
        window.set_size_request(700, 640);
    }
    window.connect_destroy(|_| gtk::main_quit());
    window.show_all();
    gtk::main();
}

/// A program that is not called yerminal sees the version and nothing else.
fn stranger() {
    let host = GnomeHost::new();
    assert_eq!(extension_version(), Some(2));
    for refused in [host.list().map(|_| ()), host.active().map(|_| ())] {
        assert!(
            matches!(&refused, Err(HostError::Failed(why)) if why.contains("only yerminal")),
            "{refused:?}"
        );
    }
}

/// Another yerminal, which takes the site and is killed while it has it.
pub fn killed() {
    std::thread::spawn(|| show_window("second"));
    let host = GnomeHost::new();
    let (site, main) = (by_title(&host, "site"), by_title(&host, "second"));
    host.attach(site, main).unwrap();
    host.place(site, &PLACED).unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

pub const WINDOW: PhysicalRect = PhysicalRect {
    x: 400,
    y: 50,
    width: 450,
    height: 500,
};
const CLIP: PhysicalRect = PhysicalRect {
    x: 0,
    y: 47,
    width: 450,
    height: 453,
};
pub const PLACED: Placement = Placement::At {
    window: WINDOW,
    clip: CLIP,
};

pub fn by_title(host: &GnomeHost, title: &str) -> WindowId {
    until(title, || {
        let windows = host.list().ok()?;
        let found = windows.iter().find(|w| w.title == title && w.visible)?;
        Some(found.id)
    })
}

pub fn replay_here(test: &str, role: &str, name: Option<&str>) -> Process {
    let own = std::env::current_exe().unwrap();
    let program = match name {
        Some(name) => {
            let program = own.with_file_name(name);
            std::fs::copy(&own, &program).unwrap();
            program
        }
        None => own,
    };
    Process(replay(Command::new(program), test, role))
}

pub struct Scene {
    pub host: GnomeHost,
    pub inside: Inside,
    pub site: WindowId,
    pub main: WindowId,
}

impl Scene {
    pub fn info(&self, window: WindowId) -> WindowInfo {
        let list = self.host.list().unwrap();
        list.into_iter().find(|w| w.id == window).unwrap()
    }

    /// On the main window, wherever that is, and cut.
    pub fn hosted(&self) -> bool {
        let (site, main) = (self.inside.look(self.site), self.inside.look(self.main));
        let (left, top) = site.margin;
        let clip = (left, top + CLIP.y, CLIP.width, CLIP.height);
        site.frame == (main.frame.0 + 400, main.frame.1 + 50, 450, 500)
            && site.clip == Some((clip.0.into(), clip.1.into(), clip.2.into(), clip.3.into()))
            && site.opacity == 254
            && !site.minimized
    }

    pub fn wait_hosted(&self, when: &str) {
        until(when, || self.hosted().then_some(()));
    }

    pub fn wait_back(&self, before: &Look, when: &str) {
        until(when, || {
            (self.inside.look(self.site) == *before).then_some(())
        });
    }
}

pub fn wait_event(events: &Receiver<HostEvent>, wanted: HostEvent) {
    until(&format!("{wanted:?}"), || {
        events.try_iter().any(|e| e == wanted).then_some(())
    });
}

fn yerminal() {
    let inside = Inside::new();
    let presence = Presence::new(extension_version);
    until("the extension", || presence.ready().then_some(()));
    let mut stranger = replay_here(TEST, "stranger", Some("stranger"));
    assert!(stranger.0.wait().unwrap().success());

    let _site = replay_here(TEST, "site", Some("site"));
    let host = GnomeHost::new();
    let site = by_title(&host, "site");
    std::thread::spawn(|| show_window("main"));
    let main = by_title(&host, "main");
    let s = Scene {
        host,
        inside,
        site,
        main,
    };
    let (events, received) = channel();
    s.host.subscribe(events).unwrap();
    // It is resized once more after it was shown.
    std::thread::sleep(Duration::from_millis(500));
    let before = s.inside.look(site);
    assert_eq!((before.clip, before.opacity), (None, 255));
    assert_eq!(s.info(main).pid, std::process::id());
    assert_eq!(s.info(site).class, "site");

    // Only its own main window will do, and only what was attached can be changed.
    assert!(matches!(
        s.host.attach(main, site),
        Err(HostError::Failed(_))
    ));
    assert!(matches!(
        s.host.place(site, &PLACED),
        Err(HostError::Failed(_))
    ));
    assert_eq!(s.host.visible(12345, false), Err(HostError::Gone));

    let saved = s.host.attach(site, main).unwrap();
    assert_eq!((saved.x, saved.y, saved.width, saved.height), before.frame);
    assert_eq!(s.host.place(site, &PLACED).unwrap(), WINDOW);
    s.wait_hosted("placed");
    s.inside.on(main, "w.move_frame(true, 40, 60); 0");
    s.wait_hosted("moved with the main window");
    assert_eq!(s.inside.look(main).frame.0, 40);
    assert_eq!(s.inside.stack(), ["main", "site"]);

    hide_and_show(&s);

    // The whole window, not only what shows of it.
    let shot = s.host.capture(site).unwrap();
    assert_eq!((shot.width, shot.height), (450, 500));
    let middle = (250 * 450 + 225) * 4;
    assert_eq!(shot.pixels[middle..middle + 4], [0, 0, 255, 255]);
    assert!(s.hosted());

    // Full screen: reported, and left alone meanwhile.
    received.try_iter().for_each(drop);
    s.inside.on(site, "w.make_fullscreen(); 0");
    wait_event(&received, HostEvent::Changed(site));
    assert!(s.info(site).fullscreen);
    s.host.place(site, &Placement::Unbound).unwrap();
    let full = s.inside.look(site);
    assert_eq!((full.clip, full.opacity), (None, 255));
    s.inside.on(site, "w.unmake_fullscreen(); 0");
    until("no full screen", || {
        (!s.info(site).fullscreen).then_some(())
    });
    s.host.place(site, &PLACED).unwrap();
    s.wait_hosted("placed again");

    s.host.release(site, saved).unwrap();
    s.wait_back(&before, "released");
    s.host.release(site, saved).unwrap();

    let killed = replay_here(TEST, "killed", None);
    until("taken by the other one", || {
        s.inside.look(site).clip.map(|_| ())
    });
    let taken = s.host.attach(site, main);
    assert!(matches!(taken, Err(HostError::Failed(_))));
    assert!(s.host.capture(site).is_err());
    // SIGKILL
    drop(killed);
    s.wait_back(&before, "given back after a kill");

    s.host.attach(site, main).unwrap();
    s.host.place(site, &PLACED).unwrap();
    s.wait_hosted("hosted before the extension goes");
    s.inside.extension(false);
    wait_event(&received, HostEvent::Lost);
    s.wait_back(&before, "given back by the extension");
    assert!(matches!(s.host.list(), Err(HostError::Unavailable(_))));
    s.host.release(site, saved).unwrap();
    until("not ready", || (!presence.ready()).then_some(()));

    // It comes back while yerminal runs.
    s.inside.extension(true);
    until("ready again", || presence.ready().then_some(()));
    let (events, received) = channel();
    s.host.subscribe(events).unwrap();
    s.host.attach(site, main).unwrap();
    s.host.place(site, &PLACED).unwrap();
    s.wait_hosted("hosted again");
    s.host.close(site).unwrap();
    wait_event(&received, HostEvent::Gone(site));
    assert_eq!(s.host.visible(site, true), Err(HostError::Gone));
    a_window_that_keeps_its_size_stays_on_the_main_window(&s);
}

/// It never takes the size it is asked for, and goes where the main window goes all the same.
fn a_window_that_keeps_its_size_stays_on_the_main_window(s: &Scene) {
    let _program = replay_here(TEST, "stubborn", Some("stubborn"));
    let stubborn = by_title(&s.host, "stubborn");
    std::thread::sleep(Duration::from_millis(500));
    s.host.attach(stubborn, s.main).unwrap();
    s.host.place(stubborn, &PLACED).unwrap();
    let offset = || {
        let (own, main) = (s.inside.look(stubborn).frame, s.inside.look(s.main).frame);
        (own.0 - main.0, own.1 - main.1)
    };
    until("placed", || {
        (offset() == (WINDOW.x, WINDOW.y)).then_some(())
    });
    let size = s.inside.look(stubborn).frame;
    assert!(size.2 >= 700 && size.3 >= 640, "{size:?}");
    for step in 1..=20 {
        let (x, y) = (40 + step * 10, 60 + step * 5);
        s.inside
            .on(s.main, &format!("w.move_frame(true, {x}, {y}); 0"));
        assert_eq!(offset(), (WINDOW.x, WINDOW.y), "step {step}");
    }
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(offset(), (WINDOW.x, WINDOW.y), "at rest");
}

fn hide_and_show(s: &Scene) {
    let activate = "w.activate(global.get_current_time()); 0";
    s.inside.on(s.site, activate);
    until("the site is active", || {
        (s.host.active().unwrap() == Some(s.site)).then_some(())
    });
    s.host.visible(s.site, false).unwrap();
    until("the main window is active", || {
        (s.host.active().unwrap() == Some(s.main)).then_some(())
    });
    assert!(s.info(s.site).minimized);
    s.host.visible(s.site, true).unwrap();
    s.wait_hosted("shown");
    assert_eq!(s.host.active().unwrap(), Some(s.main));

    // It goes to the dock and comes back with the main window.
    s.inside.on(s.main, "w.minimize(); 0");
    until("minimized", || {
        s.inside.look(s.site).minimized.then_some(())
    });
    assert!(!s.info(s.site).minimized);
    s.inside.on(s.main, activate);
    s.wait_hosted("back");
    assert_eq!(s.inside.stack(), ["main", "site"]);
}
