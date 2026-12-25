//! From the command that starts a program to its window in the panel. The program is this test
//! binary once more, under another name: `opens_a_window` is what it runs.
use super::super::browser::{self, recognise};
use super::super::launch::start;
use super::super::own_app;
use super::x11_server_desktop::*;
use super::*;
use crate::app_panel_apps::desktop::{DesktopEntry, XdgEnv};
use std::path::PathBuf;
use x11rb::connection::Connection;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;

/// `<instance>,<class>` of the window to open.
const WINDOW: &str = "YERMINAL_TEST_WINDOW";
const URL: &str = "https://music.example.org/";
const WAIT: Duration = Duration::from_secs(5);
/// A process id nobody has.
const NOBODY: u32 = 4_000_000;

#[test]
#[ignore = "the program the launch tests start"]
fn opens_a_window() {
    let Ok(names) = std::env::var(WINDOW) else {
        return;
    };
    let (conn, screen) = RustConnection::connect(Some(&display())).unwrap();
    let root = conn.setup().roots[screen].root;
    let class = format!("{}\0", names.replace(',', "\0"));
    open_window(&conn, root, &names, &class, rect(200, 150, 500, 400), RED);
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        // An error here means that the server went away.
        while let Some(event) = conn.poll_for_event().unwrap() {
            if matches!(event, Event::ClientMessage(_) | Event::DestroyNotify(_)) {
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The program under the file name `brave`, for as long as the test runs.
struct Program {
    dir: PathBuf,
}

impl Program {
    fn new(test: &str) -> Program {
        let own = std::env::current_exe().unwrap();
        let name = format!("launch-{test}-{}", std::process::id());
        let dir = own.with_file_name(name);
        std::fs::create_dir(&dir).unwrap();
        let program = Program { dir };
        std::fs::hard_link(own, program.file()).unwrap();
        program
    }

    fn file(&self) -> PathBuf {
        self.dir.join("brave")
    }

    /// Whatever is appended to it counts as one more test name that matches nothing.
    fn exec(&self, window: &str) -> String {
        let (_, tests) = module_path!().split_once("::").unwrap();
        format!(
            "env {WINDOW}={window} \"{}\" {tests}::opens_a_window --ignored --exact --",
            self.file().display()
        )
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn entry(exec: String, wm_class: &str) -> DesktopEntry {
    DesktopEntry {
        id: "org.example.Fake.desktop".to_owned(),
        exec,
        wm_class: wm_class.to_owned(),
        ..Default::default()
    }
}

/// Puts what `obtain` finds into the panel, checks it and closes it: the program ends.
fn host_and_close(
    d: &Desktop,
    title: &str,
    obtain: impl FnOnce(&dyn LinuxHost) -> Result<WindowId, String>,
) {
    let session = session_on(d.host.clone());
    let request = OpenRequest {
        id: "a",
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    let dock = rect(480, 80, 400, 500);
    session
        .open_with(request, view(dock, 1.0), no_hooks(), obtain)
        .unwrap();
    let found = || {
        d.host
            .list()
            .unwrap()
            .into_iter()
            .find(|w| w.title == title)
    };
    let window = found().expect("listed");
    assert!(![0, std::process::id()].contains(&window.pid));
    let main = d.info(d.main).frame;
    d.until("on the dock box", || {
        found().is_some_and(|w| w.frame == to_screen(dock, (main.x, main.y)))
    });
    assert!(session.close("a", view(dock, 1.0)).apps.is_empty());
    d.until("closed", || found().is_none());
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn a_site_is_opened_in_the_browser_and_hosted() {
    let d = Desktop::start();
    let program = Program::new("site");
    let window = "music.example.org,Brave-browser";
    let browser = recognise(&entry(program.exec(window), "")).unwrap();
    host_and_close(&d, window, |host| {
        browser::obtain_with(host, &browser, URL, WAIT, &|argv| {
            assert_eq!(argv.last(), Some(&format!("--app={URL}")));
            start(argv, None)
        })
    });
}

#[test]
#[ignore = "needs an X server of its own: set YERMINAL_TEST_DISPLAY"]
fn an_own_app_is_found_by_its_process_or_its_class() {
    let d = Desktop::start();
    let program = Program::new("app");
    let window = "main-window,Fake-Program";
    let started = entry(program.exec(window), "").argv(None).unwrap();
    // The entry runs something else, so its program file does not give the window away.
    let obtain = |host: &dyn LinuxHost, wm_class: &str, known: bool, wait| {
        let entry = entry("no-such-program".to_owned(), wm_class);
        let env = XdgEnv::default();
        own_app::obtain_with(host, &env, &entry, Vec::new(), wait, &|_| {
            let pid = start(&started, None)?;
            Ok(if known { pid } else { NOBODY })
        })
    };
    host_and_close(&d, window, |host| obtain(host, "", true, WAIT));
    host_and_close(&d, window, |host| obtain(host, "fake-program", false, WAIT));

    // The window of another program that opens at that moment stays alone.
    let wait = Duration::from_secs(2);
    let refused = obtain(&*d.host, "Other", false, wait);
    assert_eq!(refused, Err(NO_OWN_WINDOW_MESSAGE.to_owned()));
    let find = || {
        d.host
            .list()
            .unwrap()
            .into_iter()
            .find(|w| w.title == window)
    };
    let left = find().expect("it was there");
    d.host.attach(left.id, d.main as WindowId).unwrap();
    d.host.close(left.id).unwrap();
    d.until("closed", || find().is_none());
}
