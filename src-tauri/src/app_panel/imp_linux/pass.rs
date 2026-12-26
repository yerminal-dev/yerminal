use super::*;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// How long a window gets to answer a placement or a show before what it looks like counts. Until
/// then its size may be the old one, which must not be read as a window that refuses its size.
const SETTLE: Duration = Duration::from_millis(SHOW_SETTLE_MS);

/// Converts between the plan's rectangles (device pixels) and the host's (its units, relative to
/// the main window). The plan of a `Follow::Poll` host is in desktop coordinates, so a moved main
/// window changes the target; a `Follow::Host` backend follows by itself, so its plan is relative
/// to the main window and a move changes nothing.
struct Space {
    units: Units,
    scale: f64,
    origin: (i32, i32),
}

impl Space {
    fn new(profile: HostProfile, scale: f64, main: PhysicalRect) -> Space {
        let frame = to_device(main, profile.units, scale);
        Space {
            units: profile.units,
            scale,
            origin: match profile.follow {
                Follow::Poll => (frame.x, frame.y),
                Follow::Host => (0, 0),
            },
        }
    }

    /// `rect`: host units, relative to the main window's frame.
    fn to_plan(&self, rect: PhysicalRect) -> PhysicalRect {
        to_screen(to_device(rect, self.units, self.scale), self.origin)
    }

    fn to_host(&self, rect: PhysicalRect) -> PhysicalRect {
        let relative = moved(rect, -self.origin.0, -self.origin.1);
        host::to_host(relative, self.units, self.scale)
    }

    /// `clip` is relative to `window`; its edges are rounded where they are on the main window, so
    /// what shows ends exactly where the dock box does.
    fn clip_to_host(&self, window: PhysicalRect, clip: PhysicalRect) -> PhysicalRect {
        let shown = self.to_host(moved(clip, window.x, window.y));
        let window = self.to_host(window);
        moved(shown, -window.x, -window.y)
    }
}

/// What the hosted window itself brings into its placement.
struct Look {
    /// Its frame right now, in the plan's coordinates.
    outer: Option<PhysicalRect>,
    /// Height cut away above its page.
    band: i32,
}

fn moved(rect: PhysicalRect, dx: i32, dy: i32) -> PhysicalRect {
    to_screen(rect, (dx, dy))
}

impl Session {
    /// One pass over the screen, for the commands and the follow threads.
    pub(super) fn apply_now(&self) {
        run_pass_on(self.driver, self.panel, |i, d| self.execute(i, d));
    }

    pub(super) fn forget_applied(&self) {
        run_pass_on(self.driver, self.panel, |_, d| {
            d.applied = Applied::default();
            self.unconfirmed.store(0, Ordering::SeqCst);
        });
    }

    /// A placement waits to be compared with what the window made of it, and had its time.
    pub(super) fn settle_due(&self) -> bool {
        self.unconfirmed.load(Ordering::SeqCst) != 0
            && self
                .driver
                .try_lock()
                .is_ok_and(|d| !within(d.placed_at, SETTLE))
    }

    /// Brings the screen in line with the panel state (driver lock held, panel lock not).
    fn execute(&self, i: &Inputs, d: &mut Driver) {
        if i.entries.is_empty() {
            d.applied = Applied::default();
            d.fitted.clear();
            self.unconfirmed.store(0, Ordering::SeqCst);
            self.sync_rescue(i, d, &[], None);
            return;
        }
        let windows = self.host.list().unwrap_or_default();
        let Some(main) = find(&windows, i.main) else {
            // The desktop does not answer: nothing is touched, and what was asked for stays asked.
            let mut panel = self.lock_panel();
            requeue_restore(&mut panel.restore, i.restore);
            requeue_restore(&mut panel.replace, i.replace);
            drop(panel);
            self.sync_rescue(i, d, &windows, None);
            return;
        };
        let profile = self.host.profile();
        let space = Space::new(profile, i.scale, main.frame);
        let active = i.active;
        let info = active.and_then(|id| find(&windows, id));
        let entry = i.entries.iter().find(|e| Some(e.hwnd) == active);
        let free = entry.and_then(|e| e.free);
        let same = d.applied.hwnd == active;

        // A host that follows by itself leaves a window to the user while it is dragged, so a locked
        // one is put back when that ends; one that is polled is put back at once.
        let let_go_first = free.is_none() && profile.follow == Follow::Host;
        let moving = (free.is_some() || let_go_first) && info.is_some_and(|w| w.moving);
        let drag_ended = d.dragging.is_some() && d.dragging == active && !moving;
        d.dragging = active.filter(|_| moving);

        let outer = info.map(|w| space.to_plan(moved(w.frame, -main.frame.x, -main.frame.y)));
        let mut live = info.zip(outer).map(|(w, outer)| Live {
            outer,
            // Nobody but this session clips the window.
            clip: d.applied.placed.map(|p| p.clip),
            zoomed: w.maximized,
        });
        let restless = info.is_none_or(|w| w.fullscreen || w.minimized || w.moving);
        if !moving && !drag_ended {
            if same && within(d.placed_at, SETTLE) {
                live = None;
            } else if self.unconfirmed.swap(0, Ordering::SeqCst) == active.unwrap_or(0) && !restless
            {
                accept_answer(d, live, free.is_some());
            }
        } else if moving && let_go_first {
            // Where the user holds it is neither its answer nor a reason to place it again.
            live = None;
            self.unconfirmed.store(0, Ordering::SeqCst);
        }

        let screen = i.dock.map(|dock| to_screen(dock, space.origin));
        let wanted = Wanted {
            hwnd: active,
            shown: i.shown,
            // A following host minimizes and shows the window with the main window.
            main_minimized: profile.follow == Follow::Poll && main.minimized,
            screen,
            app_minimized: info.is_some_and(|w| w.minimized)
                && !(same && d.applied.visible && within(d.reshown_at, SETTLE)),
            fullscreen: info.is_some_and(|w| w.fullscreen),
            live,
            fitted: active.is_some_and(|id| d.fitted.contains(&id)),
            restore: i.restore,
            free,
            moving,
            drag_ended,
            // A size the user gave a locked window says nothing about its aspect ratio.
            settling: drag_ended,
        };
        let mut plan = plan_follow(&forget_for_replace(d.applied, i.replace), &wanted);

        // What a browser draws above its page changed (an infobar came or went): same box again.
        let band = info
            .filter(|_| entry.is_some_and(|e| e.hosting() == Hosting::Crop))
            .map_or(0, |w| band_of(w, profile.units, i.scale));
        let steady = same && d.applied.visible && !wanted.fullscreen && !wanted.app_minimized;
        if steady && !plan.hide && plan.place.is_none() && free.is_none() && band != d.band {
            plan.place = d.applied.rect;
            plan.fit = d.applied.fit;
        }
        // A placement that failed is tried again by the polling loop, but not on every tick.
        let failed_before = steady && d.applied.rect.is_none() && !i.replace;
        if profile.follow == Follow::Poll
            && failed_before
            && within(d.placed_at, Duration::from_millis(DRIFT_REPAIR_MIN_MS))
        {
            plan.place = None;
        }

        let look = Look { outer, band };
        let stripping = match (active, plan.place) {
            (Some(id), Some(dock)) if !plan.clip_only => {
                let (placement, _) = planned_placement(&plan, dock, &look, &space);
                self.host
                    .will_strip_decorations(id, &placement)
                    .then_some(id)
            }
            _ => None,
        };
        // Write the rescue file (including intent to strip decorations) and start the watchdog
        // before touching any window on screen.
        self.sync_rescue(i, d, &windows, stripping);
        self.carry_out(i, d, &plan, &wanted, &space, &look);
        let on_box = d.applied.visible && !wanted.fullscreen && !wanted.app_minimized;
        if on_box && profile.follow == Follow::Poll {
            if let Some(app) = active {
                self.keep_order(&windows, i.main, app);
            }
        }
        self.sync_rescue(i, d, &windows, None);
    }

    /// Makes the host calls of `plan` and records what they left on the screen.
    fn carry_out(
        &self,
        i: &Inputs,
        d: &mut Driver,
        plan: &Plan,
        wanted: &Wanted,
        space: &Space,
        look: &Look,
    ) {
        let active = wanted.hwnd;
        let same = d.applied.hwnd == active;
        let hide = |e: &&Entry| plan.hide || (plan.hide_others && Some(e.hwnd) != active);
        for entry in i.entries.iter().filter(hide) {
            let _ = self.host.visible(entry.hwnd, false);
        }
        if let (Some(id), true) = (active, plan.show) {
            // Shown before it is placed: a hidden window answers a new size late.
            let _ = self.host.visible(id, true);
            d.reshown_at = Some(Instant::now());
        }
        if let (Some(id), true) = (active, plan.suspend) {
            let _ = self.host.place(id, &Placement::Unbound);
        }
        // Fit mode belongs to one window and survives hiding and full screen.
        let mut fit = d.applied.fit && same;
        let mut placed = d.applied.placed.filter(|_| same);
        let mut rect = d.applied.rect.filter(|_| same);
        if let (Some(id), Some(dock)) = (active, plan.place) {
            placed = if plan.clip_only {
                self.clip_only(id, plan.free, dock, space)
            } else {
                d.placed_at = Some(Instant::now());
                d.band = look.band;
                fit = plan.fit;
                self.place_window(id, plan, dock, look, space)
            };
            // Without an answer the box counts as not reached, so a later pass tries again.
            rect = placed.map(|_| dock);
        }
        if let (Some(id), Some(rel)) = (active, plan.remember) {
            d.remembered.push((id, rel));
        }
        let visible = !plan.hide && (plan.show || d.applied.visible && same);
        let suspended = wanted.fullscreen && visible;
        let off_box = plan.forget_placement || plan.hide || suspended;
        d.applied = Applied {
            hwnd: active,
            visible,
            rect: rect.filter(|_| !off_box),
            suspended,
            placed: placed.filter(|_| !off_box),
            fit,
        };
        d.fitted.retain(|w| i.entries.iter().any(|e| e.hwnd == *w));
        if let Some(id) = active.filter(|id| fit && !d.fitted.contains(id)) {
            d.fitted.push(id);
        }
    }

    /// Puts the window on the dock box, or at its own rectangle in free mode. None: no answer.
    fn place_window(
        &self,
        id: WindowId,
        plan: &Plan,
        dock: PhysicalRect,
        look: &Look,
        space: &Space,
    ) -> Option<Placed> {
        let (placement, clip) = planned_placement(plan, dock, look, space);
        // Set before the call: a window that does not answer is looked at again as well.
        self.unconfirmed.store(id, Ordering::SeqCst);
        let answer = self.host.place(id, &placement).ok()?;
        Some(Placed {
            outer: space.to_plan(answer),
            clip,
        })
    }

    /// The user drags a free window: it is only clipped where it is right now.
    fn clip_only(
        &self,
        id: WindowId,
        outer: Option<PhysicalRect>,
        dock: PhysicalRect,
        space: &Space,
    ) -> Option<Placed> {
        let outer = outer?;
        let clip = free_clip(outer, dock);
        let placement = Placement::Clip(space.clip_to_host(outer, clip));
        self.host.place(id, &placement).ok()?;
        self.unconfirmed.store(0, Ordering::SeqCst);
        Some(Placed { outer, clip })
    }

    /// Keeps the app window directly above the main window (see `z_action`).
    fn keep_order(&self, windows: &[WindowInfo], main: WindowId, app: WindowId) {
        let above = windows
            .iter()
            .skip_while(|w| w.id != main)
            .skip(1)
            .find(|w| w.visible && !w.minimized)
            .map(|w| w.id);
        if above == Some(app) {
            return;
        }
        let Ok(Some(foreground)) = self.host.active() else {
            return;
        };
        let action = z_action(foreground, main, app, above);
        if action != ZAction::Keep {
            let _ = self.host.restack(app, main, action);
        }
    }
}

/// Takes what a window made of its last placement as its answer (a minimum size, rounding), so that
/// it is not asked for the same thing forever. A locked window that got smaller is left to
/// `plan_follow`, which fits it at its own aspect ratio once.
fn accept_answer(d: &mut Driver, live: Option<Live>, free: bool) {
    let (Some(placed), Some(live)) = (d.applied.placed.as_mut(), live) else {
        return;
    };
    let wants_fit = !free && !d.applied.fit && resisted(placed.outer, live.outer);
    if !live.zoomed && !wants_fit {
        placed.outer = live.outer;
    }
}

/// Caption band of a browser window in device pixels.
fn band_of(window: &WindowInfo, units: Units, scale: f64) -> i32 {
    let strip = PhysicalRect {
        x: 0,
        y: 0,
        width: 0,
        height: window.caption.max(0),
    };
    to_device(strip, units, scale).height
}

fn within(since: Option<Instant>, limit: Duration) -> bool {
    since.is_some_and(|at| at.elapsed() < limit)
}

fn planned_placement(
    plan: &Plan,
    dock: PhysicalRect,
    look: &Look,
    space: &Space,
) -> (Placement, PhysicalRect) {
    let (window, clip) = match plan.free {
        Some(outer) => (outer, free_clip(outer, dock)),
        None => {
            let aspect = look
                .outer
                .filter(|_| plan.fit)
                .and_then(|o| aspect_of(o.width, o.height - look.band));
            let content = aspect.map_or(dock, |aspect| fit_within(dock, aspect));
            hosted_frame(content, Insets::default(), look.band)
        }
    };
    let placement = Placement::At {
        window: space.to_host(window),
        clip: space.clip_to_host(window, clip),
    };
    (placement, clip)
}
