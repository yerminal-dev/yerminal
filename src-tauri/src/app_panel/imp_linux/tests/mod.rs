use super::*;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

mod browser_tests;
mod design_launch_tests;
mod detect_tests;
mod giveback_tests;
mod gnome_shell_desktop;
mod gnome_shell_setup_tests;
mod gnome_shell_tests;
mod gnome_tests;
mod host_tests;
mod launch_env_tests;
mod own_app_tests;
mod pass_tests;
mod rescue_format_tests;
mod rescue_tests;
mod sandbox_tests;
mod session_tests;
mod x11_rules_tests;
mod x11_server_desktop;
mod x11_server_launch_tests;
mod x11_server_rescue_tests;
mod x11_server_tests;

const MAIN: WindowId = 1;
const APP: WindowId = 100;
const OTHER: WindowId = 101;

fn rect(x: i32, y: i32, width: i32, height: i32) -> PhysicalRect {
    PhysicalRect {
        x,
        y,
        width,
        height,
    }
}

fn window(id: WindowId, frame: PhysicalRect) -> WindowInfo {
    WindowInfo {
        id,
        pid: 0,
        class: "browser".to_owned(),
        program_class: String::new(),
        title: "App".to_owned(),
        sandbox_id: None,
        frame,
        normal: true,
        visible: true,
        minimized: false,
        maximized: false,
        fullscreen: false,
        moving: false,
        caption: 0,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Call {
    Attach(WindowId),
    Place(WindowId, Placement),
    Visible(WindowId, bool),
    Close(WindowId),
    Release(WindowId, PhysicalRect),
    Restack(WindowId, ZAction),
}

struct Desk {
    windows: Vec<WindowInfo>,
    calls: Vec<Call>,
    active: Option<WindowId>,
    list_fails: bool,
    place_fails: bool,
    vetoes_close: bool,
    /// The next calls of `release` fail, this many times.
    release_fails: (u32, HostError),
    /// What a window makes of the rectangle it is asked for.
    size_answer: Option<fn(PhysicalRect) -> PhysicalRect>,
    events: Option<Sender<HostEvent>>,
    /// Optional observer invoked right before `place` or `visible` mutates a window.
    on_change: Option<Box<dyn Fn(&Call) + Send>>,
    /// Extra X11 rescue state reported by `rescue_state`.
    rescue_states: std::collections::HashMap<WindowId, crate::app_panel_rescue::X11RescueState>,
    /// Windows for which `will_strip_decorations` returns true on `Placement::At`.
    strip_decorations: Vec<WindowId>,
}

/// A desktop in memory: windows really move, minimize and close, and every call is recorded.
struct FakeHost {
    profile: HostProfile,
    desk: Mutex<Desk>,
}

impl FakeHost {
    fn desk(&self) -> std::sync::MutexGuard<'_, Desk> {
        self.desk.lock().unwrap()
    }

    /// Calls since the last look.
    fn calls(&self) -> Vec<Call> {
        std::mem::take(&mut self.desk().calls)
    }

    fn change(&self, id: WindowId, change: impl FnOnce(&mut WindowInfo)) {
        change(self.desk().find(id).expect("window"));
    }

    fn send(&self, event: HostEvent) {
        self.desk().events.as_ref().unwrap().send(event).unwrap();
    }
}

impl Desk {
    fn find(&mut self, id: WindowId) -> Result<&mut WindowInfo, HostError> {
        let found = self.windows.iter_mut().find(|w| w.id == id);
        found.ok_or(HostError::Gone)
    }
}

impl LinuxHost for FakeHost {
    fn profile(&self) -> HostProfile {
        self.profile
    }

    fn list(&self) -> Result<Vec<WindowInfo>, HostError> {
        let desk = self.desk();
        if desk.list_fails {
            return Err(HostError::NotAnswering);
        }
        Ok(desk.windows.clone())
    }

    fn attach(&self, id: WindowId, _main: WindowId) -> Result<PhysicalRect, HostError> {
        let mut desk = self.desk();
        desk.calls.push(Call::Attach(id));
        Ok(desk.find(id)?.frame)
    }

    fn place(&self, id: WindowId, placement: &Placement) -> Result<PhysicalRect, HostError> {
        let mut desk = self.desk();
        let call = Call::Place(id, *placement);
        if let Some(check) = &desk.on_change {
            check(&call);
        }
        desk.calls.push(call);
        if desk.place_fails {
            return Err(HostError::NotAnswering);
        }
        let origin = desk.find(MAIN)?.frame;
        let answer = desk.size_answer;
        let window = desk.find(id)?;
        if let Placement::At { window: asked, .. } = *placement {
            let got = answer.map_or(asked, |f| f(asked));
            window.frame = PhysicalRect {
                x: got.x + origin.x,
                y: got.y + origin.y,
                ..got
            };
            window.maximized = false;
            return Ok(asked);
        }
        Ok(PhysicalRect {
            x: window.frame.x - origin.x,
            y: window.frame.y - origin.y,
            ..window.frame
        })
    }

    fn visible(&self, id: WindowId, visible: bool) -> Result<(), HostError> {
        let mut desk = self.desk();
        let call = Call::Visible(id, visible);
        if let Some(check) = &desk.on_change {
            check(&call);
        }
        desk.calls.push(call);
        desk.find(id)?.minimized = !visible;
        Ok(())
    }

    fn capture(&self, id: WindowId) -> Result<Frame, HostError> {
        let frame = self.desk().find(id)?.frame;
        Ok(Frame {
            width: frame.width,
            height: frame.height,
            pixels: [1, 2, 3, 0].repeat((frame.width * frame.height) as usize),
        })
    }

    fn close(&self, id: WindowId) -> Result<(), HostError> {
        let mut desk = self.desk();
        desk.calls.push(Call::Close(id));
        if !desk.vetoes_close {
            desk.windows.retain(|w| w.id != id);
        }
        Ok(())
    }

    fn release(&self, id: WindowId, saved: PhysicalRect) -> Result<(), HostError> {
        let mut desk = self.desk();
        desk.calls.push(Call::Release(id, saved));
        if desk.release_fails.0 == 0 {
            return Ok(());
        }
        desk.release_fails.0 -= 1;
        Err(desk.release_fails.1.clone())
    }

    fn active(&self) -> Result<Option<WindowId>, HostError> {
        Ok(self.desk().active)
    }

    fn restack(&self, id: WindowId, _main: WindowId, action: ZAction) -> Result<(), HostError> {
        self.desk().calls.push(Call::Restack(id, action));
        Ok(())
    }

    fn subscribe(&self, events: Sender<HostEvent>) -> Result<(), HostError> {
        self.desk().events = Some(events);
        Ok(())
    }

    fn rescue_state(&self, id: WindowId) -> Option<crate::app_panel_rescue::X11RescueState> {
        self.desk().rescue_states.get(&id).cloned()
    }

    fn will_strip_decorations(&self, id: WindowId, placement: &Placement) -> bool {
        matches!(placement, Placement::At { .. }) && self.desk().strip_decorations.contains(&id)
    }
}

const POLL: HostProfile = HostProfile {
    follow: Follow::Poll,
    units: Units::Device,
};
const HOST: HostProfile = HostProfile {
    follow: Follow::Host,
    units: Units::Logical,
};

/// Yerminal at (50, 40) and two app windows above it, on locks of their own.
fn start(profile: HostProfile) -> (Arc<FakeHost>, Arc<Session>) {
    let mut main = window(MAIN, rect(50, 40, 1000, 800));
    (main.pid, main.title) = (std::process::id(), "yerminal".to_owned());
    let host = Arc::new(FakeHost {
        profile,
        desk: Mutex::new(Desk {
            windows: vec![
                main,
                window(APP, rect(5, 6, 300, 200)),
                window(OTHER, rect(7, 8, 300, 200)),
            ],
            calls: Vec::new(),
            active: Some(MAIN),
            list_fails: false,
            place_fails: false,
            vetoes_close: false,
            release_fails: (0, HostError::NotAnswering),
            size_answer: None,
            events: None,
            on_change: None,
            rescue_states: std::collections::HashMap::new(),
            strip_decorations: Vec::new(),
        }),
    });
    let session = session_on(host.clone());
    (host, session)
}

/// A session on locks of its own that does not wait long.
fn session_on(host: Arc<dyn LinuxHost>) -> Arc<Session> {
    let mut session = Session::new(
        host,
        Box::leak(Box::new(Mutex::new(Panel::new()))),
        Box::leak(Box::new(Mutex::new(Driver::new()))),
    );
    session.close_wait = Duration::from_millis(60);
    session.retry_every = Duration::from_millis(20);
    Arc::new(session)
}

const DOCK: PhysicalRect = PhysicalRect {
    x: 600,
    y: 100,
    width: 400,
    height: 600,
};

fn view(dock: PhysicalRect, scale: f64) -> View {
    View {
        title: "yerminal".to_owned(),
        scale,
        dock,
    }
}

fn no_hooks() -> Hooks {
    Hooks {
        changed: Box::new(|_| {}),
        moved: Box::new(|_| {}),
    }
}

/// Hosts a window without the follow thread, so a test decides when a pass runs.
fn host_window(session: &Arc<Session>, id: &str, window: WindowId) -> PanelState {
    session.lock_panel().following = true;
    let request = OpenRequest {
        id,
        custom: false,
        mode: app_panel_apps::WindowMode::Crop,
        free: None,
    };
    session
        .open_with(request, view(DOCK, 1.0), no_hooks(), |_| Ok(window))
        .unwrap()
}

/// Makes the last placement and show old enough to be judged.
fn settle(session: &Session) {
    let past = Instant::now() - Duration::from_secs(5);
    let mut driver = session.driver.lock().unwrap();
    (driver.placed_at, driver.reshown_at) = (Some(past), Some(past));
}

fn at(window: PhysicalRect) -> Placement {
    Placement::At {
        window,
        clip: rect(0, 0, window.width, window.height),
    }
}
