//! From "Allow" to "Remove" in a real GNOME Shell without a screen, see `gnome_shell_tests`.
use super::gnome_shell_desktop::*;
use super::gnome_shell_tests::*;
use super::*;
use crate::app_panel::gnome_setup::*;
use crate::app_panel::imp_linux::gnome::{extension_version, GnomeHost};
use std::sync::mpsc::channel;

const TEST: &str =
    "app_panel::imp_linux::tests::gnome_shell_setup_tests::the_extension_is_installed_used_and_removed";

#[test]
#[ignore = "starts a GNOME Shell of its own"]
fn the_extension_is_installed_used_and_removed() {
    match std::env::var(ROLE).as_deref() {
        Err(_) => {
            let mut desktop = GnomeDesktop::new("enabled-extensions=['other@x']\n");
            desktop.sign_in();
            desktop.play_yerminal(TEST, "allow");
            desktop.sign_in();
            desktop.play_yerminal(TEST, "use");
        }
        Ok("allow") => allow(),
        Ok("site") => show_window("site"),
        Ok("killed") => killed(),
        Ok(_) => use_and_remove(),
    }
}

fn state() -> SetupState {
    gnome_setup_status().state
}

fn allow() {
    let _inside = Inside::new();
    assert_eq!(state(), SetupState::NotInstalled);
    let installed = gnome_setup_install().unwrap();
    assert_eq!(installed.state, SetupState::SignOutRequired);
    assert_eq!(extension_version(), None);
}

fn use_and_remove() {
    let inside = Inside::new();
    until("active", || (state() == SetupState::Active).then_some(()));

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

    let saved = s.host.attach(site, main).unwrap();
    s.host.place(site, &PLACED).unwrap();
    s.wait_hosted("placed");
    s.host.release(site, saved).unwrap();
    s.wait_back(&before, "released");

    locked(&s, saved, &before);

    // Removing gives back what is still attached.
    s.host.attach(site, main).unwrap();
    s.host.place(site, &PLACED).unwrap();
    s.wait_hosted("placed before the extension is removed");
    let removed = gnome_setup_remove().unwrap();
    assert_eq!(removed.state, SetupState::NotInstalled);
    assert!(!removed.installed);
    wait_event(&received, HostEvent::Lost);
    s.wait_back(&before, "given back by the removed extension");
    assert_eq!(extension_version(), None);
    let enabled = s
        .inside
        .eval("global.settings.get_strv('enabled-extensions')");
    assert_eq!(enabled.unwrap(), r#"["other@x"]"#);
}

/// The shell is put into the mode of its lock screen; the lock screen itself needs GDM.
fn lock(s: &Scene, on: bool) {
    let verb = if on { "push" } else { "pop" };
    s.inside
        .eval(&format!("Main.sessionMode.{verb}Mode('unlock-dialog'); 0"))
        .unwrap();
    let is_locked = s.inside.eval("Main.sessionMode.isLocked").unwrap();
    assert_eq!(is_locked, on.to_string());
}

fn locked(s: &Scene, saved: PhysicalRect, before: &Look) {
    let (host, site, main) = (&s.host, s.site, s.main);
    host.attach(site, main).unwrap();
    host.place(site, &PLACED).unwrap();
    s.wait_hosted("placed before the lock");
    let (events, received) = channel();
    host.subscribe(events).unwrap();

    lock(s, true);
    let refused = [
        ("list", host.list().map(drop)),
        ("active", host.active().map(drop)),
        ("attach", host.attach(site, main).map(drop)),
        ("place", host.place(site, &PLACED).map(drop)),
        ("clip", host.place(site, &Placement::Clip(WINDOW)).map(drop)),
        ("unbind", host.place(site, &Placement::Unbound).map(drop)),
        ("hide", host.visible(site, false)),
        ("capture", host.capture(site).map(drop)),
        ("close", host.close(site)),
    ];
    for (call, answer) in refused {
        assert!(
            matches!(&answer, Err(HostError::Failed(why)) if why.contains("locked")),
            "{call}: {answer:?}"
        );
    }
    assert_eq!(state(), SetupState::Active);
    assert!(s.hosted(), "a lock leaves the window where it is");
    received.try_iter().for_each(drop);
    lock(s, false);
    wait_event(&received, HostEvent::Changed(0));
    host.capture(site).unwrap();

    lock(s, true);
    host.release(site, saved).unwrap();
    s.wait_back(before, "released while locked");
    lock(s, false);

    let killed = replay_here(TEST, "killed", None);
    until("taken by the other one", || {
        s.inside.look(site).clip.map(|_| ())
    });
    lock(s, true);
    // SIGKILL
    drop(killed);
    s.wait_back(before, "given back after a kill while locked");
    lock(s, false);
}
