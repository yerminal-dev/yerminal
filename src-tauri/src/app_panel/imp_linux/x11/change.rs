//! Requests that change a window. All go through the window manager where it offers a way.
use super::*;
use x11rb::properties::WmSizeHints;
use x11rb::protocol::shape::{self, ConnectionExt as _, SK, SO};
use x11rb::protocol::xproto::{
    ClientMessageEvent, ClipOrdering, ConfigWindow, ConfigureRequestEvent, ConfigureWindowAux,
    EventMask, Gravity, Rectangle, StackMode, CONFIGURE_REQUEST_EVENT,
};

const KINDS: [SK; 2] = [SK::BOUNDING, SK::INPUT];

/// The original shape of a window, for `SK::BOUNDING` and `SK::INPUT`; None: it had none.
pub type Shapes = [Option<Vec<Rectangle>>; 2];

fn small(v: i32) -> i16 {
    v.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16
}

fn length(v: i32) -> u16 {
    v.clamp(0, i32::from(u16::MAX)) as u16
}

fn rectangle(r: PhysicalRect) -> Rectangle {
    Rectangle {
        x: small(r.x),
        y: small(r.y),
        width: length(r.width),
        height: length(r.height),
    }
}

impl Link {
    /// A request to the window manager about `window`.
    pub fn tell_wm(&self, window: Window, name: u32, data: [u32; 5]) -> Result<(), HostError> {
        let event = ClientMessageEvent::new(32, window, name, data);
        let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        self.conn
            .send_event(false, self.root, mask, event)?
            .check()?;
        Ok(())
    }

    /// Adds or removes up to two `_NET_WM_STATE` values.
    pub fn set_states(
        &self,
        window: Window,
        on: bool,
        (first, second): (u32, u32),
    ) -> Result<(), HostError> {
        let data = [u32::from(on), first, second, 2, 0];
        self.tell_wm(window, self.atoms._NET_WM_STATE, data)
    }

    /// Puts the client area at `client`; `look` is what the window looks like now.
    pub fn move_client(
        &self,
        window: Window,
        client: PhysicalRect,
        look: &Look,
    ) -> Result<(), HostError> {
        let name = self.atoms._NET_MOVERESIZE_WINDOW;
        if self.supports(name)? {
            let (x, y) = (client.x as u32, client.y as u32);
            let (width, height) = (client.width as u32, client.height as u32);
            return self.tell_wm(window, name, [MOVERESIZE_FLAGS, x, y, width, height]);
        }
        // A plain request means the frame's corner, unless the window asks for static gravity.
        let hints = WmSizeHints::get_normal_hints(&self.conn, window)?.reply()?;
        let fixed = hints.and_then(|h| h.win_gravity) == Some(Gravity::STATIC);
        let corner = if fixed {
            (0, 0)
        } else {
            (look.net.left, look.net.top)
        };
        let to = ConfigureWindowAux::new()
            .x(client.x - corner.0)
            .y(client.y - corner.1)
            .width(client.width as u32)
            .height(client.height as u32);
        self.conn.configure_window(window, &to)?.check()?;
        Ok(())
    }

    /// Shows only `part` of the client window and lets clicks through everywhere else.
    pub fn cut(&self, window: Window, part: Option<PhysicalRect>) -> Result<(), HostError> {
        let shown: Vec<Rectangle> = part.map(rectangle).into_iter().collect();
        for kind in KINDS {
            self.set_shape(window, kind, &shown)?;
        }
        Ok(())
    }

    fn set_shape(&self, window: Window, kind: SK, shown: &[Rectangle]) -> Result<(), HostError> {
        self.conn
            .shape_rectangles(SO::SET, kind, ClipOrdering::UNSORTED, window, 0, 0, shown)?
            .check()?;
        Ok(())
    }

    /// The window has exactly the shape `cut` gives it.
    pub fn is_cut(&self, window: Window, part: Option<PhysicalRect>) -> Result<bool, HostError> {
        let sides = |r: &Rectangle| (r.x, r.y, r.width, r.height);
        let wanted = part.map(rectangle);
        for kind in KINDS {
            let now = shape::get_rectangles(&self.conn, window, kind)?.reply()?;
            if !now
                .rectangles
                .iter()
                .map(sides)
                .eq(wanted.iter().map(sides))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub fn shapes(&self, window: Window, look: &Look) -> Result<Shapes, HostError> {
        let whole = rectangle(PhysicalRect {
            x: 0,
            y: 0,
            ..look.client
        });
        let mut shapes = [None, None];
        for (kind, own) in KINDS.into_iter().zip(&mut shapes) {
            let now = shape::get_rectangles(&self.conn, window, kind)?.reply()?;
            // The server reports a window without a shape as one rectangle, with its border.
            let plain = matches!(now.rectangles[..], [r] if r.x <= 0 && r.y <= 0
                && r.width >= whole.width && r.height >= whole.height);
            *own = (!plain).then_some(now.rectangles);
        }
        Ok(shapes)
    }

    pub fn set_shapes(&self, window: Window, shapes: &Shapes) -> Result<(), HostError> {
        for (kind, own) in KINDS.into_iter().zip(shapes) {
            match own {
                Some(rectangles) => self.set_shape(window, kind, rectangles)?,
                None => self
                    .conn
                    .shape_mask(SO::SET, kind, window, 0, 0, x11rb::NONE)?
                    .check()?,
            }
        }
        Ok(())
    }

    pub fn minimize(&self, window: Window) -> Result<(), HostError> {
        self.tell_wm(window, self.atoms.WM_CHANGE_STATE, [ICONIC, 0, 0, 0, 0])
    }

    /// Brings a minimized window back without leaving the focus on it.
    pub fn unminimize(&self, window: Window) -> Result<(), HostError> {
        const ANSWER: Duration = Duration::from_millis(150);
        let shown = || {
            let look = self.look(window)?;
            Ok(look.mapped && !look.info.minimized)
        };
        let before = self.active()?;
        self.conn.map_window(window)?.check()?;
        if !self.wait(ANSWER, shown)? {
            // Window managers that keep minimized windows mapped only bring them back by activating.
            self.activate(window)?;
            self.wait(ANSWER, shown)?;
        }
        match before {
            Some(before) if before != window && self.active()? == Some(window) => {
                self.activate(before)
            }
            _ => Ok(()),
        }
    }

    fn activate(&self, window: Window) -> Result<(), HostError> {
        self.tell_wm(window, self.atoms._NET_ACTIVE_WINDOW, [2, 0, 0, 0, 0])
    }

    /// Puts `window` directly above or below `sibling`.
    pub fn stack(&self, window: Window, sibling: Window, above: bool) -> Result<(), HostError> {
        if apart(&self.stacking()?, window, sibling, above) {
            self.request_stacking(window, sibling, !above)?;
        }
        self.request_stacking(window, sibling, above)
    }

    fn request_stacking(
        &self,
        window: Window,
        sibling: Window,
        above: bool,
    ) -> Result<(), HostError> {
        let mode = if above {
            StackMode::ABOVE
        } else {
            StackMode::BELOW
        };
        let name = self.atoms._NET_RESTACK_WINDOW;
        if self.supports(name)? {
            return self.tell_wm(window, name, [2, sibling, u32::from(mode), 0, 0]);
        }
        // The server refuses a sibling under another parent, and window managers put every window
        // into a frame of its own. So the request goes to the window manager directly (ICCCM 4.1.5).
        let event = ConfigureRequestEvent {
            response_type: CONFIGURE_REQUEST_EVENT,
            stack_mode: mode,
            sequence: 0,
            parent: self.root,
            window,
            sibling,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            border_width: 0,
            value_mask: ConfigWindow::SIBLING | ConfigWindow::STACK_MODE,
        };
        let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        self.conn
            .send_event(false, self.root, mask, event)?
            .check()?;
        Ok(())
    }

    /// Like the close button. A window that does not understand the request is left alone: a window
    /// manager would cut its program off instead.
    pub fn ask_to_close(&self, window: Window) -> Result<(), HostError> {
        let a = &self.atoms;
        let protocols = self.numbers(window, a.WM_PROTOCOLS)?.unwrap_or_default();
        if !protocols.contains(&a.WM_DELETE_WINDOW) {
            let why = "the window cannot be asked to close".to_owned();
            return Err(HostError::Failed(why));
        }
        if self.supports(a._NET_CLOSE_WINDOW)? {
            return self.tell_wm(window, a._NET_CLOSE_WINDOW, [0, 2, 0, 0, 0]);
        }
        let data = [a.WM_DELETE_WINDOW, 0, 0, 0, 0];
        let event = ClientMessageEvent::new(32, window, a.WM_PROTOCOLS, data);
        self.conn
            .send_event(false, window, EventMask::NO_EVENT, event)?
            .check()?;
        Ok(())
    }
}
