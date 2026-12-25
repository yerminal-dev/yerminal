use super::*;

/// Sizes of the icon theme that are looked at, best first for a tab (about 20 to 40 pixels shown).
const SIZES: [u32; 7] = [64, 48, 96, 128, 256, 32, 24];
const MAX_ICON_BYTES: u64 = 1024 * 1024;

impl XdgEnv {
    /// The PNG of an entry's `Icon`: an absolute path, or a name in the hicolor theme or in
    /// `pixmaps`. None when there is only another format (SVG) or nothing up to `max_side` pixels.
    pub fn icon_png(&self, entry: &DesktopEntry, max_side: u32) -> Option<Vec<u8>> {
        let icon = entry.icon.as_str();
        if icon.starts_with('/') {
            return read_png(Path::new(icon), max_side);
        }
        if icon.is_empty() || icon.contains('/') {
            return None;
        }
        let file = format!("{}.png", icon.strip_suffix(".png").unwrap_or(icon));
        let themed = SIZES.iter().flat_map(|size| {
            let below = format!("icons/hicolor/{size}x{size}/apps/{file}");
            self.data_dirs.iter().map(move |d| d.join(&below))
        });
        let loose = self.data_dirs.iter().map(|d| d.join("pixmaps").join(&file));
        themed.chain(loose).find_map(|p| read_png(&p, max_side))
    }
}

fn read_png(path: &Path, max_side: u32) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_ICON_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let side = |at: usize| Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    // Signature, then the IHDR chunk: length, name, width, height.
    let fits = bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        && (1..=max_side).contains(&side(16)?)
        && (1..=max_side).contains(&side(20)?);
    fits.then_some(bytes)
}
