use super::*;
use x11rb::errors::ReplyError;
use x11rb::protocol::res::{self, ClientIdMask, ClientIdSpec, QueryClientIdsReply};
use x11rb::protocol::xproto::{self, Atom, AtomEnum, KeyButMask, MapState, PropMode};

/// Longest property this backend reads, in 4-byte units (a list of windows, a title).
const LONGEST: u32 = 4096;

/// A window as the server and the window manager describe it.
#[derive(Debug, Clone)]
pub struct Look {
    /// The client window in desktop coordinates.
    pub client: PhysicalRect,
    /// What the window manager draws around it.
    pub net: Insets,
    /// Around the client window up to the visible frame.
    pub margins: Insets,
    pub mapped: bool,
    pub wm_state: Option<u32>,
    pub states: Vec<u32>,
    pub info: WindowInfo,
}

impl Link {
    fn ask(&self, window: Window, name: Atom) -> Result<PropertyCookie<'_>, HostError> {
        Ok(self
            .conn
            .get_property(false, window, name, AtomEnum::ANY, 0, LONGEST)?)
    }

    /// The numbers in a property; None when the window does not have it.
    pub fn numbers(&self, window: Window, name: Atom) -> Result<Option<Vec<u32>>, HostError> {
        Ok(numbers(&self.ask(window, name)?.reply()?))
    }

    pub fn set_numbers(&self, window: Window, name: Atom, values: &[u32]) -> Result<(), HostError> {
        self.conn
            .change_property32(PropMode::REPLACE, window, name, name, values)?
            .check()?;
        Ok(())
    }

    /// The window manager claims to understand `name`.
    pub fn supports(&self, name: Atom) -> Result<bool, HostError> {
        let all = self.numbers(self.root, self.atoms._NET_SUPPORTED)?;
        Ok(all.is_some_and(|all| all.contains(&name)))
    }

    /// The managed windows, bottom first.
    pub fn stacking(&self) -> Result<Vec<Window>, HostError> {
        let a = &self.atoms;
        for name in [a._NET_CLIENT_LIST_STACKING, a._NET_CLIENT_LIST] {
            if let Some(list) = self.numbers(self.root, name)? {
                return Ok(list);
            }
        }
        // Not an empty desktop: nobody keeps the list, so nothing is known about any window.
        let why = "the window manager lists no windows".to_owned();
        Err(HostError::Unavailable(why))
    }

    pub fn active(&self) -> Result<Option<Window>, HostError> {
        let value = self.numbers(self.root, self.atoms._NET_ACTIVE_WINDOW)?;
        Ok(value.and_then(|v| v.first().copied()).filter(|w| *w != 0))
    }

    /// A mouse button is held down.
    pub fn button_held(&self) -> Result<bool, HostError> {
        let mask = self.conn.query_pointer(self.root)?.reply()?.mask;
        let buttons = KeyButMask::BUTTON1 | KeyButMask::BUTTON2 | KeyButMask::BUTTON3;
        Ok(u16::from(mask) & u16::from(buttons) != 0)
    }

    pub fn look(&self, window: Window) -> Result<Look, HostError> {
        let hides = self.supports(self.atoms._NET_WM_STATE_HIDDEN)?;
        self.look_at(window)?.read(self, hides)
    }

    /// Several windows with one wait for the server. A window that went away meanwhile has None.
    pub fn look_all(&self, windows: &[Window]) -> Result<Vec<Option<Look>>, HostError> {
        let hides = self.supports(self.atoms._NET_WM_STATE_HIDDEN)?;
        let asked: Vec<_> = windows
            .iter()
            .map(|w| self.look_at(*w))
            .collect::<Result<_, _>>()?;
        asked
            .into_iter()
            .map(|asked| match asked.read(self, hides) {
                Ok(look) => Ok(Some(look)),
                Err(HostError::Gone) => Ok(None),
                Err(e) => Err(e),
            })
            .collect()
    }

    /// Which process the window belongs to; None when this server cannot tell.
    fn ask_client(
        &self,
        window: Window,
    ) -> Result<Option<Cookie<'_, QueryClientIdsReply>>, HostError> {
        if !self.knows_pids {
            return Ok(None);
        }
        let spec = ClientIdSpec {
            client: window,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        };
        Ok(Some(res::query_client_ids(&self.conn, &[spec])?))
    }

    /// The Flatpak app behind a window, read once per window and process.
    pub fn sandbox_of(&self, window: Window, pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        let mut known = self.sandboxes.borrow_mut();
        if let Some((_, app)) = known.get(&window).filter(|(of, _)| *of == pid) {
            return app.clone();
        }
        let app = sandbox::flatpak_app(&sandbox::root_of(pid));
        known.insert(window, (pid, app.clone()));
        app
    }

    pub fn forget_sandboxes_except(&self, windows: &[Window]) {
        let mut known = self.sandboxes.borrow_mut();
        known.retain(|window, _| windows.contains(window));
    }

    fn look_at(&self, window: Window) -> Result<Asked<'_>, HostError> {
        let a = &self.atoms;
        Ok(Asked {
            window,
            geometry: self.conn.get_geometry(window)?,
            origin: self.conn.translate_coordinates(window, self.root, 0, 0)?,
            tree: self.conn.query_tree(window)?,
            attributes: self.conn.get_window_attributes(window)?,
            net: self.ask(window, a._NET_FRAME_EXTENTS)?,
            gtk: self.ask(window, a._GTK_FRAME_EXTENTS)?,
            wm_state: self.ask(window, a.WM_STATE)?,
            states: self.ask(window, a._NET_WM_STATE)?,
            types: self.ask(window, a._NET_WM_WINDOW_TYPE)?,
            owner: self.ask(window, AtomEnum::WM_TRANSIENT_FOR.into())?,
            client: self.ask_client(window)?,
            pid: self.ask(window, a._NET_WM_PID)?,
            name: self.ask(window, a._NET_WM_NAME)?,
            old_name: self.ask(window, AtomEnum::WM_NAME.into())?,
            class: self.ask(window, AtomEnum::WM_CLASS.into())?,
        })
    }
}

fn numbers(reply: &GetPropertyReply) -> Option<Vec<u32>> {
    reply.value32().map(Iterator::collect)
}

/// A client on another machine has no process here.
fn pid_in(reply: &QueryClientIdsReply) -> Option<u32> {
    let mut own = reply
        .ids
        .iter()
        .filter(|id| id.spec.mask == ClientIdMask::LOCAL_CLIENT_PID);
    own.next()?.value.first().copied().filter(|pid| *pid != 0)
}

/// The requests about one window, sent but not answered yet.
struct Asked<'a> {
    window: Window,
    geometry: Cookie<'a, GetGeometryReply>,
    origin: Cookie<'a, TranslateCoordinatesReply>,
    tree: Cookie<'a, xproto::QueryTreeReply>,
    attributes: Cookie<'a, GetWindowAttributesReply>,
    net: PropertyCookie<'a>,
    gtk: PropertyCookie<'a>,
    wm_state: PropertyCookie<'a>,
    states: PropertyCookie<'a>,
    types: PropertyCookie<'a>,
    owner: PropertyCookie<'a>,
    client: Option<Cookie<'a, QueryClientIdsReply>>,
    /// What the program says about itself, for servers that do not know.
    pid: PropertyCookie<'a>,
    name: PropertyCookie<'a>,
    old_name: PropertyCookie<'a>,
    class: PropertyCookie<'a>,
}

impl Asked<'_> {
    fn read(self, link: &Link, wm_hides: bool) -> Result<Look, HostError> {
        let a = &link.atoms;
        let geometry = self.geometry.reply()?;
        let origin = self.origin.reply()?;
        let mapped = self.attributes.reply()?.map_state == MapState::VIEWABLE;
        let client = PhysicalRect {
            x: i32::from(origin.dst_x),
            y: i32::from(origin.dst_y),
            width: i32::from(geometry.width),
            height: i32::from(geometry.height),
        };
        let tree = self.tree.reply()?;
        // Mutter leaves the old extents on a window whose frame it took away.
        let framed = tree.parent != tree.root;
        let net = numbers(&self.net.reply()?).and_then(|v| extents(&v));
        let net = net.filter(|_| framed);
        let gtk = numbers(&self.gtk.reply()?).and_then(|v| extents(&v));
        let first = |values: Option<Vec<u32>>| values.and_then(|v| v.first().copied());
        let wm_state = first(numbers(&self.wm_state.reply()?));
        let states = numbers(&self.states.reply()?).unwrap_or_default();
        let types = numbers(&self.types.reply()?).unwrap_or_default();
        let owner = first(numbers(&self.owner.reply()?));
        let known = match self.client.map(Cookie::reply) {
            None | Some(Err(ReplyError::X11Error(_))) => None,
            Some(reply) => pid_in(&reply?),
        };
        let said = first(numbers(&self.pid.reply()?));
        let pid = known.or(said).unwrap_or(0);
        let (name, old_name) = (self.name.reply()?.value, self.old_name.reply()?.value);
        let title = if name.is_empty() { old_name } else { name };
        let (class, program_class) = class_names(&self.class.reply()?.value);

        let has = |state: Atom| states.contains(&state);
        let margins = margins(net, gtk);
        let info = WindowInfo {
            id: self.window as WindowId,
            pid,
            class,
            program_class,
            title: String::from_utf8_lossy(&title).into_owned(),
            // `list` fills it in: only a window that is looked for needs it.
            sandbox_id: None,
            frame: frame_of(client, margins),
            normal: is_normal(
                &types,
                a._NET_WM_WINDOW_TYPE_NORMAL,
                owner,
                has(a._NET_WM_STATE_MODAL),
                (self.window, link.root),
            ),
            visible: mapped,
            minimized: is_minimized(wm_hides.then(|| has(a._NET_WM_STATE_HIDDEN)), wm_state),
            maximized: has(a._NET_WM_STATE_MAXIMIZED_HORZ) && has(a._NET_WM_STATE_MAXIMIZED_VERT),
            fullscreen: has(a._NET_WM_STATE_FULLSCREEN),
            moving: false,
            // A window that draws its own title bar does not say how high it is.
            caption: net.map_or(0, |n| n.top),
        };
        Ok(Look {
            client,
            net: net.unwrap_or_default(),
            margins,
            mapped,
            wm_state,
            states,
            info,
        })
    }
}
