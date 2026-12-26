/// The environment variables that tell desktop sessions apart (blank counts as not set).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionEnv {
    /// XDG_SESSION_TYPE: `wayland`, `x11`, `tty`.
    pub session_type: Option<String>,
    /// WAYLAND_DISPLAY
    pub wayland_display: Option<String>,
    /// DISPLAY (also set in Wayland sessions, for XWayland)
    pub display: Option<String>,
    /// XDG_CURRENT_DESKTOP: a colon separated list, e.g. `ubuntu:GNOME`.
    pub current_desktop: Option<String>,
}

impl SessionEnv {
    pub fn read() -> Self {
        let var = |name| std::env::var(name).ok();
        SessionEnv {
            session_type: var("XDG_SESSION_TYPE"),
            wayland_display: var("WAYLAND_DISPLAY"),
            display: var("DISPLAY"),
            current_desktop: var("XDG_CURRENT_DESKTOP"),
        }
    }
}

/// Which backend fits this desktop session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionKind {
    /// GNOME Shell on Wayland: through yerminal's extension.
    GnomeWayland,
    /// Any X11 session: through the X server.
    X11,
    Unsupported(Unsupported),
}

/// Why no backend fits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unsupported {
    /// No graphical session was found.
    NoDisplay,
    /// A Wayland desktop that is not GNOME Shell (its name, empty when it does not say).
    WaylandDesktop(String),
}

impl std::fmt::Display for Unsupported {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Unsupported::NoDisplay => f.write_str("No graphical session was found"),
            Unsupported::WaylandDesktop(name) if name.is_empty() => {
                f.write_str("This Wayland desktop is not supported; GNOME and X11 sessions are")
            }
            Unsupported::WaylandDesktop(name) => {
                write!(
                    f,
                    "{name} on Wayland is not supported; GNOME and X11 sessions are"
                )
            }
        }
    }
}

/// Tells the session from its environment. XDG_SESSION_TYPE decides when it names a display
/// server that is really there; otherwise the displays do, Wayland first (a Wayland session sets
/// DISPLAY as well).
pub fn detect(env: &SessionEnv) -> SessionKind {
    let wayland = set(&env.wayland_display).is_some();
    let x11 = set(&env.display).is_some();
    if !wayland && !x11 {
        return SessionKind::Unsupported(Unsupported::NoDisplay);
    }
    let session_type = set(&env.session_type).unwrap_or_default();
    let on_wayland = if session_type.eq_ignore_ascii_case("wayland") {
        // Without WAYLAND_DISPLAY yerminal itself runs on XWayland; the desktop is Wayland still.
        true
    } else if session_type.eq_ignore_ascii_case("x11") {
        !x11
    } else {
        wayland
    };
    if !on_wayland {
        return SessionKind::X11;
    }
    let desktop = set(&env.current_desktop).unwrap_or_default();
    if is_gnome_shell(desktop) {
        SessionKind::GnomeWayland
    } else {
        SessionKind::Unsupported(Unsupported::WaylandDesktop(desktop.to_owned()))
    }
}

/// Distributions put their own name before GNOME's (`ubuntu:GNOME`, `pop:GNOME`). Budgie names GNOME
/// too but runs another shell, where a GNOME Shell extension cannot load.
fn is_gnome_shell(desktop: &str) -> bool {
    let has = |name: &str| {
        desktop
            .split(':')
            .any(|d| d.trim().eq_ignore_ascii_case(name))
    };
    has("GNOME") && !has("Budgie")
}

fn set(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|v| !v.is_empty())
}
