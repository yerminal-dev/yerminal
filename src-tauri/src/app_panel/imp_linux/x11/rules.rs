//! What the X11 backend decides, without a server.
use super::*;

/// `_NET_MOVERESIZE_WINDOW`: static gravity (the rectangle is the client area's), all four values
/// given, asked by a pager.
pub const MOVERESIZE_FLAGS: u32 = 10 | (0xF << 8) | (2 << 12);

/// WM_STATE and WM_CHANGE_STATE value of a minimized window.
pub const ICONIC: u32 = 3;

/// How long after a placement a changed frame may still be the answer to it.
const ANSWER: Duration = Duration::from_millis(500);

fn grown(r: PhysicalRect, by: Insets, sign: i32) -> PhysicalRect {
    PhysicalRect {
        x: r.x - sign * by.left,
        y: r.y - sign * by.top,
        width: r.width + sign * (by.left + by.right),
        height: r.height + sign * (by.top + by.bottom),
    }
}

/// How far the visible frame reaches beyond the client window: the window manager's title bar and
/// borders outwards, the shadow a GTK window draws by itself inwards (negative).
pub fn margins(net: Option<Insets>, gtk: Option<Insets>) -> Insets {
    let (net, gtk) = (net.unwrap_or_default(), gtk.unwrap_or_default());
    Insets {
        left: net.left - gtk.left,
        top: net.top - gtk.top,
        right: net.right - gtk.right,
        bottom: net.bottom - gtk.bottom,
    }
}

/// `_NET_FRAME_EXTENTS` and `_GTK_FRAME_EXTENTS`: left, right, top, bottom.
pub fn extents(values: &[u32]) -> Option<Insets> {
    let &[left, right, top, bottom] = values else {
        return None;
    };
    let side = |v: u32| i32::try_from(v).ok().filter(|v| *v < 1000);
    Some(Insets {
        left: side(left)?,
        top: side(top)?,
        right: side(right)?,
        bottom: side(bottom)?,
    })
}

pub fn frame_of(client: PhysicalRect, margins: Insets) -> PhysicalRect {
    grown(client, margins, 1)
}

/// The client area that gives the window the frame `frame`; X11 has no empty windows.
pub fn client_of(frame: PhysicalRect, margins: Insets) -> PhysicalRect {
    let client = grown(frame, margins, -1);
    PhysicalRect {
        width: client.width.max(1),
        height: client.height.max(1),
        ..client
    }
}

pub fn overlap(a: PhysicalRect, b: PhysicalRect) -> Option<PhysicalRect> {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    let width = (a.x + a.width).min(b.x + b.width) - x;
    let height = (a.y + a.height).min(b.y + b.height) - y;
    (width > 0 && height > 0).then_some(PhysicalRect {
        x,
        y,
        width,
        height,
    })
}

/// `clip` (relative to the frame) as the part of a client window of this size that shows. None:
/// nothing of it does.
pub fn client_clip(
    clip: PhysicalRect,
    margins: Insets,
    (width, height): (i32, i32),
) -> Option<PhysicalRect> {
    let on_client = to_screen(clip, (-margins.left, -margins.top));
    let whole = PhysicalRect {
        x: 0,
        y: 0,
        width,
        height,
    };
    overlap(on_client, whole)
}

/// The clip cuts away exactly the title strip the window manager draws. The shape of a client
/// window does not reach that strip, so it has to be switched off instead.
pub fn cuts_title(window: PhysicalRect, clip: PhysicalRect, net: Insets) -> bool {
    net.top > 0
        && clip.y == net.top
        && clip.x <= 0
        && clip.x + clip.width >= window.width
        && clip.y + clip.height >= window.height
}

/// `_MOTIF_WM_HINTS` with the decorations switched off and everything else kept.
pub fn undecorated(hints: Option<&[u32]>) -> [u32; 5] {
    let mut all = [0; 5];
    for (to, from) in all.iter_mut().zip(hints.unwrap_or_default()) {
        *to = *from;
    }
    all[0] |= 2;
    all[2] = 0;
    all
}

/// The hints that bring the decorations of `before` back. A window without a word about them gets
/// them switched on: Mutter does not look again when the hints are only removed.
pub fn redecorated(before: Option<&[u32]>) -> Vec<u32> {
    match before {
        Some(all) if all.len() >= 3 && all[0] & 2 != 0 => all.to_vec(),
        _ => {
            let mut all = undecorated(before);
            all[2] = 1;
            all.to_vec()
        }
    }
}

/// `types`: `_NET_WM_WINDOW_TYPE`, best match first. `owner`: WM_TRANSIENT_FOR.
pub fn is_normal(
    types: &[u32],
    normal: u32,
    owner: Option<u32>,
    modal: bool,
    (own, root): (u32, u32),
) -> bool {
    let owned = owner.is_some_and(|o| o != 0 && o != own && o != root);
    (types.is_empty() || types.contains(&normal)) && !owned && !modal
}

/// Window managers that know the hidden state say minimized with it; WM_STATE is Iconic for
/// windows of other workspaces there as well.
pub fn is_minimized(hidden: Option<bool>, wm_state: Option<u32>) -> bool {
    hidden.unwrap_or(wm_state == Some(ICONIC))
}

/// WM_CLASS holds two strings, instance and class. A Chromium app window has its address in the
/// instance, the class is the browser's. A window without an instance is known by its class.
pub fn class_names(value: &[u8]) -> (String, String) {
    let mut parts = value.split(|b| *b == 0);
    let mut next = || String::from_utf8_lossy(parts.next().unwrap_or_default()).into_owned();
    let (instance, class) = (next(), next());
    if instance.is_empty() {
        return (class.clone(), class);
    }
    (instance, class)
}

/// What was seen of a hosted window, to tell a drag by the user from this backend's placements.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seen {
    pub moving: bool,
    pub last: PhysicalRect,
    /// The frame it was asked for last.
    pub asked: Option<PhysicalRect>,
    pub since_asked: Option<Duration>,
}

impl Seen {
    /// The mouse button matters only for a window whose frame changed, or that was being dragged.
    pub fn suspicious(&self, frame: PhysicalRect) -> bool {
        self.moving || frame != self.last
    }

    /// X11 does not say that the user drags a window. It counts as dragged from the moment its
    /// frame changes under a held button without a request from here, until the button is released.
    pub fn drags(&self, frame: PhysicalRect, held: bool) -> bool {
        let answer =
            self.asked == Some(frame) || self.since_asked.is_some_and(|since| since < ANSWER);
        held && (self.moving || (frame != self.last && !answer))
    }
}

/// Whether `window` is on the wanted side of `sibling` already, but with others in between. Mutter
/// takes "directly above" as "not below" and leaves such a window where it is, so it has to go to
/// the other side first. `order` is bottom first.
pub fn apart(order: &[u32], window: u32, sibling: u32, above: bool) -> bool {
    let place = |id| order.iter().position(|w| *w == id);
    let (Some(window), Some(sibling)) = (place(window), place(sibling)) else {
        return false;
    };
    if above {
        window > sibling + 1
    } else {
        window + 1 < sibling
    }
}

/// Copies `part` (tightly packed 4-byte pixels at `at`) into an empty image of the given size.
pub fn paste(part: &[u8], at: PhysicalRect, (width, height): (i32, i32)) -> Vec<u8> {
    let mut image = vec![0; (width.max(0) as usize) * (height.max(0) as usize) * 4];
    let row = at.width as usize * 4;
    for (y, line) in part.chunks_exact(row).take(at.height as usize).enumerate() {
        let start = ((at.y as usize + y) * width as usize + at.x as usize) * 4;
        image[start..start + row].copy_from_slice(line);
    }
    image
}
