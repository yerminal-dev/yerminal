//! Hosted windows on an X11 desktop, through the X server and any EWMH window manager.
use super::*;
use std::collections::HashMap;
use std::sync::{MutexGuard, TryLockError};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    ConnectionExt as _, GetGeometryReply, GetPropertyReply, GetWindowAttributesReply,
    TranslateCoordinatesReply, Window,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

mod capture;
mod change;
mod connection;
pub(crate) mod rescue;
pub(super) mod rules;
pub(super) mod sandbox;
mod windows;

use change::*;
use connection::*;
use rules::*;
use windows::*;

type Cookie<'a, R> = x11rb::cookie::Cookie<'a, RustConnection<TimedStream>, R>;
type PropertyCookie<'a> = Cookie<'a, GetPropertyReply>;

/// The longest any call takes, waiting for another call included.
const CALL: Duration = Duration::from_millis(800);
/// How often a hosted window is brought back in line with its clip and workspace.
const REPAIR: Duration = Duration::from_millis(200);
/// How long a window manager gets to change a window's state or decorations.
const STATE_WAIT: Duration = Duration::from_millis(200);

pub struct X11Host {
    /// None reads `DISPLAY`.
    display: Option<String>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// Opened by the first call, and again after the server did not answer.
    link: Option<Link>,
    attached: HashMap<Window, Attached>,
}

/// What a window was like before it was taken over.
struct Before {
    frame: PhysicalRect,
    margins: Insets,
    maximized: bool,
    fullscreen: bool,
    shapes: Shapes,
    /// `_MOTIF_WM_HINTS`
    hints: Option<Vec<u32>>,
}

struct Attached {
    main: Window,
    before: Before,
    /// What shows of it, relative to its frame.
    clip: Option<PhysicalRect>,
    /// The window manager was asked to leave its title bar away.
    bare: bool,
    seen: Seen,
    asked_at: Option<Instant>,
    repaired_at: Instant,
    /// It is being given back, or could not be: nothing is repaired on it any more.
    leaving: bool,
}

type Hosted = HashMap<Window, Attached>;

impl X11Host {
    /// Does not touch the server yet.
    pub fn new() -> X11Host {
        X11Host {
            display: None,
            state: Mutex::default(),
        }
    }

    #[cfg(test)]
    pub fn on(display: &str) -> X11Host {
        X11Host {
            display: Some(display.to_owned()),
            state: Mutex::default(),
        }
    }

    /// Runs one call on the connection, within `CALL`.
    fn call<T>(
        &self,
        work: impl FnOnce(&Link, &mut Hosted) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        self.call_until(Instant::now() + CALL, work)
    }

    fn lock(&self, end: Instant) -> Result<MutexGuard<'_, State>, HostError> {
        loop {
            match self.state.try_lock() {
                Ok(state) => return Ok(state),
                Err(TryLockError::Poisoned(p)) => return Ok(p.into_inner()),
                Err(TryLockError::WouldBlock) if Instant::now() >= end => {
                    return Err(HostError::NotAnswering);
                }
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(2)),
            }
        }
    }

    fn call_until<T>(
        &self,
        end: Instant,
        work: impl FnOnce(&Link, &mut Hosted) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        let mut state = self.lock(end)?;
        let State { link, attached } = &mut *state;
        let open = match link.take() {
            Some(open) => {
                open.limit.set(end);
                open
            }
            None => Link::open(self.display.as_deref(), &Limit::until(end))?,
        };
        let result = work(&open, attached);
        // After a timeout a request may be half sent; a new connection starts clean.
        let broken = matches!(
            result,
            Err(HostError::NotAnswering | HostError::Unavailable(_))
        );
        if !broken {
            *link = Some(open);
        }
        result
    }

    /// The same for a window that has to be attached.
    fn on_attached<T>(
        &self,
        window: WindowId,
        work: impl FnOnce(&Link, Window, &mut Attached) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        let id = x_id(window)?;
        self.call(|link, hosted| match hosted.get_mut(&id) {
            Some(attached) => work(link, id, attached),
            None => Err(HostError::Failed("the window is not attached".to_owned())),
        })
    }
}

fn x_id(window: WindowId) -> Result<Window, HostError> {
    Window::try_from(window)
        .ok()
        .filter(|id| *id != 0)
        .ok_or(HostError::Gone)
}

impl Attached {
    fn cut(&self, link: &Link, id: Window, look: &Look) -> Result<(), HostError> {
        match self.clip {
            Some(clip) => link.cut(id, self.part(clip, look)),
            None => Ok(()),
        }
    }

    fn part(&self, clip: PhysicalRect, look: &Look) -> Option<PhysicalRect> {
        client_clip(clip, look.margins, (look.client.width, look.client.height))
    }

    /// Moves, sizes and clips the window; the result is the frame it was asked for.
    fn put(
        &mut self,
        link: &Link,
        id: Window,
        window: PhysicalRect,
        clip: PhysicalRect,
    ) -> Result<PhysicalRect, HostError> {
        let main = link.look(self.main)?.info.frame;
        let target = to_screen(window, (main.x, main.y));
        let mut look = link.look(id)?;
        let a = &link.atoms;
        let sides = (
            a._NET_WM_STATE_MAXIMIZED_HORZ,
            a._NET_WM_STATE_MAXIMIZED_VERT,
        );
        let zoomed = |look: &Look| look.states.iter().any(|s| *s == sides.0 || *s == sides.1);
        if zoomed(&look) {
            link.set_states(id, false, sides)?;
            link.wait(STATE_WAIT, || {
                look = link.look(id)?;
                Ok(!zoomed(&look))
            })?;
        }
        let client = client_of(target, look.margins);
        let part = client_clip(clip, look.margins, (client.width, client.height));
        if !self.bare && cuts_title(window, clip, look.net) {
            self.bare = true;
            let hints = undecorated(self.before.hints.as_deref());
            link.set_numbers(id, a._MOTIF_WM_HINTS, &hints)?;
            let height = look.net.top;
            link.wait(STATE_WAIT, || {
                look = link.look(id)?;
                Ok(look.net.top != height)
            })?;
        }
        // What shows stays the same part of the client, whatever became of the title bar.
        self.clip = Some(match part {
            Some(part) => to_screen(part, (look.margins.left, look.margins.top)),
            None => PhysicalRect {
                width: 0,
                height: 0,
                ..clip
            },
        });
        link.move_client(id, client, &look)?;
        link.cut(id, part)?;
        self.seen.asked = Some(frame_of(client, look.margins));
        self.asked_at = Some(Instant::now());
        Ok(window)
    }

    /// Tells a drag by the user, and repairs what others changed about the window.
    fn follow(&mut self, link: &Link, id: Window, look: &mut Look) -> Result<(), HostError> {
        let info = &mut look.info;
        self.seen.since_asked = self.asked_at.map(|at| at.elapsed());
        let still = info.minimized || info.maximized || info.fullscreen;
        info.moving = !still
            && self.seen.suspicious(info.frame)
            && self.seen.drags(info.frame, link.button_held()?);
        self.seen.moving = info.moving;
        self.seen.last = info.frame;
        if self.leaving || self.repaired_at.elapsed() < REPAIR || info.minimized {
            return Ok(());
        }
        self.repaired_at = Instant::now();
        // Toolkits set the input shape again whenever their window changes size.
        if let Some(clip) = self.clip {
            if !link.is_cut(id, self.part(clip, look))? {
                self.cut(link, id, look)?;
            }
        }
        let name = link.atoms._NET_WM_DESKTOP;
        let (own, main) = (link.numbers(id, name)?, link.numbers(self.main, name)?);
        if let (Some([own]), Some([main])) = (own.as_deref(), main.as_deref()) {
            if own != main {
                link.tell_wm(id, name, [*main, 2, 0, 0, 0])?;
            }
        }
        Ok(())
    }

    /// Removes everything that was put on the window; its place and state are left as they are.
    fn strip(&self, link: &Link, id: Window) -> Result<(), HostError> {
        self.before.strip(link, id, self.bare)
    }

    fn give_back(&self, link: &Link, id: Window, saved: PhysicalRect) -> Result<(), HostError> {
        self.before.give_back(link, id, saved, self.bare)
    }
}

impl Before {
    /// Removes everything that was put on the window; its place and state are left as they are.
    fn strip(&self, link: &Link, id: Window, bare: bool) -> Result<(), HostError> {
        link.set_shapes(id, &self.shapes)?;
        if bare {
            let hints = redecorated(self.hints.as_deref());
            link.set_numbers(id, link.atoms._MOTIF_WM_HINTS, &hints)?;
        }
        Ok(())
    }

    fn give_back(
        &self,
        link: &Link,
        id: Window,
        saved: PhysicalRect,
        bare: bool,
    ) -> Result<(), HostError> {
        self.strip(link, id, bare)?;
        let a = &link.atoms;
        let full = (a._NET_WM_STATE_FULLSCREEN, 0);
        let sides = (
            a._NET_WM_STATE_MAXIMIZED_HORZ,
            a._NET_WM_STATE_MAXIMIZED_VERT,
        );
        let mut look = link.look(id)?;
        if bare && look.mapped {
            // The frame is drawn a moment later, and moves the window once more.
            link.wait(STATE_WAIT, || {
                look = link.look(id)?;
                Ok(look.net.top > 0)
            })?;
        }
        if look.info.fullscreen && !self.fullscreen {
            link.set_states(id, false, full)?;
        }
        if look.info.maximized && !self.maximized {
            link.set_states(id, false, sides)?;
        }
        // The title bar comes back with the hints, so the old margins count again.
        let client = client_of(saved, self.margins);
        link.move_client(id, client, &look)?;
        if look.info.minimized || !look.mapped {
            link.unminimize(id)?;
        }
        if self.maximized && !look.info.maximized {
            link.set_states(id, true, sides)?;
        }
        if self.fullscreen && !look.info.fullscreen {
            link.set_states(id, true, full)?;
        }
        Ok(())
    }
}

/// A window that goes away while a call is busy with it is not an error of that call.
fn unless_gone(result: Result<(), HostError>) -> Result<(), HostError> {
    match result {
        Err(HostError::Gone) => Ok(()),
        other => other,
    }
}

fn list(link: &Link, hosted: &mut Hosted) -> Result<Vec<WindowInfo>, HostError> {
    // Nothing is read from events, but they must not pile up.
    while link.conn.poll_for_event()?.is_some() {}
    let mut ids = link.stacking()?;
    let managed = ids.len();
    ids.extend(
        hosted
            .keys()
            .filter(|id| !ids.contains(id))
            .copied()
            .collect::<Vec<_>>(),
    );
    let looks = link.look_all(&ids)?;
    link.forget_sandboxes_except(&ids);
    let mut windows = Vec::with_capacity(ids.len());
    for (at, (id, look)) in ids.into_iter().zip(looks).enumerate() {
        let Some(mut look) = look else {
            // The server gives the ids of dead windows to new ones.
            hosted.remove(&id);
            continue;
        };
        if let Some(attached) = hosted.get_mut(&id) {
            // A window manager that starts again has an empty list for a moment. A window its
            // program withdrew is no longer hosted, and may come back as an ordinary one.
            if at >= managed && !look.mapped && look.wm_state != Some(ICONIC) {
                unless_gone(attached.strip(link, id))?;
                hosted.remove(&id);
                continue;
            }
            match attached.follow(link, id, &mut look) {
                Ok(()) | Err(HostError::Failed(_)) => {}
                Err(HostError::Gone) => {
                    // Its own, or the main window's: the next list tells.
                }
                Err(e) => return Err(e),
            }
        }
        look.info.sandbox_id = link.sandbox_of(id, look.info.pid);
        windows.push(look.info);
    }
    Ok(windows)
}

impl LinuxHost for X11Host {
    fn profile(&self) -> HostProfile {
        HostProfile {
            follow: Follow::Poll,
            units: Units::Device,
        }
    }

    fn list(&self) -> Result<Vec<WindowInfo>, HostError> {
        self.call(list)
    }

    fn attach(&self, window: WindowId, main: WindowId) -> Result<PhysicalRect, HostError> {
        let (id, main) = (x_id(window)?, x_id(main)?);
        self.call(|link, hosted| {
            let look = link.look(id)?;
            if let Some(attached) = hosted.get_mut(&id) {
                (attached.main, attached.leaving) = (main, false);
                return Ok(attached.before.frame);
            }
            let frame = look.info.frame;
            let before = Before {
                frame,
                margins: look.margins,
                maximized: look.info.maximized,
                fullscreen: look.info.fullscreen,
                shapes: link.shapes(id, &look)?,
                hints: link.numbers(id, link.atoms._MOTIF_WM_HINTS)?,
            };
            let attached = Attached {
                main,
                before,
                clip: None,
                bare: false,
                seen: Seen {
                    moving: false,
                    last: frame,
                    asked: None,
                    since_asked: None,
                },
                asked_at: None,
                repaired_at: Instant::now(),
                leaving: false,
            };
            hosted.insert(id, attached);
            Ok(frame)
        })
    }

    fn place(&self, window: WindowId, placement: &Placement) -> Result<PhysicalRect, HostError> {
        self.on_attached(window, |link, id, attached| {
            if let Placement::At { window, clip } = *placement {
                return attached.put(link, id, window, clip);
            }
            let look = link.look(id)?;
            if let Placement::Clip(clip) = *placement {
                attached.clip = Some(clip);
                attached.cut(link, id, &look)?;
            } else {
                attached.clip = None;
                link.set_shapes(id, &attached.before.shapes)?;
            }
            let main = link.look(attached.main)?.info.frame;
            Ok(to_screen(look.info.frame, (-main.x, -main.y)))
        })
    }

    fn visible(&self, window: WindowId, visible: bool) -> Result<(), HostError> {
        self.on_attached(window, |link, id, _| {
            let look = link.look(id)?;
            match (visible, look.mapped && !look.info.minimized) {
                (true, false) => link.unminimize(id),
                (false, true) => link.minimize(id),
                _ => Ok(()),
            }
        })
    }

    fn capture(&self, window: WindowId) -> Result<Frame, HostError> {
        self.on_attached(window, |link, id, _| link.picture(id))
    }

    fn close(&self, window: WindowId) -> Result<(), HostError> {
        self.on_attached(window, |link, id, _| link.ask_to_close(id))
    }

    fn release(&self, window: WindowId, saved: PhysicalRect) -> Result<(), HostError> {
        let Ok(id) = x_id(window) else {
            return Ok(());
        };
        let end = Instant::now() + CALL;
        // Before the server is asked: a try that fails must not be undone by the next `list`.
        if let Some(attached) = self.lock(end)?.attached.get_mut(&id) {
            (attached.clip, attached.leaving) = (None, true);
        }
        self.call_until(end, |link, hosted| {
            let Some(attached) = hosted.get(&id) else {
                return Ok(());
            };
            unless_gone(attached.give_back(link, id, saved))?;
            hosted.remove(&id);
            Ok(())
        })
    }

    fn active(&self) -> Result<Option<WindowId>, HostError> {
        self.call(|link, _| Ok(link.active()?.map(|w| w as WindowId)))
    }

    fn restack(&self, window: WindowId, main: WindowId, action: ZAction) -> Result<(), HostError> {
        let main = x_id(main)?;
        self.on_attached(window, |link, id, _| match action {
            ZAction::Keep => Ok(()),
            ZAction::MainBelowApp => link.stack(main, id, false),
            ZAction::AppAboveMain { .. } => link.stack(id, main, true),
        })
    }

    fn rescue_state(&self, window: WindowId) -> Option<crate::app_panel_rescue::X11RescueState> {
        self.attached_rescue_state(window)
    }
}
