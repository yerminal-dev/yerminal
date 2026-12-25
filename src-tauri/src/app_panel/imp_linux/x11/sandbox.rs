use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

/// More than any `.flatpak-info` holds.
const LONGEST: u64 = 64 * 1024;

/// The root folder of a process as the process sees it.
pub fn root_of(pid: u32) -> PathBuf {
    PathBuf::from(format!("/proc/{pid}/root"))
}

/// The Flatpak app that runs with `root` as its root folder. None: no Flatpak app, or not readable.
pub fn flatpak_app(root: &Path) -> Option<String> {
    // The program chooses what lies there: a link or a pipe must not lead or hold this process.
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(root.join(".flatpak-info"))
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = Vec::new();
    file.take(LONGEST).read_to_end(&mut text).ok()?;
    app_id(&String::from_utf8_lossy(&text))
}

/// `name` of the group `[Application]`: the plain app id. A bare runtime has `[Runtime]` instead.
pub fn app_id(info: &str) -> Option<String> {
    let mut group = "";
    for line in info.lines().map(str::trim) {
        if line.starts_with('[') {
            group = line;
        } else if let Some((key, value)) = line.split_once('=') {
            if group == "[Application]" && key.trim_end() == "name" {
                let id = value.trim_start();
                return Some(id.to_owned()).filter(|id| !id.is_empty());
            }
        }
    }
    None
}
