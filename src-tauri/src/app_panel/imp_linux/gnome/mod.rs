//! Hosted windows on GNOME Wayland, through yerminal's GNOME Shell extension
//! (`linux/gnome-extension`). The extension moves, clips and stacks; it is found on the session bus.
use super::*;
use serde::de::DeserializeOwned;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};
use zbus::zvariant::{DynamicType, Type};

pub(super) mod events;
mod link;
pub(super) mod picture;
pub(super) mod windows;

use link::Link;

pub(super) const BUS_NAME: &str = "io.github.yerminal_dev.Host";
pub(super) const OBJECT_PATH: &str = "/io/github/yerminal_dev/Host";
pub(super) const INTERFACE: &str = "io.github.yerminal_dev.Host1";
/// The oldest `Version` of the extension this client can work with.
const NEEDED_VERSION: u32 = 1;

/// The longest a call takes. The shell needs about a quarter of a second to capture a large window.
const CALL: Duration = Duration::from_millis(900);
const ASK: Duration = Duration::from_millis(500);
/// How long the answer about the extension is believed. It may come and go while yerminal runs.
const BELIEVE: Duration = Duration::from_secs(1);

type Quad = (i32, i32, i32, i32);

fn quad(r: PhysicalRect) -> Quad {
    (r.x, r.y, r.width, r.height)
}

fn from_quad((x, y, width, height): Quad) -> PhysicalRect {
    PhysicalRect {
        x,
        y,
        width,
        height,
    }
}

/// The version of the extension that runs in the shell now; None when it is missing, disabled or
/// does not answer.
pub(crate) fn extension_version() -> Option<u32> {
    static ASKING: Link = Link::new(ASK);
    ASKING.version().ok()
}

/// Whether the extension can be used right now, asked again every `BELIEVE`.
pub struct Presence {
    ask: Box<dyn Fn() -> Option<u32> + Send + Sync>,
    last: Mutex<Option<(Instant, bool)>>,
}

impl Presence {
    pub fn new(ask: impl Fn() -> Option<u32> + Send + Sync + 'static) -> Presence {
        Presence {
            ask: Box::new(ask),
            last: Mutex::new(None),
        }
    }

    pub fn ready(&self) -> bool {
        self.ready_at(Instant::now())
    }

    pub fn ready_at(&self, now: Instant) -> bool {
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, answer)) = *last {
            if now.saturating_duration_since(at) < BELIEVE {
                return answer;
            }
        }
        let answer = (self.ask)().is_some_and(|version| version >= NEEDED_VERSION);
        *last = Some((now, answer));
        answer
    }
}

pub struct GnomeHost {
    /// The extension gives every window back when this connection closes, so it stays open for the
    /// life of the process.
    link: Link,
}

impl GnomeHost {
    /// Does not connect yet.
    pub fn new() -> GnomeHost {
        GnomeHost {
            link: Link::new(CALL),
        }
    }

    #[cfg(test)]
    pub fn over(connection: zbus::blocking::Connection) -> GnomeHost {
        GnomeHost {
            link: Link::over(connection),
        }
    }

    #[cfg(test)]
    pub fn version(&self) -> Result<u32, HostError> {
        self.link.version()
    }

    fn call<B, R>(&self, method: &str, body: &B) -> Result<R, HostError>
    where
        B: serde::Serialize + DynamicType,
        R: DeserializeOwned + Type,
    {
        self.link.call(method, body)
    }
}

/// The shell counts its windows in u64; `list` leaves out what does not fit.
fn shell_id(window: WindowId) -> Result<u64, HostError> {
    u64::try_from(window).map_err(|_| HostError::Gone)
}

impl LinuxHost for GnomeHost {
    fn profile(&self) -> HostProfile {
        HostProfile {
            follow: Follow::Host,
            units: Units::Logical,
        }
    }

    fn list(&self) -> Result<Vec<WindowInfo>, HostError> {
        let json: String = self.call("List", &())?;
        windows::parse(&json)
    }

    fn attach(&self, window: WindowId, main: WindowId) -> Result<PhysicalRect, HostError> {
        self.call("Attach", &(shell_id(window)?, shell_id(main)?))
            .map(from_quad)
    }

    fn place(&self, window: WindowId, placement: &Placement) -> Result<PhysicalRect, HostError> {
        let id = shell_id(window)?;
        match *placement {
            // The program answers a new size later; `Changed` tells when it took another one.
            Placement::At { window: at, clip } => self
                .call::<_, ()>("Place", &(id, quad(at), quad(clip)))
                .map(|()| at),
            Placement::Clip(clip) => self.call("Clip", &(id, quad(clip))).map(from_quad),
            Placement::Unbound => self.call("Unbind", &id).map(from_quad),
        }
    }

    fn visible(&self, window: WindowId, visible: bool) -> Result<(), HostError> {
        self.call("Show", &(shell_id(window)?, visible))
    }

    fn capture(&self, window: WindowId) -> Result<Frame, HostError> {
        let shot: picture::Shot = self.call("Capture", &shell_id(window)?)?;
        picture::frame(&shot)
    }

    fn close(&self, window: WindowId) -> Result<(), HostError> {
        self.call("Close", &shell_id(window)?)
    }

    /// The extension remembers by itself where the window was.
    fn release(&self, window: WindowId, _saved: PhysicalRect) -> Result<(), HostError> {
        match self.call("Release", &shell_id(window)?) {
            // It gave the window back before it went away.
            Err(HostError::Gone | HostError::Unavailable(_)) => Ok(()),
            result => result,
        }
    }

    fn active(&self) -> Result<Option<WindowId>, HostError> {
        let id: u64 = self.call("Active", &())?;
        Ok(WindowId::try_from(id).ok().filter(|id| *id != 0))
    }

    fn subscribe(&self, events: Sender<HostEvent>) -> Result<(), HostError> {
        events::forward(&self.link.connection()?, events)
    }
}
