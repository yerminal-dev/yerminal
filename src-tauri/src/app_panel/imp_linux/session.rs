use super::giveback::{Leaving, RETRY_EVERY};
use super::*;
use std::sync::atomic::AtomicIsize;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// How long a window gets to close by itself before it is given back instead.
const CLOSE_WAIT: Duration = Duration::from_secs(2);
/// How long the exit path waits for a lock or for the desktop; after that yerminal exits anyway.
const EXIT_WAIT: Duration = Duration::from_millis(2000);
/// The same for the panic hook.
const PANIC_WAIT: Duration = Duration::from_millis(200);
/// How often the event loop of a `Follow::Host` backend looks whether a placement has settled
/// (one atomic read, no call to the desktop while it has).
const SETTLE_TICK: Duration = Duration::from_millis(250);

/// Where yerminal's window and the dock box are, as the page and Tauri report them.
#[derive(Debug, Clone)]
pub struct View {
    /// Title of the main window: tells it from yerminal's other windows.
    pub title: String,
    pub scale: f64,
    /// Relative to the main window's client area, in device pixels.
    pub dock: PhysicalRect,
}

/// What the follow thread reports to the page and to the preferences.
pub struct Hooks {
    /// Hosted windows went away on their own.
    pub changed: Box<dyn Fn(PanelState) + Send>,
    /// The user moved the free windows of these tabs.
    pub moved: Box<dyn Fn(Vec<String>) + Send>,
}

pub struct OpenRequest<'a> {
    pub id: &'a str,
    pub custom: bool,
    pub mode: app_panel_apps::WindowMode,
    /// Stored free rectangle; None starts locked.
    pub free: Option<PhysicalRect>,
}

/// The app panel on Linux: the shared bookkeeping and follow plan on top of one `LinuxHost`. The
/// lock rules are those of `Panel` (never `PANEL` across a host call; `DRIVER` before `PANEL`).
pub struct Session {
    pub(super) host: Arc<dyn LinuxHost>,
    pub(super) panel: &'static Mutex<Panel>,
    pub(super) driver: &'static Mutex<Driver>,
    /// The window whose last placement was not compared with what it made of it yet (0: none).
    /// Written under the driver lock only.
    pub(super) unconfirmed: AtomicIsize,
    /// Held for the whole of an open: two launches at once would see each other's new window.
    open_lock: Mutex<()>,
    /// Windows of closed tabs that were not given back yet (see `giveback`).
    pub(super) leaving: Mutex<Vec<Leaving>>,
    /// Held while a window is taken over or given back: a late retry must not hit a new tab.
    pub(super) changing_hands: Mutex<()>,
    pub(super) rescue: rescue::Rescue,
    pub(super) close_wait: Duration,
    pub(super) retry_every: Duration,
}

impl Session {
    pub fn new(
        host: Arc<dyn LinuxHost>,
        panel: &'static Mutex<Panel>,
        driver: &'static Mutex<Driver>,
    ) -> Self {
        Session {
            host,
            panel,
            driver,
            unconfirmed: AtomicIsize::new(0),
            open_lock: Mutex::new(()),
            leaving: Mutex::new(Vec::new()),
            changing_hands: Mutex::new(()),
            rescue: rescue::Rescue::new(),
            close_wait: CLOSE_WAIT,
            retry_every: RETRY_EVERY,
        }
    }

    pub(super) fn lock_panel(&self) -> std::sync::MutexGuard<'static, Panel> {
        self.panel.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn registry_state(&self) -> PanelState {
        self.lock_panel().registry.state()
    }

    /// Hosts the window `obtain` returns as a new tab, or activates the tab when it is open.
    pub fn open_with(
        self: &Arc<Self>,
        request: OpenRequest,
        view: View,
        hooks: Hooks,
        obtain: impl FnOnce(&dyn LinuxHost) -> Result<WindowId, String>,
    ) -> Result<PanelState, String> {
        let _one_at_a_time = self.open_lock.lock().unwrap_or_else(|p| p.into_inner());
        let main = self.find_main(&view.title)?;
        let known = {
            let mut panel = self.lock_panel();
            set_view(&mut panel, Some(main), &view);
            panel.registry.activate(request.id)
        };
        if known {
            self.apply_now();
            return Ok(self.registry_state());
        }
        let window = obtain(self.host.as_ref())?;
        let frame = self.take_over(window, main).map_err(|e| e.to_string())?;
        let added = {
            let mut panel = self.lock_panel();
            panel.shown = true;
            panel.registry.add(Entry {
                id: request.id.to_owned(),
                hwnd: window,
                saved: Saved {
                    x: frame.x,
                    y: frame.y,
                    width: frame.width,
                    height: frame.height,
                },
                custom: request.custom,
                mode: request.mode,
                free: request.free,
            })
        };
        if !added {
            self.give_back_new(window, frame);
            return Err("This app is already open".to_owned());
        }
        if let Err(e) = self.ensure_follower(hooks) {
            self.lock_panel().registry.remove(request.id);
            self.give_back_new(window, frame);
            return Err(e.to_string());
        }
        self.apply_now();
        Ok(self.registry_state())
    }

    pub fn activate(&self, id: &str, view: View) -> Result<PanelState, String> {
        let main = self.find_main(&view.title)?;
        self.prune();
        {
            let mut panel = self.lock_panel();
            panel.registry.activate(id);
            panel.restore = true;
            set_view(&mut panel, Some(main), &view);
        }
        self.apply_now();
        Ok(self.registry_state())
    }

    pub fn set_mode(&self, id: &str, free: bool, view: View) -> Result<PanelState, String> {
        {
            let mut panel = self.lock_panel();
            set_view(&mut panel, None, &view);
            let entry = panel
                .registry
                .entries()
                .iter()
                .find(|e| e.id == id)
                .cloned()
                .ok_or("This app is not open")?;
            let next = match (free, entry.free) {
                (false, _) => None,
                (true, Some(kept)) => Some(kept),
                // Locked -> free: the window keeps the rectangle it has now (clamped into the dock).
                (true, None) => {
                    let applied = panel.applied;
                    let shown = applied.visible && applied.hwnd == Some(entry.hwnd);
                    let placed = applied.placed.zip(applied.rect).filter(|_| shown);
                    Some(match placed {
                        Some((placed, dock)) => start_free_rect(Some(placed.outer), dock),
                        None => start_free_rect(None, view.dock),
                    })
                }
            };
            panel.registry.set_free(id, next);
            panel.free_dirty.retain(|d| d != id);
            panel.replace = true;
        }
        self.apply_now();
        Ok(self.registry_state())
    }

    pub fn place(&self, view: View, seq: u64) {
        {
            let mut panel = self.lock_panel();
            if !accept_place_seq(&mut panel.place_seq, seq) {
                return;
            }
            set_view(&mut panel, None, &view);
        }
        self.apply_now();
    }

    /// Asks one hosted window to close. Its process is not touched.
    pub fn close(&self, id: &str, view: View) -> PanelState {
        let removed = {
            let mut panel = self.lock_panel();
            let removed: Vec<Entry> = panel.registry.remove(id).into_iter().collect();
            self.leave(&removed);
            removed
        };
        self.close_entries(&removed);
        set_view(&mut self.lock_panel(), None, &view);
        self.apply_now();
        self.registry_state()
    }

    pub fn close_all(&self) -> PanelState {
        let entries = {
            let mut panel = self.lock_panel();
            let entries = panel.registry.drain();
            self.leave(&entries);
            entries
        };
        self.close_entries(&entries);
        self.apply_now();
        self.registry_state()
    }

    /// Called with the panel locked, together with the removal of the tabs: the follow thread must
    /// not end in between.
    fn leave(&self, entries: &[Entry]) {
        let leaving = |e: &Entry| Leaving::new(e.hwnd, restore_geometry(&e.saved));
        self.lock_leaving().extend(entries.iter().map(leaving));
    }

    /// Asks each window to close, waits once (shared limit) and gives back the ones still open
    /// (the page vetoed it, e.g. an unload prompt). Nothing is killed.
    fn close_entries(&self, entries: &[Entry]) {
        for entry in entries {
            let _ = self.host.close(entry.hwnd);
        }
        let deadline = Instant::now() + self.close_wait;
        let any_open = || match self.host.list() {
            Ok(windows) => entries.iter().any(|e| find(&windows, e.hwnd).is_some()),
            Err(_) => true,
        };
        while !entries.is_empty() && any_open() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        for entry in entries {
            self.give_back(entry.hwnd);
        }
    }

    pub fn set_visible(&self, visible: bool, seq: u64) {
        {
            let mut panel = self.lock_panel();
            let panel = &mut *panel;
            if !accept_visible(&mut panel.shown, &mut panel.visible_seq, visible, seq) {
                return;
            }
        }
        self.apply_now();
    }

    /// The visible part of the active hosted window as a raw frame for the page.
    pub fn snapshot(&self) -> Result<Vec<u8>, String> {
        let (window, placed, dock) = {
            let panel = self.lock_panel();
            let applied = panel.applied;
            match (applied.hwnd, applied.placed, applied.rect) {
                (Some(window), Some(placed), Some(dock))
                    if applied.visible && !applied.suspended =>
                {
                    (window, placed, dock)
                }
                _ => return Err("No visible hosted window to capture".to_owned()),
            }
        };
        let frame = self.host.capture(window).map_err(|e| e.to_string())?;
        let (w, h, mut pixels) = crop_bgra(&frame.pixels, frame.width, frame.height, placed.clip)
            .ok_or("Nothing to capture")?;
        if looks_blank(&pixels) {
            return Err("Capture was blank".to_owned());
        }
        for px in pixels.chunks_exact_mut(4) {
            px[3] = 255;
        }
        let offset = snapshot_offset(placed.outer, placed.clip, dock);
        Ok(snapshot_bytes(w as u32, h as u32, offset, &pixels))
    }

    pub fn state(&self) -> PanelState {
        self.prune();
        self.registry_state()
    }

    /// The mode of an open tab right now (None: not open).
    pub fn current_mode(&self, id: &str) -> Option<Option<app_panel_apps::FreeRect>> {
        self.lock_panel()
            .registry
            .entries()
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.free.map(Into::into))
    }

    /// Gives every window back (exit, main window destroyed; `non_blocking`: the panic hook, where
    /// this thread may hold either lock). The host calls are bounded, never an endless exit.
    pub fn release_all(&self, non_blocking: bool) {
        let (lock_limit, limit) = if non_blocking {
            (Duration::ZERO, PANIC_WAIT)
        } else {
            (EXIT_WAIT, EXIT_WAIT)
        };
        // Keeps a pass from placing a window again while it is given back.
        let mut driver = try_lock_for(self.driver, lock_limit);
        let Some(mut panel) = try_lock_for(self.panel, lock_limit) else {
            return;
        };
        panel.applied = Applied::default();
        let rescue_path = self.rescue_path(&panel);
        let entries = panel.registry.drain();
        drop(panel);
        let mut drained: Vec<(WindowId, PhysicalRect)> = entries
            .iter()
            .map(|e| (e.hwnd, restore_geometry(&e.saved)))
            .collect();
        // Held for bookkeeping only, so never busy for long; the panic hook may hold it itself.
        let leaving_drained = match self.leaving.try_lock() {
            Ok(mut leaving) => {
                drained.extend(leaving.drain(..).map(|l| (l.window, l.saved)));
                true
            }
            Err(_) => false,
        };
        if let Some(d) = driver.as_mut() {
            d.applied = Applied::default();
            d.rescue_last = None;
        }
        let released = if drained.is_empty() {
            true
        } else {
            let host = Arc::clone(&self.host);
            run_bounded(limit, move || {
                let mut ok = true;
                for (window, saved) in drained {
                    if !matches!(host.release(window, saved), Ok(()) | Err(HostError::Gone)) {
                        ok = false;
                    }
                }
                ok
            })
            .unwrap_or(false)
        };
        self.finish_rescue_on_exit(rescue_path, leaving_drained && released);
    }

    /// Yerminal's own main window: the one known already while it exists, else the ordinary window
    /// of this process with the main window's title, else any ordinary one.
    fn find_main(&self, title: &str) -> Result<WindowId, String> {
        let windows = self.host.list().map_err(|e| e.to_string())?;
        let known = self.lock_panel().main;
        if known != 0 && find(&windows, known).is_some() {
            return Ok(known);
        }
        let own = std::process::id();
        let mut mine = windows.iter().filter(|w| w.pid == own && w.normal);
        let first = mine.clone().next();
        mine.find(|w| w.title == title)
            .or(first)
            .map(|w| w.id)
            .ok_or_else(|| "Main window not found".to_owned())
    }

    /// Drops the tabs whose window is gone. True when there were any.
    pub(super) fn prune(&self) -> bool {
        if self.lock_panel().registry.entries().is_empty() {
            return false;
        }
        // Windows opened after the list was taken must not look gone.
        let hosted = self.lock_panel().registry.hwnds();
        let Ok(windows) = self.host.list() else {
            return false;
        };
        let alive = |w: isize| !hosted.contains(&w) || find(&windows, w).is_some();
        !self.lock_panel().registry.prune(alive).is_empty()
    }

    /// Starts the thread that keeps the hosted windows in line (once, see `Follow`).
    fn ensure_follower(self: &Arc<Self>, hooks: Hooks) -> Result<(), HostError> {
        if std::mem::replace(&mut self.lock_panel().following, true) {
            return Ok(());
        }
        let session = Arc::clone(self);
        match self.host.profile().follow {
            Follow::Poll => {
                std::thread::spawn(move || session.poll_loop(&hooks));
            }
            Follow::Host => {
                let (tx, rx) = channel();
                if let Err(e) = self.host.subscribe(tx) {
                    self.lock_panel().following = false;
                    return Err(e);
                }
                std::thread::spawn(move || session.event_loop(&rx, &hooks));
            }
        }
        Ok(())
    }

    /// Light polling; it stops when the last hosted window is gone and given back.
    fn poll_loop(&self, hooks: &Hooks) {
        loop {
            std::thread::sleep(Duration::from_millis(FOLLOW_INTERVAL_MS));
            self.report_gone(hooks);
            self.retry_release();
            {
                let mut panel = self.lock_panel();
                if panel.registry.entries().is_empty() && self.lock_leaving().is_empty() {
                    panel.following = false;
                    drop(panel);
                    self.apply_now();
                    return;
                }
            }
            self.apply_now();
            self.report_moved(hooks);
        }
    }

    /// Waits for the host's events for as long as the host lives.
    fn event_loop(&self, events: &Receiver<HostEvent>, hooks: &Hooks) {
        loop {
            let mut lost = false;
            match events.recv_timeout(SETTLE_TICK) {
                // A burst of events is answered by one pass.
                Ok(first) => {
                    lost = std::iter::once(first)
                        .chain(events.try_iter())
                        .any(|e| e == HostEvent::Lost);
                }
                Err(RecvTimeoutError::Timeout) if !self.settle_due() && !self.release_due() => {
                    continue;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => lost = true,
            }
            if lost {
                return self.lose_host(hooks);
            }
            self.report_gone(hooks);
            self.retry_release();
            self.apply_now();
            self.report_moved(hooks);
        }
    }

    fn report_gone(&self, hooks: &Hooks) {
        if self.prune() {
            (hooks.changed)(self.registry_state());
        }
    }

    /// Hands over the rectangles free windows were moved to, outside both locks.
    fn report_moved(&self, hooks: &Hooks) {
        let ids = std::mem::take(&mut self.lock_panel().free_dirty);
        if !ids.is_empty() {
            (hooks.moved)(ids);
        }
    }

    /// The backend gave every window back and went away: no tab has a window any more.
    fn lose_host(&self, hooks: &Hooks) {
        let had_windows = {
            let mut panel = self.lock_panel();
            panel.following = false;
            self.lock_leaving().clear();
            !panel.registry.drain().is_empty()
        };
        self.forget_applied();
        if had_windows {
            (hooks.changed)(self.registry_state());
        }
    }
}

/// `main`: None keeps the window that is known already.
fn set_view(panel: &mut Panel, main: Option<WindowId>, view: &View) {
    panel.main = main.unwrap_or(panel.main);
    // The same box in device pixels is another one in desktop units.
    panel.replace |= panel.scale != view.scale;
    (panel.scale, panel.dock) = (view.scale, Some(view.dock));
}

pub(super) fn find(windows: &[WindowInfo], id: WindowId) -> Option<&WindowInfo> {
    windows.iter().find(|w| w.id == id)
}
