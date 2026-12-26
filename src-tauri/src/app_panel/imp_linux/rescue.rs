//! Crash rescue file and watchdog management for Linux sessions (X11 only).
use super::*;
use crate::app_panel_rescue::{RescueWindow, X11RescueState};
use std::collections::HashMap;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Default)]
struct KnownWindow {
    pid: u32,
    class: String,
    x11: Option<X11RescueState>,
}

/// Per-session rescue bookkeeping. Unused on GNOME Wayland, where the Shell extension already
/// gives windows back when yerminal's bus connection drops.
pub(super) struct Rescue {
    /// Last seen `(pid, class, x11)` per hosted, leaving or unreleased window.
    known: Mutex<HashMap<WindowId, KnownWindow>>,
    /// Windows whose give-back exhausted `MAX_TRIES` without confirming release or `Gone`: retries
    /// stop, but their rescue records stay until re-hosted, cleanly released on exit, or rescued.
    pub(super) unreleased: Mutex<Vec<(WindowId, PhysicalRect)>>,
    /// Set when an exit release timed out or failed: keep the rescue file for the watchdog.
    abandoned: AtomicBool,
    /// Spawns the watchdog process; tests replace it so they do not start the test binary.
    spawn: Box<dyn Fn(&Path) -> bool + Send + Sync>,
}

impl Rescue {
    pub(super) fn new() -> Rescue {
        Rescue {
            known: Mutex::new(HashMap::new()),
            unreleased: Mutex::new(Vec::new()),
            abandoned: AtomicBool::new(false),
            spawn: Box::new(spawn_watchdog),
        }
    }

    #[cfg(test)]
    pub(super) fn with_spawner(spawn: impl Fn(&Path) -> bool + Send + Sync + 'static) -> Rescue {
        Rescue {
            known: Mutex::new(HashMap::new()),
            unreleased: Mutex::new(Vec::new()),
            abandoned: AtomicBool::new(false),
            spawn: Box::new(spawn),
        }
    }
}

impl Session {
    /// Only polled hosts (X11) need a rescue file and watchdog; a following host (GNOME Shell
    /// extension) gives windows back on its own when yerminal disconnects.
    pub(super) fn needs_rescue(&self) -> bool {
        self.host.profile().follow == Follow::Poll
    }

    /// Remembers where the rescue file lives (no-op on GNOME).
    pub fn remember_rescue_dir(&self, dir: PathBuf) {
        if !self.needs_rescue() {
            return;
        }
        let mut panel = self.lock_panel();
        if panel.rescue_dir.is_none() {
            panel.rescue_dir = Some(dir);
        }
    }

    pub(super) fn rescue_path(&self, panel: &Panel) -> Option<PathBuf> {
        if !self.needs_rescue() {
            return None;
        }
        panel
            .rescue_dir
            .as_ref()
            .map(|dir| dir.join(app_panel_rescue::rescue_file_name(std::process::id())))
    }

    /// Keeps a window in the rescue file after `give_back` gave up retrying on it.
    pub(super) fn remember_unreleased(&self, window: WindowId, saved: PhysicalRect) {
        if !self.needs_rescue() {
            return;
        }
        let mut unreleased = self
            .rescue
            .unreleased
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if !unreleased.iter().any(|(id, _)| *id == window) {
            unreleased.push((window, saved));
        }
    }

    /// Drops a window from `unreleased` when it is taken over again.
    pub(super) fn forget_unreleased(&self, window: WindowId) {
        self.rescue
            .unreleased
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .retain(|(id, _)| *id != window);
    }

    /// Drains `leaving` and `unreleased` without blocking (for `release_all`). Returns false if
    /// either lock could not be taken (panic hook), so the rescue file is kept.
    pub(super) fn drain_pending_for_exit(
        &self,
        drained: &mut Vec<(WindowId, PhysicalRect)>,
    ) -> bool {
        let leaving_ok = match self.leaving.try_lock() {
            Ok(mut leaving) => {
                drained.extend(leaving.drain(..).map(|l| (l.window, l.saved)));
                true
            }
            Err(_) => false,
        };
        let unreleased_ok = match self.rescue.unreleased.try_lock() {
            Ok(mut unreleased) => {
                for (window, saved) in unreleased.drain(..) {
                    if !drained.iter().any(|(id, _)| *id == window) {
                        drained.push((window, saved));
                    }
                }
                true
            }
            Err(_) => false,
        };
        leaving_ok && unreleased_ok
    }

    /// Writes the rescue file when its contents changed, starts the watchdog once, and deletes
    /// the file when no hosted, leaving or unreleased windows remain. `stripping` names a window
    /// whose WM decorations are about to be removed on this pass. Called under `DRIVER`.
    pub(super) fn sync_rescue(
        &self,
        i: &Inputs,
        d: &mut Driver,
        windows: &[WindowInfo],
        stripping: Option<WindowId>,
    ) {
        if !self.needs_rescue() {
            return;
        }
        let Some(dir) = i.rescue_dir.as_ref() else {
            return;
        };
        let path = dir.join(app_panel_rescue::rescue_file_name(std::process::id()));
        let leaving: Vec<(WindowId, PhysicalRect)> = self
            .lock_leaving()
            .iter()
            .map(|l| (l.window, l.saved))
            .collect();
        let unreleased: Vec<(WindowId, PhysicalRect)> = self
            .rescue
            .unreleased
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        if i.entries.is_empty() && leaving.is_empty() && unreleased.is_empty() {
            self.rescue
                .known
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clear();
            if d.rescue_last.take().is_some() {
                let _ = std::fs::remove_file(&path);
            }
            return;
        }
        let tracked = |id: WindowId| {
            i.entries.iter().any(|e| e.hwnd == id)
                || leaving.iter().any(|(w, _)| *w == id)
                || unreleased.iter().any(|(w, _)| *w == id)
        };
        let mut known = self.rescue.known.lock().unwrap_or_else(|p| p.into_inner());
        for w in windows {
            if tracked(w.id) {
                let entry = known.entry(w.id).or_default();
                entry.pid = w.pid;
                entry.class = w.class.clone();
            }
        }
        let all_ids: Vec<WindowId> = i
            .entries
            .iter()
            .map(|e| e.hwnd)
            .chain(leaving.iter().map(|(w, _)| *w))
            .chain(unreleased.iter().map(|(w, _)| *w))
            .collect();
        for id in all_ids {
            if let Some(x11) = self.host.rescue_state(id) {
                known.entry(id).or_default().x11 = Some(x11);
            }
        }
        known.retain(|id, _| tracked(*id));
        let mut records: Vec<RescueWindow> = i
            .entries
            .iter()
            .map(|e| {
                let mut info = known.get(&e.hwnd).cloned().unwrap_or_default();
                if stripping == Some(e.hwnd) {
                    if let Some(x11) = info.x11.as_mut() {
                        x11.bare = true;
                    }
                }
                RescueWindow {
                    hwnd: e.hwnd,
                    pid: info.pid,
                    class: info.class,
                    x: e.saved.x,
                    y: e.saved.y,
                    width: e.saved.width,
                    height: e.saved.height,
                    backdrop: None,
                    hidden: !(d.applied.visible && d.applied.hwnd == Some(e.hwnd)),
                    x11: info.x11,
                }
            })
            .collect();
        for (hwnd, saved) in leaving.into_iter().chain(unreleased) {
            if records.iter().any(|w| w.hwnd == hwnd) {
                continue;
            }
            let info = known.get(&hwnd).cloned().unwrap_or_default();
            records.push(RescueWindow {
                hwnd,
                pid: info.pid,
                class: info.class,
                x: saved.x,
                y: saved.y,
                width: saved.width,
                height: saved.height,
                backdrop: None,
                hidden: true,
                x11: info.x11,
            });
        }
        drop(known);
        let file = RescueFile {
            owner_pid: std::process::id(),
            owner_started: app_panel_rescue::own_start_time(),
            windows: records,
        };
        if d.rescue_last.as_ref() == Some(&file) {
            return;
        }
        if app_panel_rescue::write_atomic(&path, &file).is_ok() {
            d.rescue_last = Some(file);
            if !d.watchdog {
                d.watchdog = (self.rescue.spawn)(&path);
            }
        }
    }

    /// Removes the rescue file after `release_all` only when every window was given back and no
    /// earlier release was abandoned.
    pub(super) fn finish_rescue_on_exit(&self, path: Option<PathBuf>, finished: bool) {
        if !self.needs_rescue() {
            return;
        }
        let abandoned_before = if finished {
            self.rescue.abandoned.load(Ordering::SeqCst)
        } else {
            self.rescue.abandoned.swap(true, Ordering::SeqCst)
        };
        if rescue_file_may_go(finished, abandoned_before) {
            if let Some(path) = path {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// Starts a detached child in its own session and process group, with null stdio, and reaps the
/// intermediate fork immediately so the grandchild cannot be left as a zombie.
pub(super) fn spawn_detached(cmd: &mut Command) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: only async-signal-safe libc calls (`setsid`, `fork`, `_exit`) run between fork and
    // exec. Child 1 exits immediately and is reaped below; the grandchild is adopted by init.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            match libc::fork() {
                -1 => Err(std::io::Error::last_os_error()),
                0 => Ok(()),
                _ => libc::_exit(0),
            }
        });
    }
    let mut child = cmd.spawn()?;
    let _ = child.wait();
    Ok(())
}

/// Same executable in watchdog mode: no window, no Tauri, only waits for this process to end.
fn spawn_watchdog(path: &Path) -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let mut cmd = Command::new(exe);
    cmd.arg(app_panel_rescue::WATCHDOG_FLAG)
        .arg(std::process::id().to_string())
        .arg(path);
    spawn_detached(&mut cmd).is_ok()
}
