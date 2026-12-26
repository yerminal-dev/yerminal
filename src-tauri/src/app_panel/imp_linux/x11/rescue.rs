//! Crash rescue for hosted X11 windows (called from the watchdog and at startup).
use super::*;
use crate::app_panel_rescue::{matches_x11_window, RescueWindow, X11RescueState};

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
