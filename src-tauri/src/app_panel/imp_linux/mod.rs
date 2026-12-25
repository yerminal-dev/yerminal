use super::*;
use crate::design::launch::{LaunchError, LaunchSpec, Started};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

mod detect;
// The backends that construct every variant come with the next steps (GNOME Shell, X11).
#[allow(dead_code)]
mod host;
// Used by the launchers that come with the backends.
#[allow(dead_code)]
mod launch;
mod pass;
mod session;
mod x11;

use detect::*;
use host::*;
use session::*;

#[cfg(test)]
mod tests;

/// The backend for this desktop session. Without one the panel stays unsupported (see
/// `imp_other`); a backend is added by returning its host here.
fn backend() -> Option<Arc<dyn LinuxHost>> {
    match detect(&SessionEnv::read()) {
        SessionKind::GnomeWayland => None,
        SessionKind::X11 => Some(Arc::new(x11::X11Host::new())),
        SessionKind::Unsupported(_) => None,
    }
}

/// The one session of this process, on the process-wide locks; None without a backend.
fn session() -> Option<&'static Arc<Session>> {
    static SESSION: OnceLock<Option<Arc<Session>>> = OnceLock::new();
    SESSION
        .get_or_init(|| backend().map(|host| Arc::new(Session::new(host, &PANEL, &DRIVER))))
        .as_ref()
}

fn view(app: &AppHandle, rect: DockRect) -> Result<View, String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Main window not found")?;
    Ok(View {
        title: window.title().unwrap_or_default(),
        scale: window.scale_factor().unwrap_or(1.0),
        dock: round_rect(rect),
    })
}

fn hooks(app: &AppHandle, session: &Arc<Session>) -> Hooks {
    let (emitter, store, session) = (app.clone(), app.clone(), Arc::downgrade(session));
    Hooks {
        changed: Box::new(move |state| {
            let _ = emitter.emit(STATE_EVENT, state);
        }),
        moved: Box::new(move |ids| {
            if let Some(session) = session.upgrade() {
                // A preference only: the window keeps working when it cannot be written.
                let _ =
                    app_panel_apps::store_window_modes(&store, &ids, |id| session.current_mode(id));
            }
        }),
    }
}

/// Launching (browser and own apps) comes with the backends: a session without one never gets
/// here, and one with a backend has nothing to launch with yet.
pub fn open(
    app: &AppHandle,
    id: &str,
    launch: Launch,
    rect: DockRect,
) -> Result<PanelState, String> {
    imp_other::open(app, id, launch, rect)
}

#[cfg(debug_assertions)]
pub fn open_url(
    app: &AppHandle,
    id: &str,
    url: &str,
    hint: &str,
    mode: app_panel_apps::WindowMode,
    rect: DockRect,
) -> Result<PanelState, String> {
    imp_other::open_url(app, id, url, hint, mode, rect)
}

pub fn activate(app: &AppHandle, id: &str, rect: DockRect) -> Result<PanelState, String> {
    match session() {
        Some(session) => session.activate(id, view(app, rect)?),
        None => imp_other::activate(app, id, rect),
    }
}

pub fn place(app: &AppHandle, rect: DockRect, seq: u64) -> Result<(), String> {
    match session() {
        Some(session) => {
            session.place(view(app, rect)?, seq);
            Ok(())
        }
        None => imp_other::place(app, rect, seq),
    }
}

pub fn close(app: &AppHandle, id: &str, rect: DockRect) -> Result<PanelState, String> {
    match session() {
        Some(session) => Ok(session.close(id, view(app, rect)?)),
        None => imp_other::close(app, id, rect),
    }
}

pub fn close_all() -> PanelState {
    session().map_or_else(imp_other::close_all, |s| s.close_all())
}

pub fn set_visible(visible: bool, seq: u64) -> Result<(), String> {
    match session() {
        Some(session) => {
            session.set_visible(visible, seq);
            Ok(())
        }
        None => imp_other::set_visible(visible, seq),
    }
}

pub fn set_mode(
    app: &AppHandle,
    id: &str,
    free: bool,
    rect: DockRect,
) -> Result<PanelState, String> {
    let Some(session) = session() else {
        return imp_other::set_mode(app, id, free, rect);
    };
    let state = session.set_mode(id, free, view(app, rect)?)?;
    // A preference only: the mode is applied even when it cannot be stored.
    let _ =
        app_panel_apps::store_window_modes(app, &[id.to_owned()], |id| session.current_mode(id));
    Ok(state)
}

pub fn snapshot() -> Result<Vec<u8>, String> {
    session().map_or_else(imp_other::snapshot, |s| s.snapshot())
}

pub fn state() -> PanelState {
    session().map_or_else(imp_other::state, |s| s.state())
}

pub fn rescue_orphans(app: &AppHandle) {
    imp_other::rescue_orphans(app);
}

pub fn release_all(non_blocking: bool) {
    match session() {
        Some(session) => session.release_all(non_blocking),
        None => imp_other::release_all(non_blocking),
    }
}

pub fn app_icon(id: &str) -> Option<String> {
    imp_other::app_icon(id)
}

pub fn start_for_design(spec: &LaunchSpec) -> Result<Started, LaunchError> {
    imp_other::start_for_design(spec)
}

/// Hosts the window of a program the design area started, the same way as one of the user's own
/// apps.
pub fn open_launched(
    app: &AppHandle,
    id: &str,
    hwnd: isize,
    rect: DockRect,
) -> Result<PanelState, String> {
    let Some(session) = session() else {
        return imp_other::open_launched(app, id, hwnd, rect);
    };
    let request = OpenRequest {
        id,
        custom: true,
        mode: app_panel_apps::WindowMode::default(),
        free: app_panel_apps::stored_free_rect(app, id).map(PhysicalRect::from),
    };
    session.open_with(request, view(app, rect)?, hooks(app, session), |_| Ok(hwnd))
}
