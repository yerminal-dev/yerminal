use super::*;
use x11rb::protocol::composite::ConnectionExt as _;
use x11rb::protocol::xproto::{Drawable, ImageFormat, ImageOrder};

impl Link {
    /// The visible frame of a window as an image.
    pub fn picture(&self, window: Window) -> Result<Frame, HostError> {
        self.check_pixels()?;
        let look = self.look(window)?;
        let frame = look.info.frame;
        let size = (frame.width.max(0), frame.height.max(0));
        let part = match self.composited(window, frame)? {
            Some(part) => part,
            // Without a compositor windows have no image of their own, only the screen has.
            None if look.mapped => {
                let screen = self.conn.get_geometry(self.root)?.reply()?;
                self.pixels(self.root, (0, 0), (screen.width, screen.height), frame)?
            }
            None => return Err(HostError::Failed("the window is not shown".to_owned())),
        };
        let (at, pixels) = part;
        let whole = (at.x, at.y, at.width, at.height) == (0, 0, size.0, size.1);
        Ok(Frame {
            width: size.0,
            height: size.1,
            pixels: if whole {
                pixels
            } else {
                paste(&pixels, at, size)
            },
        })
    }

    /// From the image the compositor keeps of the window; None when there is none.
    fn composited(
        &self,
        window: Window,
        frame: PhysicalRect,
    ) -> Result<Option<(PhysicalRect, Vec<u8>)>, HostError> {
        let top = self.top_level(window)?;
        let outer = self.conn.get_geometry(top)?.reply()?;
        let pixmap = self.conn.generate_id()?;
        let named = self.conn.composite_name_window_pixmap(top, pixmap)?.check();
        match named.map_err(HostError::from) {
            Ok(()) => {}
            Err(HostError::Failed(_)) => return Ok(None),
            Err(e) => return Err(e),
        }
        let border = 2 * outer.border_width;
        let size = (outer.width + border, outer.height + border);
        let corner = (i32::from(outer.x), i32::from(outer.y));
        let part = self.pixels(pixmap, corner, size, frame);
        let freed = self.conn.free_pixmap(pixmap)?.check();
        let part = part?;
        freed?;
        Ok(Some(part))
    }

    /// The part of `frame` that lies on a drawable whose corner is at `corner` on the desktop,
    /// relative to `frame`.
    fn pixels(
        &self,
        drawable: Drawable,
        corner: (i32, i32),
        (width, height): (u16, u16),
        frame: PhysicalRect,
    ) -> Result<(PhysicalRect, Vec<u8>), HostError> {
        let whole = PhysicalRect {
            x: corner.0,
            y: corner.1,
            width: i32::from(width),
            height: i32::from(height),
        };
        let part = overlap(whole, frame)
            .ok_or_else(|| HostError::Failed("the window is off the screen".to_owned()))?;
        let image = self
            .conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                drawable,
                (part.x - corner.0) as i16,
                (part.y - corner.1) as i16,
                part.width as u16,
                part.height as u16,
                u32::MAX,
            )?
            .reply()?;
        let expected = part.width as usize * part.height as usize * 4;
        if !matches!(image.depth, 24 | 32) || image.data.len() < expected {
            let why = format!("unsupported color depth {}", image.depth);
            return Err(HostError::Failed(why));
        }
        let mut data = image.data;
        data.truncate(expected);
        Ok((to_screen(part, (-frame.x, -frame.y)), data))
    }

    /// Images come as the BGRA rows the page wants on every usual server; others are refused.
    fn check_pixels(&self) -> Result<(), HostError> {
        let setup = self.conn.setup();
        let visual = setup
            .roots
            .iter()
            .filter(|s| s.root == self.root)
            .flat_map(|s| {
                s.allowed_depths
                    .iter()
                    .flat_map(|d| &d.visuals)
                    .map(move |v| (s, v))
            })
            .find(|(s, v)| v.visual_id == s.root_visual);
        let red_third = visual.is_some_and(|(_, v)| v.red_mask == 0x00FF_0000);
        if setup.image_byte_order == ImageOrder::LSB_FIRST && red_third {
            return Ok(());
        }
        Err(HostError::Failed("unsupported pixel format".to_owned()))
    }

    /// The window manager's frame around `window`, or the window itself: a child of the root.
    fn top_level(&self, window: Window) -> Result<Window, HostError> {
        let mut at = window;
        loop {
            let parent = self.conn.query_tree(at)?.reply()?.parent;
            if parent == self.root || parent == x11rb::NONE {
                return Ok(at);
            }
            at = parent;
        }
    }
}
