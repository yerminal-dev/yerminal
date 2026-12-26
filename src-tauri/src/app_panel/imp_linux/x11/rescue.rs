//! Crash rescue for hosted X11 windows (called from the watchdog and at startup).
use super::*;
use crate::app_panel_rescue::{matches_x11_window, RescueWindow};

impl X11Host {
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
            let before = Before {
                frame: saved,
                margins: look.margins,
                maximized: false,
                fullscreen: false,
                shapes: [None, None],
                hints: None,
            };
            unless_gone(before.give_back(link, id, saved, false))?;
            Ok(true)
        })
    }
}

/// Rescues one X11 window on the current `DISPLAY` (errors are ignored: the server or window may
/// already be gone).
pub(crate) fn rescue_window(record: &RescueWindow) {
    let _ = X11Host::new().rescue(record);
}
