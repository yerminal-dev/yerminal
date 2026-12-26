use super::*;
use crate::design::launch::{LaunchError, LaunchSpec, Started};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

mod browser;
mod design_launch;
pub(super) mod detect;
mod giveback;
mod gnome;
mod host;
mod launch;
pub(super) mod launch_env;
mod own_app;
mod pass;
mod rescue;
mod session;
mod x11;

use detect::*;
pub(crate) use host::Units;
use host::*;
use session::*;

#[cfg(test)]
mod tests;

/// What serves this desktop session, on the process-wide locks.
struct Backend {
    session: Arc<Session>,
    /// GNOME only: whether the extension is there. It can be installed, enabled and disabled while
    /// yerminal runs.
    presence: Option<gnome::Presence>,
}

static BACKEND: OnceLock<Option<Backend>> = OnceLock::new();

/// The backend for this desktop session. Without one the panel stays unsupported (see
/// `imp_other`); a backend is added by returning its host here.
fn backend() -> Option<Backend> {
    let (host, presence): (Arc<dyn LinuxHost>, _) = match detect(&SessionEnv::read()) {
        SessionKind::GnomeWayland => (
            Arc::new(gnome::GnomeHost::new()),
            Some(gnome::Presence::new(gnome::extension_version)),
        ),
        SessionKind::X11 => (Arc::new(x11::X11Host::new()), None),
        SessionKind::Unsupported(_) => return None,
    };
    Some(Backend {
        session: Arc::new(Session::new(host, &PANEL, &DRIVER)),
        presence,
    })
}

/// The one session of this process; None while no backend can serve it.
fn session() -> Option<&'static Arc<Session>> {
    let backend = BACKEND.get_or_init(backend).as_ref()?;
    usable(&backend.session, backend.presence.as_ref()).then_some(&backend.session)
}

/// Tabs that are open stay in charge of their session: it notices by itself when the extension
/// goes away, and a shell that is slow to answer once must not look like that.
fn usable(session: &Session, presence: Option<&gnome::Presence>) -> bool {
    presence.is_none_or(|p| !session.state().apps.is_empty() || p.ready())
}

/// Why a command of the panel cannot run in this session right now.
pub(super) fn unsupported() -> String {
    unsupported_message(&detect(&SessionEnv::read()))
}

fn unsupported_message(session: &SessionKind) -> String {
    match session {
        SessionKind::GnomeWayland => {
            "yerminal's GNOME extension is not ready. See Settings > Apps.".to_owned()
        }
        SessionKind::X11 => "The Apps panel is not ready".to_owned(),
        SessionKind::Unsupported(why) => why.to_string(),
    }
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

fn remember_rescue_dir(session: &Session, app: &AppHandle) {
    if let Ok(dir) = app.path().app_data_dir() {
        session.remember_rescue_dir(dir);
    }
}

/// Opens a site in the user's own browser or one of the user's own apps. The program is looked up
/// inside the launch, so an app that is already open is only activated.
pub fn open(
    app: &AppHandle,
    id: &str,
    launch: Launch,
    rect: DockRect,
) -> Result<PanelState, String> {
    let Some(session) = session() else {
        return imp_other::open(app, id, launch, rect);
    };
    remember_rescue_dir(session, app);
    let (custom, mode) = match &launch {
        Launch::Browser(site) => (false, site.mode),
        Launch::Custom(_) => (true, app_panel_apps::WindowMode::default()),
    };
    let request = OpenRequest {
        id,
        custom,
        mode,
        free: app_panel_apps::stored_free_rect(app, id).map(PhysicalRect::from),
    };
    let (view, hooks) = (view(app, rect)?, hooks(app, session));
    session.open_with(request, view, hooks, |host| match &launch {
        Launch::Browser(site) => browser::obtain_site(host, &site.url),
        Launch::Custom(own) => own_app::obtain(host, own),
    })
}

/// Opens a site by its address (debug builds only). The window is recognised by its address, so
/// the title hint is not needed here.
#[cfg(debug_assertions)]
pub fn open_url(
    app: &AppHandle,
    id: &str,
    url: &str,
    hint: &str,
    mode: app_panel_apps::WindowMode,
    rect: DockRect,
) -> Result<PanelState, String> {
    if session().is_none() {
        return imp_other::open_url(app, id, url, hint, mode, rect);
    }
    let site = app_panel_apps::WebTarget {
        id: id.to_owned(),
        url: url.to_owned(),
        title_hint: hint.to_owned(),
        mode,
    };
    open(app, id, Launch::Browser(site), rect)
}

pub fn activate(app: &AppHandle, id: &str, rect: DockRect) -> Result<PanelState, String> {
    match session() {
        Some(session) => {
            remember_rescue_dir(session, app);
            session.activate(id, view(app, rect)?)
        }
        None => imp_other::activate(app, id, rect),
    }
}

pub fn place(app: &AppHandle, rect: DockRect, seq: u64) -> Result<(), String> {
    match session() {
        Some(session) => {
            remember_rescue_dir(session, app);
            session.place(view(app, rect)?, seq);
            Ok(())
        }
        None => imp_other::place(app, rect, seq),
    }
}

pub fn close(app: &AppHandle, id: &str, rect: DockRect) -> Result<PanelState, String> {
    match session() {
        Some(session) => {
            remember_rescue_dir(session, app);
            Ok(session.close(id, view(app, rect)?))
        }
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
    remember_rescue_dir(session, app);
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
    if detect(&SessionEnv::read()) != SessionKind::X11 {
        return imp_other::rescue_orphans(app);
    }
    if let Ok(dir) = app.path().app_data_dir() {
        app_panel_rescue::rescue_orphans(&dir);
    }
}

pub(crate) fn rescue_x11_window(record: &crate::app_panel_rescue::RescueWindow) {
    x11::rescue::rescue_window(record);
}

/// Asks nobody whether the backend is there: this runs in the panic hook too.
pub fn release_all(non_blocking: bool) {
    match BACKEND.get().and_then(Option::as_ref) {
        Some(backend) => backend.session.release_all(non_blocking),
        None => imp_other::release_all(non_blocking),
    }
}

/// The icon of an open own app, from its desktop entry. A site has none here: the browser's icon
/// would say nothing about it, and the page shows its own.
pub fn app_icon(id: &str) -> Option<String> {
    let Some(session) = session() else {
        return imp_other::app_icon(id);
    };
    let open = session.state().apps.iter().any(|open| open == id);
    own_app::icon(id).filter(|_| open)
}

pub fn start_for_design(spec: &LaunchSpec) -> Result<Started, LaunchError> {
    design_launch::start_for_design(spec)
}

pub fn design_availability() -> DesignAvailability {
    design_launch::availability()
}

pub fn clean_launch_env(command: &mut std::process::Command) {
    launch_env::clean(command);
}

/// The active hosted window on Linux, for reading its element tree in design mode.
#[derive(Debug, Clone, PartialEq)]
pub struct ActiveWindow {
    pub app: String,
    pub id: WindowId,
    pub pid: u32,
    pub title: String,
    /// Visible frame size in device pixels (width, height).
    pub size: (i32, i32),
    /// Server-side title bar height in device pixels (0 when unknown or client-side).
    pub caption: i32,
    /// Visible clip box relative to the frame, in device pixels (None: whole frame).
    pub clip: Option<PhysicalRect>,
    pub scale: f64,
    pub units: Units,
}

/// The active hosted window, combining the panel's last placement with live window metadata.
pub fn active_window() -> Option<ActiveWindow> {
    let session = session()?;
    let (app, id, scale, placed) = {
        let panel = lock_panel();
        let app = panel.registry.active_id()?.to_owned();
        let id = panel.registry.entries().iter().find(|e| e.id == app)?.hwnd;
        let placed = panel.applied.placed.filter(|_| panel.applied.hwnd == Some(id));
        (app, id, panel.scale, placed)
    };
    let units = session.host.profile().units;
    let windows = session.host.list().ok()?;
    let info = windows.into_iter().find(|w| w.id == id)?;
    let dev = to_device(info.frame, units, scale);
    let size = if dev.width > 0 && dev.height > 0 {
        (dev.width, dev.height)
    } else {
        let p = placed?;
        (p.outer.width, p.outer.height)
    };
    if size.0 <= 0 || size.1 <= 0 {
        return None;
    }
    let caption = to_device(
        PhysicalRect {
            x: 0,
            y: 0,
            width: 0,
            height: info.caption.max(0),
        },
        units,
        scale,
    )
    .height;
    Some(ActiveWindow {
        app,
        id,
        pid: info.pid,
        title: info.title,
        size,
        caption,
        clip: placed.map(|p| p.clip),
        scale,
        units,
    })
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
    remember_rescue_dir(session, app);
    let request = OpenRequest {
        id,
        custom: true,
        mode: app_panel_apps::WindowMode::default(),
        free: app_panel_apps::stored_free_rect(app, id).map(PhysicalRect::from),
    };
    session.open_with(request, view(app, rect)?, hooks(app, session), |host| {
        let windows = host.list().map_err(|e| e.to_string())?;
        windows
            .iter()
            .any(|w| w.id == hwnd)
            .then_some(hwnd)
            .ok_or_else(|| "The program the agent started has closed its window".to_owned())
    })
}
