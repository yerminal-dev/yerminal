use super::*;

fn env(session: &str, wayland: &str, display: &str, desktop: &str) -> SessionEnv {
    let some = |v: &str| Some(v.to_owned());
    SessionEnv {
        session_type: some(session),
        wayland_display: some(wayland),
        display: some(display),
        current_desktop: some(desktop),
    }
}

fn wayland_desktop(name: &str) -> SessionKind {
    SessionKind::Unsupported(Unsupported::WaylandDesktop(name.to_owned()))
}

#[test]
fn gnome_on_wayland_is_found_under_every_distribution_name() {
    for desktop in [
        "GNOME",
        "ubuntu:GNOME",
        "pop:GNOME",
        "gnome",
        "GNOME-Classic:GNOME",
    ] {
        let found = detect(&env("wayland", "wayland-0", ":0", desktop));
        assert_eq!(found, SessionKind::GnomeWayland, "{desktop}");
    }
}

#[test]
fn x11_works_whatever_the_desktop_is() {
    for desktop in ["ubuntu:GNOME", "KDE", "XFCE", ""] {
        assert_eq!(detect(&env("x11", "", ":0", desktop)), SessionKind::X11);
    }
}

#[test]
fn other_wayland_desktops_are_unsupported_and_named() {
    for desktop in ["KDE", "sway", "Hyprland", "Budgie:GNOME", ""] {
        let found = detect(&env("wayland", "wayland-0", ":0", desktop));
        assert_eq!(found, wayland_desktop(desktop));
    }
    let why = Unsupported::WaylandDesktop("KDE".to_owned()).to_string();
    assert!(why.starts_with("KDE on Wayland"), "{why}");
}

#[test]
fn a_desktop_that_only_contains_the_name_is_not_gnome() {
    let found = detect(&env("wayland", "wayland-0", "", "NOTGNOME"));
    assert_eq!(found, wayland_desktop("NOTGNOME"));
}

#[test]
fn without_a_session_type_the_displays_decide_wayland_first() {
    for session in ["", "tty", "  "] {
        let both = env(session, "wayland-0", ":0", "GNOME");
        assert_eq!(detect(&both), SessionKind::GnomeWayland);
        assert_eq!(detect(&env(session, "", ":0", "GNOME")), SessionKind::X11);
    }
}

#[test]
fn a_wayland_session_seen_through_xwayland_is_still_wayland() {
    assert_eq!(
        detect(&env("wayland", "", ":0", "KDE")),
        wayland_desktop("KDE")
    );
}

#[test]
fn a_leftover_wayland_display_does_not_hide_an_x11_session() {
    assert_eq!(
        detect(&env("x11", "wayland-0", ":0", "GNOME")),
        SessionKind::X11
    );
}

#[test]
fn no_display_is_no_session() {
    let none = SessionKind::Unsupported(Unsupported::NoDisplay);
    assert_eq!(detect(&SessionEnv::default()), none);
    assert_eq!(detect(&env("tty", "", " ", "GNOME")), none);
}

#[test]
fn a_command_without_a_backend_says_what_is_missing() {
    let message = |env| unsupported_message(&detect(&env));
    let gnome = message(env("wayland", "wayland-0", ":0", "ubuntu:GNOME"));
    assert!(gnome.contains("extension is not ready"), "{gnome}");
    let kde = message(env("wayland", "wayland-0", ":0", "KDE"));
    assert!(kde.starts_with("KDE on Wayland is not supported"), "{kde}");
}
