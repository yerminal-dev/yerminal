use super::*;
use std::sync::mpsc::Sender;

/// A top-level window of the desktop. Hosts convert their own ids (X11: u32, GNOME Shell: u64) and
/// leave out a window whose id does not fit; the shared code keeps ids as `isize` everywhere.
/// 0 is never a window.
pub type WindowId = isize;

/// Who keeps a hosted window on the dock box while yerminal's window moves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Follow {
    /// The host does it by itself (the GNOME Shell extension): moving, stacking and minimizing with
    /// the main window. The session acts on commands and on the events of `subscribe` only.
    Host,
    /// Nobody does (X11): the session looks at the windows every `FOLLOW_INTERVAL_MS` and calls
    /// `place` and `restack` when something changed.
    Poll,
}

/// The unit of every rectangle a host takes and returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Units {
    /// Device pixels, like the dock box the page sends (X11).
    Device,
    /// Desktop units: device pixels divided by the main window's scale factor (GNOME Wayland).
    /// The session converts, hosts do not.
    Logical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostProfile {
    pub follow: Follow,
    pub units: Units,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// The window does not exist (any more).
    Gone,
    /// The window or the desktop did not answer in time; the call may work later.
    NotAnswering,
    /// The backend itself is missing or went away (extension not enabled, X server gone).
    Unavailable(String),
    /// The backend answered and refused or failed.
    Failed(String),
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostError::Gone => f.write_str("The window is gone"),
            HostError::NotAnswering => f.write_str("The window does not answer"),
            HostError::Unavailable(why) => write!(f, "The desktop connection is missing: {why}"),
            HostError::Failed(why) => write!(f, "The desktop refused the request: {why}"),
        }
    }
}

impl std::error::Error for HostError {}

/// One top-level window as it is right now.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowInfo {
    pub id: WindowId,
    /// Owning process (0 when unknown; a sandboxed app may report its sandbox's process).
    pub pid: u32,
    /// Instance part of WM_CLASS / Wayland app id. Browser app windows carry their address in it.
    pub class: String,
    /// Class part of WM_CLASS: the program, the same for all its windows. Empty when unknown.
    pub program_class: String,
    pub title: String,
    /// Sandbox app id (Flatpak, Snap), when the desktop knows one.
    pub sandbox_id: Option<String>,
    /// Visible frame in desktop coordinates: title bar included, shadows and invisible resize
    /// borders left out. For yerminal's own (undecorated) window this is also its client area.
    pub frame: PhysicalRect,
    /// An ordinary application window (no dialog, menu, tooltip, dock or splash screen).
    pub normal: bool,
    /// False while the window is withdrawn; a minimized window may report either.
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub fullscreen: bool,
    /// The user is moving or resizing it right now. A host that cannot tell reports false; the
    /// session then never learns a new rectangle for a window in free mode.
    pub moving: bool,
    /// Height of the title strip a browser draws above its page, cut away in `Crop` mode
    /// (0 when unknown: nothing is cut).
    pub caption: i32,
}

/// How a hosted window sits on yerminal's window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    /// Put the window's frame at `window` (relative to the top left corner of the main window's
    /// frame) and show only `clip` of it (relative to the window's own frame). A window that ends up
    /// larger than asked is still cut to `clip`; a clip that covers the whole frame needs no
    /// clipping. A maximized window is unmaximized first. `Follow::Host` keeps this offset when the
    /// main window moves, and does not fight the user moving the window itself.
    At {
        window: PhysicalRect,
        clip: PhysicalRect,
    },
    /// Leave the window where it is and only change what shows of it (the user is dragging it).
    Clip(PhysicalRect),
    /// Remove the clip and leave the window alone until the next `At`: it went full screen.
    /// `Follow::Host` stops following meanwhile.
    Unbound,
}

/// A captured image: top-down BGRA rows without padding, in device pixels whatever `Units` says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub width: i32,
    pub height: i32,
    pub pixels: Vec<u8>,
}

/// What a host reports on its own (see `LinuxHost::subscribe`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostEvent {
    /// A hosted window changed: full screen or minimized (either way), a size that is not the one
    /// it was asked for, or the user moves or resizes it. During such a drag it is sent again and
    /// again (about every 40 ms is enough) and once after it ended, with `WindowInfo::moving` to match.
    Changed(WindowId),
    /// A hosted window was closed.
    Gone(WindowId),
    /// The backend went away (extension disabled); it gave every window back already.
    Lost,
}

/// The windows of one kind of desktop session. Implemented by the GNOME Shell extension's client
/// and by the X11 backend; `Session` holds all the logic above it.
///
/// Rules for every implementation:
/// - calls come from any thread and must return within about a second (`NotAnswering`
///   otherwise): the session makes them outside the `PANEL` lock but holds `DRIVER`;
/// - no call takes the keyboard focus or kills a process;
/// - only windows passed to `attach` are ever changed, and all of them are given back when
///   yerminal's process ends, as far as the desktop allows it.
pub trait LinuxHost: Send + Sync {
    /// Constant for the life of the host.
    fn profile(&self) -> HostProfile;

    /// All top-level windows, minimized ones included, bottom of the stack first.
    fn list(&self) -> Result<Vec<WindowInfo>, HostError>;

    /// Takes `window` over for `main` without any visible change yet; `place` follows. Returns
    /// its frame in desktop coordinates, which `release` gets back. Attaching twice is no error.
    fn attach(&self, window: WindowId, main: WindowId) -> Result<PhysicalRect, HostError>;

    /// Moves, sizes and clips an attached window. Returns the frame it has now, relative to the main
    /// window's frame; a host that cannot wait for the window's answer returns the requested one.
    fn place(&self, window: WindowId, placement: &Placement) -> Result<PhysicalRect, HostError>;

    /// Shows (true) or hides an attached window without focusing it. Hiding must move the focus
    /// off the window: minimize it, do not just make it invisible. The last placement is kept.
    /// While the main window is minimized a `Follow::Host` backend shows the window with it later.
    fn visible(&self, window: WindowId, visible: bool) -> Result<(), HostError>;

    /// The whole frame of an attached window, uncropped. Works while the window is shown;
    /// hidden windows are best effort.
    fn capture(&self, window: WindowId) -> Result<Frame, HostError>;

    /// Asks an attached window to close, like its close button. Returns at once; the page may veto.
    fn close(&self, window: WindowId) -> Result<(), HostError>;

    /// Gives an attached window back: unclipped, shown, at `saved` (what `attach` returned), no
    /// longer followed. A window that is gone or was never attached is no error.
    fn release(&self, window: WindowId, saved: PhysicalRect) -> Result<(), HostError>;

    /// The window that has the keyboard focus (any application's), if one has.
    fn active(&self) -> Result<Option<WindowId>, HostError>;

    /// Puts `window` directly above `main` as `action` says (never `Keep`). `Follow::Poll` only;
    /// a `Follow::Host` backend stacks by itself.
    fn restack(
        &self,
        _window: WindowId,
        _main: WindowId,
        _action: ZAction,
    ) -> Result<(), HostError> {
        Ok(())
    }

    /// Sends events to `events` until the receiver is dropped or the backend is lost. For
    /// `Follow::Host` only; called once, and again only after `Lost`. Sending never blocks.
    fn subscribe(&self, _events: Sender<HostEvent>) -> Result<(), HostError> {
        Ok(())
    }

    /// Extra X11 state needed to restore decorations, margins and maximized/fullscreen state
    /// after a crash. Hosts that do not use the rescue file return `None`.
    fn rescue_state(&self, _window: WindowId) -> Option<crate::app_panel_rescue::X11RescueState> {
        None
    }

    /// True when applying `placement` will remove this window's WM decorations, so the rescue
    /// file records `bare = true` before the decorations are stripped.
    fn will_strip_decorations(&self, _window: WindowId, _placement: &Placement) -> bool {
        false
    }
}

/// Converts a rectangle in device pixels to the host's units. Edges are rounded, not sizes, so
/// neighbouring boxes stay neighbours.
pub fn to_host(rect: PhysicalRect, units: Units, scale: f64) -> PhysicalRect {
    match units {
        Units::Device => rect,
        Units::Logical => scale_rect(rect, 1.0 / valid_scale(scale)),
    }
}

/// Converts a rectangle in the host's units to device pixels.
pub fn to_device(rect: PhysicalRect, units: Units, scale: f64) -> PhysicalRect {
    match units {
        Units::Device => rect,
        Units::Logical => scale_rect(rect, valid_scale(scale)),
    }
}

fn valid_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

fn scale_rect(r: PhysicalRect, by: f64) -> PhysicalRect {
    let edge = |v: i32| (f64::from(v) * by).round() as i32;
    let (x, y) = (edge(r.x), edge(r.y));
    PhysicalRect {
        x,
        y,
        width: edge(r.x + r.width) - x,
        height: edge(r.y + r.height) - y,
    }
}
