use super::*;
use std::time::{Duration, Instant};

/// A window in the shape the shared selection (`pick_new_window`, `pick_custom_window`) reads. The
/// style bits stand for what they mean there: an ordinary window is a framed one without an
/// owner, anything else a tool window. `exe` is empty when the process cannot be read.
pub fn as_top_window(window: &WindowInfo) -> TopWindow {
    TopWindow {
        hwnd: window.id,
        pid: window.pid,
        class: window.class.clone(),
        title: window.title.clone(),
        visible: window.visible && !window.minimized,
        has_owner: !window.normal,
        exe: exe_of(window.pid),
        style: if window.normal { WS_CAPTION } else { 0 },
        ex_style: if window.normal { 0 } else { WS_EX_TOOLWINDOW },
    }
}

fn exe_of(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    std::fs::read_link(format!("/proc/{pid}/exe"))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Asks `pick` for the window a launch caused until it finds one; None at `deadline`. The caller
/// lists the windows once before the launch, for the `before` of the shared selection. A list the
/// desktop did not give counts as "not there yet".
pub fn wait_for_window(
    host: &dyn LinuxHost,
    deadline: Instant,
    mut pick: impl FnMut(&[TopWindow]) -> Option<WindowId>,
) -> Option<WindowId> {
    loop {
        let windows = host.list().unwrap_or_default();
        let windows: Vec<TopWindow> = windows.iter().map(as_top_window).collect();
        if let Some(found) = pick(&windows) {
            return Some(found);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
