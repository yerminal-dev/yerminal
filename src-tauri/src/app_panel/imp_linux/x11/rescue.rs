//! Window restore and crash rescue for hosted X11 windows.
use super::*;
use crate::app_panel_rescue::{matches_x11_window, RescueWindow, X11RescueState};

impl Before {
    /// Removes everything that was put on the window; its place and state are left as they are.
    pub(super) fn strip(&self, link: &Link, id: Window, bare: bool) -> Result<(), HostError> {
        link.set_shapes(id, &self.shapes)?;
        if bare {
            let hints = redecorated(self.hints.as_deref());
            link.set_numbers(id, link.atoms._MOTIF_WM_HINTS, &hints)?;
        }
        Ok(())
    }

    pub(super) fn give_back(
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

impl X11Host {
    /// Snapshot of the pre-hosting state for an attached window, without touching the X server.
    pub(super) fn attached_rescue_state(&self, window: WindowId) -> Option<X11RescueState> {
        let id = x_id(window).ok()?;
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let attached = state.attached.get(&id)?;
        let m = attached.before.margins;
        Some(X11RescueState {
            margins: [m.left, m.top, m.right, m.bottom],
            maximized: attached.before.maximized,
            fullscreen: attached.before.fullscreen,
            bare: attached.bare,
            motif_hints: attached.before.hints.clone(),
        })
    }

    /// True when `placement` will strip this window's WM title bar (or it was already stripped).
    pub(super) fn will_strip(&self, window: WindowId, placement: &Placement) -> bool {
        let Placement::At {
            window: target,
            clip,
        } = *placement
        else {
            return false;
        };
        let Ok(id) = x_id(window) else {
            return false;
        };
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let Some(attached) = state.attached.get(&id) else {
            return false;
        };
        attached.bare || cuts_title(target, clip, attached.last_net)
    }

    /// Gives a rescued window back when it still exists and still belongs to the recorded process
    /// (and class, when recorded). True when the window was rescued.
    pub(crate) fn rescue(&self, record: &RescueWindow) -> Result<bool, HostError> {
        let Ok(id) = x_id(record.hwnd) else {
            return Ok(false);
        };
        self.call(|link, _| {
            let look = match link.look(id) {
                Ok(look) => look,
                Err(HostError::Gone) => return Ok(false),
                Err(e) => return Err(e),
            };
            if !matches_x11_window(record, look.info.pid, &look.info.class) {
                return Ok(false);
            }
            let saved = PhysicalRect {
                x: record.x,
                y: record.y,
                width: record.width,
                height: record.height,
            };
            // Custom XShape masks can have hundreds of rectangles per kind, so rescue resets the
            // window to unclipped instead of storing arbitrary shapes in the rescue file.
            let (before, bare) = match &record.x11 {
                Some(x11) => (
                    Before {
                        frame: saved,
                        margins: Insets {
                            left: x11.margins[0],
                            top: x11.margins[1],
                            right: x11.margins[2],
                            bottom: x11.margins[3],
                        },
                        maximized: x11.maximized,
                        fullscreen: x11.fullscreen,
                        shapes: [None, None],
                        hints: x11.motif_hints.clone(),
                    },
                    x11.bare,
                ),
                None => (
                    Before {
                        frame: saved,
                        margins: look.margins,
                        maximized: false,
                        fullscreen: false,
                        shapes: [None, None],
                        hints: None,
                    },
                    false,
                ),
            };
            unless_gone(before.give_back(link, id, saved, bare))?;
            Ok(true)
        })
    }
}

/// Rescues one X11 window on the current `DISPLAY` (errors are ignored: the server or window may
/// already be gone).
pub(crate) fn rescue_window(record: &RescueWindow) {
    let _ = X11Host::new().rescue(record);
}
