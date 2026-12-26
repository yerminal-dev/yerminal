use super::*;
use std::cell::RefCell;
use std::io::{Error, ErrorKind, IoSlice, Result as IoResult};
use std::os::fd::AsRawFd;
use x11rb::connection::RequestConnection;
use x11rb::errors::{ConnectError, ConnectionError, ReplyError, ReplyOrIdError};
use x11rb::protocol::{composite, res, shape, ErrorKind as XError};
use x11rb::reexports::x11rb_protocol::parse_display::parse_display;
use x11rb::reexports::x11rb_protocol::xauth::get_auth;
use x11rb::rust_connection::{DefaultStream, PollMode, RustConnection, Stream};
use x11rb::utils::RawFdContainer;
use x11rb::x11_utils::X11Error;

x11rb::atom_manager! {
    pub Atoms: AtomsCookie {
        UTF8_STRING,
        WM_CHANGE_STATE,
        WM_DELETE_WINDOW,
        WM_PROTOCOLS,
        WM_STATE,
        _GTK_FRAME_EXTENTS,
        _MOTIF_WM_HINTS,
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_CLOSE_WINDOW,
        _NET_FRAME_EXTENTS,
        _NET_MOVERESIZE_WINDOW,
        _NET_RESTACK_WINDOW,
        _NET_SUPPORTED,
        _NET_WM_DESKTOP,
        _NET_WM_NAME,
        _NET_WM_PID,
        _NET_WM_STATE,
        _NET_WM_STATE_FULLSCREEN,
        _NET_WM_STATE_HIDDEN,
        _NET_WM_STATE_MAXIMIZED_HORZ,
        _NET_WM_STATE_MAXIMIZED_VERT,
        _NET_WM_STATE_MODAL,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_NORMAL,
    }
}

/// When the call that is running has to be over. Shared with the stream, whose own wait for the
/// server has no end.
#[derive(Clone)]
pub struct Limit(Arc<Mutex<Instant>>);

impl Limit {
    pub fn until(end: Instant) -> Limit {
        Limit(Arc::new(Mutex::new(end)))
    }

    pub fn set(&self, end: Instant) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = end;
    }

    pub fn left(&self) -> Duration {
        let end = *self.0.lock().unwrap_or_else(|p| p.into_inner());
        end.saturating_duration_since(Instant::now())
    }
}

pub struct TimedStream {
    inner: DefaultStream,
    limit: Limit,
}

impl Stream for TimedStream {
    fn poll(&self, mode: PollMode) -> IoResult<()> {
        let mut events = 0;
        if mode.readable() {
            events |= libc::POLLIN;
        }
        if mode.writable() {
            events |= libc::POLLOUT;
        }
        loop {
            let left = self.limit.left();
            let mut fd = libc::pollfd {
                fd: self.inner.as_raw_fd(),
                events,
                revents: 0,
            };
            let millis = i32::try_from(left.as_millis()).unwrap_or(i32::MAX);
            // SAFETY: one valid pollfd for the length of the call.
            match unsafe { libc::poll(&mut fd, 1, millis) } {
                0 if self.limit.left().as_millis() == 0 => return Err(ErrorKind::TimedOut.into()),
                0 => {}
                n if n > 0 => return Ok(()),
                _ => {
                    let e = Error::last_os_error();
                    if e.kind() != ErrorKind::Interrupted {
                        return Err(e);
                    }
                }
            }
        }
    }

    fn read(&self, buf: &mut [u8], fds: &mut Vec<RawFdContainer>) -> IoResult<usize> {
        self.inner.read(buf, fds)
    }

    fn write(&self, buf: &[u8], fds: &mut Vec<RawFdContainer>) -> IoResult<usize> {
        self.inner.write(buf, fds)
    }

    fn write_vectored(
        &self,
        bufs: &[IoSlice<'_>],
        fds: &mut Vec<RawFdContainer>,
    ) -> IoResult<usize> {
        self.inner.write_vectored(bufs, fds)
    }
}

/// An open connection to the X server.
pub struct Link {
    pub conn: RustConnection<TimedStream>,
    pub root: Window,
    pub atoms: Atoms,
    pub limit: Limit,
    /// The server tells which process a client is (X-Resource 1.2).
    pub knows_pids: bool,
    /// The Flatpak app of each listed window, with the process it was read from.
    pub sandboxes: RefCell<HashMap<Window, (u32, Option<String>)>>,
}

impl Link {
    /// `display`: None reads `DISPLAY`.
    pub fn open(display: Option<&str>, limit: &Limit) -> Result<Link, HostError> {
        let (conn, screen) = connect(display, limit)?;
        for name in [shape::X11_EXTENSION_NAME, composite::X11_EXTENSION_NAME] {
            if conn.extension_information(name)?.is_none() {
                let why = format!("the X server has no {name} extension");
                return Err(HostError::Unavailable(why));
            }
        }
        // The server wants to know which version a client speaks before it uses the extension.
        composite::query_version(&conn, 0, 4)?.reply()?;
        let knows_pids = knows_pids(&conn)?;
        let atoms = Atoms::new(&conn)?.reply()?;
        let root = conn.setup().roots[screen].root;
        Ok(Link {
            conn,
            root,
            atoms,
            limit: limit.clone(),
            knows_pids,
            sandboxes: RefCell::default(),
        })
    }

    /// Looks at `done` until it holds, for at most `limit`. False: it still does not.
    pub fn wait(
        &self,
        limit: Duration,
        mut done: impl FnMut() -> Result<bool, HostError>,
    ) -> Result<bool, HostError> {
        let end = Instant::now() + limit.min(self.limit.left() / 2);
        loop {
            if done()? {
                return Ok(true);
            }
            if Instant::now() >= end {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(8));
        }
    }
}

fn knows_pids(conn: &RustConnection<TimedStream>) -> Result<bool, HostError> {
    if conn
        .extension_information(res::X11_EXTENSION_NAME)?
        .is_none()
    {
        return Ok(false);
    }
    let version = res::query_version(conn, 1, 2)?.reply()?;
    Ok((version.server_major, version.server_minor) >= (1, 2))
}

fn connect(
    display: Option<&str>,
    limit: &Limit,
) -> Result<(RustConnection<TimedStream>, usize), HostError> {
    let parsed = parse_display(display).map_err(|e| HostError::Unavailable(e.to_string()))?;
    let screen = usize::from(parsed.screen);
    let mut why = "no X server address".to_owned();
    for address in parsed.connect_instruction() {
        let (inner, (family, peer)) = match DefaultStream::connect(&address) {
            Ok(connected) => connected,
            Err(e) => {
                why = e.to_string();
                continue;
            }
        };
        // Without a readable cookie the server may still let this user in.
        let (name, data) = get_auth(family, &peer, parsed.display)
            .ok()
            .flatten()
            .unwrap_or_default();
        let stream = TimedStream {
            inner,
            limit: limit.clone(),
        };
        return RustConnection::connect_to_stream_with_auth_info(stream, screen, name, data)
            .map(|conn| (conn, screen))
            .map_err(|e| match e {
                ConnectError::IoError(e) => of_io(&e),
                e => HostError::Unavailable(e.to_string()),
            });
    }
    Err(HostError::Unavailable(why))
}

fn of_io(e: &Error) -> HostError {
    match e.kind() {
        ErrorKind::TimedOut => HostError::NotAnswering,
        _ => HostError::Unavailable(e.to_string()),
    }
}

impl From<ConnectionError> for HostError {
    fn from(e: ConnectionError) -> Self {
        match e {
            ConnectionError::IoError(e) => of_io(&e),
            e => HostError::Unavailable(e.to_string()),
        }
    }
}

impl From<X11Error> for HostError {
    fn from(e: X11Error) -> Self {
        match e.error_kind {
            XError::Window | XError::Drawable => HostError::Gone,
            kind => HostError::Failed(format!(
                "X error {kind:?} in {}",
                e.request_name.unwrap_or("a request")
            )),
        }
    }
}

impl From<ReplyError> for HostError {
    fn from(e: ReplyError) -> Self {
        match e {
            ReplyError::ConnectionError(e) => e.into(),
            ReplyError::X11Error(e) => e.into(),
        }
    }
}

impl From<ReplyOrIdError> for HostError {
    fn from(e: ReplyOrIdError) -> Self {
        match e {
            ReplyOrIdError::IdsExhausted => HostError::Unavailable("out of X ids".to_owned()),
            ReplyOrIdError::ConnectionError(e) => e.into(),
            ReplyOrIdError::X11Error(e) => e.into(),
        }
    }
}
