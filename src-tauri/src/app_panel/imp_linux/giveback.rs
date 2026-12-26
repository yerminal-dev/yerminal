use super::*;
use std::time::{Duration, Instant};

/// How long a window that could not be given back is left alone before the next try.
pub(super) const RETRY_EVERY: Duration = Duration::from_secs(1);
/// After this many failed tries it is left as it is.
pub(super) const MAX_TRIES: u32 = 10;

/// A window without a tab that yerminal has not given back yet.
pub(super) struct Leaving {
    pub window: WindowId,
    pub saved: PhysicalRect,
    tries: u32,
    /// When the follow thread tries again; None while the call that closed the tab is still busy
    /// with the window.
    next: Option<Instant>,
}

impl Leaving {
    pub fn new(window: WindowId, saved: PhysicalRect) -> Leaving {
        Leaving {
            window,
            saved,
            tries: 0,
            next: None,
        }
    }
}

/// Giving windows back. `leaving` is held for bookkeeping only and may be taken under `PANEL`;
/// `changing_hands` is held across the host call and never taken under `PANEL`.
impl Session {
    pub(super) fn lock_leaving(&self) -> std::sync::MutexGuard<'_, Vec<Leaving>> {
        self.leaving.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Takes a window over. One that still waited to be given back stays instead.
    pub(super) fn take_over(
        &self,
        window: WindowId,
        main: WindowId,
    ) -> Result<PhysicalRect, HostError> {
        let _alone = self
            .changing_hands
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let frame = self.host.attach(window, main)?;
        self.lock_leaving().retain(|l| l.window != window);
        self.forget_unreleased(window);
        Ok(frame)
    }

    /// Gives a window in `leaving` back. After a failure it stays there for the follow thread,
    /// unless it is gone or was tried often enough.
    pub(super) fn give_back(&self, window: WindowId) {
        let _alone = self
            .changing_hands
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let saved = self
            .lock_leaving()
            .iter()
            .find(|l| l.window == window)
            .map(|l| l.saved);
        // Taken over again, or given back by the exit path.
        let Some(saved) = saved else {
            return;
        };
        let result = self.host.release(window, saved);
        let mut leaving = self.lock_leaving();
        let Some(at) = leaving.iter().position(|l| l.window == window) else {
            return;
        };
        let tries = leaving[at].tries + 1;
        let done = matches!(result, Ok(()) | Err(HostError::Gone));
        if done {
            leaving.remove(at);
        } else if tries >= MAX_TRIES {
            // Record in `unreleased` before removing from `leaving` so a concurrent `sync_rescue`
            // (which snapshots `leaving` then `unreleased`) can never observe both empty.
            let saved = leaving[at].saved;
            drop(leaving);
            self.remember_unreleased(window, saved);
            let mut leaving = self.lock_leaving();
            if let Some(at) = leaving.iter().position(|l| l.window == window) {
                leaving.remove(at);
            }
        } else {
            leaving[at].tries = tries;
            leaving[at].next = Some(Instant::now() + self.retry_every);
        }
    }

    /// Gives back a window that never became a tab.
    pub(super) fn give_back_new(&self, window: WindowId, saved: PhysicalRect) {
        self.lock_leaving().push(Leaving::new(window, saved));
        self.give_back(window);
    }

    fn due(&self) -> Option<WindowId> {
        let now = Instant::now();
        let leaving = self.lock_leaving();
        let due = leaving.iter().find(|l| l.next.is_some_and(|at| at <= now));
        due.map(|l| l.window)
    }

    pub(super) fn release_due(&self) -> bool {
        self.due().is_some()
    }

    /// Tries one window again (each try may take as long as a host call).
    pub(super) fn retry_release(&self) {
        if let Some(window) = self.due() {
            self.give_back(window);
        }
    }
}
