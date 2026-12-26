use super::*;
use serde::Deserialize;

/// The title strip Chromium draws above the page of an app window on Wayland, in desktop units.
/// Nothing on the desktop tells its height, it was measured.
const APP_STRIP: i32 = 22;

#[derive(Deserialize)]
struct Listed {
    id: u64,
    pid: i64,
    wayland: bool,
    instance: String,
    class: String,
    title: String,
    sandbox: Option<String>,
    frame: Quad,
    normal: bool,
    visible: bool,
    minimized: bool,
    maximized: bool,
    fullscreen: bool,
    moving: bool,
}

/// The answer of `List`, without windows whose id does not fit.
pub fn parse(json: &str) -> Result<Vec<WindowInfo>, HostError> {
    let listed: Vec<Listed> =
        serde_json::from_str(json).map_err(|e| HostError::Failed(e.to_string()))?;
    Ok(listed.into_iter().filter_map(info).collect())
}

fn info(w: Listed) -> Option<WindowInfo> {
    let id = WindowId::try_from(w.id).ok().filter(|id| *id != 0)?;
    // Chromium names its app windows after their address: `brave-example.org__a-Default`.
    let is_app = w.wayland && w.class.contains("__");
    Some(WindowInfo {
        id,
        pid: u32::try_from(w.pid).unwrap_or(0),
        class: if w.instance.is_empty() {
            w.class.clone()
        } else {
            w.instance
        },
        program_class: w.class,
        title: w.title,
        sandbox_id: w.sandbox.filter(|id| !id.is_empty()),
        frame: from_quad(w.frame),
        normal: w.normal,
        visible: w.visible,
        minimized: w.minimized,
        maximized: w.maximized,
        fullscreen: w.fullscreen,
        moving: w.moving,
        caption: if is_app && !w.fullscreen {
            APP_STRIP
        } else {
            0
        },
    })
}
