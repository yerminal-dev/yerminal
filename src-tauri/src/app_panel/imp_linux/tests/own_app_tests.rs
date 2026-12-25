use super::super::launch::AMBIGUOUS_WINDOW_MESSAGE;
use super::super::own_app::obtain_with;
use super::*;
use crate::app_panel_apps::desktop::{DesktopEntry, XdgEnv};
use std::cell::RefCell;

const WAIT: Duration = Duration::from_millis(450);

fn app(exec: &str) -> DesktopEntry {
    DesktopEntry {
        id: "org.example.Editor.desktop".to_owned(),
        exec: exec.to_owned(),
        wm_class: "Editor".to_owned(),
        ..Default::default()
    }
}

fn new_window(id: WindowId, class: &str, pid: u32) -> WindowInfo {
    WindowInfo {
        class: class.to_owned(),
        pid,
        ..window(id, rect(0, 0, 400, 300))
    }
}

/// `launched` is the process id the start reports.
fn open(entry: &DesktopEntry, launched: u32, new: Vec<WindowInfo>) -> Result<WindowId, String> {
    let (host, _) = start(POLL);
    host.desk().windows.push(new_window(200, "Editor", 0));
    let env = XdgEnv::default();
    obtain_with(&*host, &env, entry, Vec::new(), WAIT, &|_| {
        host.desk().windows.extend(new.iter().cloned());
        Ok(launched)
    })
}

#[test]
fn a_new_window_is_told_by_its_class_or_app_id() {
    let app = app("editor %F");
    assert_eq!(
        open(&app, 4_000_000, vec![new_window(201, "editor", 0)]),
        Ok(201)
    );
    let by_id = vec![
        new_window(201, "org.example.Editor", 0),
        new_window(202, "chat", 0),
    ];
    assert_eq!(open(&app, 4_000_000, by_id), Ok(201));
}

#[test]
fn startup_wm_class_may_name_either_part_of_the_window_class() {
    let window = |program: &str| WindowInfo {
        program_class: program.to_owned(),
        ..new_window(201, "main-window", 0)
    };
    let app = app("editor");
    let none = Err(NO_OWN_WINDOW_MESSAGE.to_owned());
    assert_eq!(open(&app, 4_000_000, vec![window("editor")]), Ok(201));
    // Only StartupWMClass names a program, the desktop file name does not.
    for other in ["", "Chat", "org.example.Editor"] {
        assert_eq!(open(&app, 4_000_000, vec![window(other)]), none);
    }
    let unnamed = DesktopEntry {
        wm_class: String::new(),
        ..app
    };
    assert_eq!(open(&unnamed, 4_000_000, vec![window("")]), none);
}

#[test]
fn a_browser_added_as_an_app_does_not_take_a_site_window() {
    let browser = DesktopEntry {
        id: "brave-browser.desktop".to_owned(),
        exec: "brave-browser-stable %U".to_owned(),
        wm_class: "Brave-browser".to_owned(),
        ..Default::default()
    };
    let window = |instance: &str| WindowInfo {
        program_class: "Brave-browser".to_owned(),
        ..new_window(201, instance, 0)
    };
    let site = open(&browser, 4_000_000, vec![window("music.example.org")]);
    assert_eq!(site, Err(NO_OWN_WINDOW_MESSAGE.to_owned()));
    let own = open(&browser, 4_000_000, vec![window("brave-browser")]);
    assert_eq!(own, Ok(201));
}

#[test]
fn a_new_window_of_the_started_process_needs_no_class() {
    // A process that is really there and not yerminal itself: the parent of this test.
    let parent = std::os::unix::process::parent_id();
    let found = open(&app("editor"), parent, vec![new_window(201, "", parent)]);
    assert_eq!(found, Ok(201));
}

#[test]
fn foreign_windows_and_ambiguous_ones_are_refused() {
    let app = app("editor");
    let none = Err(NO_OWN_WINDOW_MESSAGE.to_owned());
    // Window 200 of the same app was open before.
    assert_eq!(open(&app, 4_000_000, vec![]), none);
    assert_eq!(
        open(&app, 4_000_000, vec![new_window(201, "chat", 0)]),
        none
    );
    let mut sandboxed = new_window(201, "editor", 0);
    sandboxed.sandbox_id = Some("org.other.Editor".to_owned());
    assert_eq!(open(&app, 4_000_000, vec![sandboxed]), none);
    let twins = vec![new_window(201, "editor", 0), new_window(202, "editor", 0)];
    let ambiguous = Err(AMBIGUOUS_WINDOW_MESSAGE.to_owned());
    assert_eq!(open(&app, 4_000_000, twins), ambiguous);
}

#[test]
fn a_flatpak_app_is_told_by_its_sandbox() {
    let app = app("flatpak run org.example.Editor @@ %F @@");
    let mut window = new_window(201, "something", 0);
    window.sandbox_id = Some("org.example.Editor".to_owned());
    assert_eq!(open(&app, 4_000_000, vec![window]), Ok(201));
}

#[test]
fn the_users_arguments_follow_the_command() {
    let (host, _) = start(POLL);
    let ran = RefCell::new(Vec::new());
    let args = vec!["--new".to_owned(), "a b".to_owned()];
    let _ = obtain_with(
        &*host,
        &XdgEnv::default(),
        &app("editor -x %F"),
        args,
        WAIT,
        &|argv| {
            ran.replace(argv.to_vec());
            Err("not started".to_owned())
        },
    );
    assert_eq!(ran.into_inner(), ["editor", "-x", "--new", "a b"]);
}
