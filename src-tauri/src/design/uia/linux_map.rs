//! Pure AT-SPI mapping and selection logic (Linux): AT-SPI roles to UIA control types,
//! WINDOW-relative coordinate conversion (scale factors and CSD shadows), and matching an
//! accessible application and toplevel to a hosted window.

use atspi::Role;

use super::tree::{screen_of, ScreenRect};
use crate::app_panel::{descends_from, Units};

const MAX_COORD: i32 = 100_000;

/// Maps an AT-SPI role to the matching UI Automation control type id (50000..=50040) so the rest
/// of the design pipeline (`role_name`, `chrome`, `index`) stays platform-free.
pub(crate) fn uia_control_type(role: Role) -> i32 {
    use Role::*;
    match role {
        Button | ToggleButton => 50000,
        Calendar | DateEditor => 50001,
        CheckBox => 50002,
        ComboBox | Autocomplete => 50003,
        Entry | PasswordText | Editbar => 50004,
        Link => 50005,
        Image | Icon | DesktopIcon | Animation | ImageMap | Canvas | DrawingArea | CHART => 50006,
        ListItem => 50007,
        List | ListBox | DescriptionList => 50008,
        Menu | PopupMenu => 50009,
        MenuBar => 50010,
        MenuItem | CheckMenuItem | RadioMenuItem | TearoffMenuItem => 50011,
        ProgressBar | LevelBar => 50012,
        RadioButton => 50013,
        ScrollBar => 50014,
        Slider | Dial | Rating => 50015,
        SpinButton => 50016,
        StatusBar | InfoBar => 50017,
        PageTabList => 50018,
        PageTab => 50019,
        Text | Label | Static | Paragraph | Heading | Caption | AcceleratorLabel | Footnote
        | BlockQuote | Comment | Definition | DescriptionTerm | DescriptionValue | Mark
        | ContentInsertion | ContentDeletion | Subscript | Superscript | Math | MathFraction
        | MathRoot | Timer => 50020,
        ToolBar => 50021,
        ToolTip => 50022,
        Tree => 50023,
        TreeItem => 50024,
        Grouping | Form | Section | Article | Landmark | Footer | Log | Marquee | Alert
        | Notification | Suggestion => 50026,
        TreeTable => 50028,
        TableRow | TableCell => 50029,
        DocumentFrame | DocumentWeb | DocumentText | DocumentSpreadsheet | DocumentPresentation
        | DocumentEmail | HTMLContainer | Page => 50030,
        PushButtonMenu => 50031,
        Frame | Dialog | Window | InternalFrame | FileChooser | ColorChooser | FontChooser
        | InputMethodWindow | Application | DesktopFrame => 50032,
        Panel | Filler | ScrollPane | SplitPane | Viewport | RootPane | LayeredPane | GlassPane
        | OptionPane | DirectoryPane | Embedded | Terminal => 50033,
        Header => 50034,
        ColumnHeader | RowHeader | TableColumnHeader | TableRowHeader => 50035,
        Table => 50036,
        TitleBar => 50037,
        Separator | Ruler => 50038,
        _ => 50025,
    }
}

/// Converts AT-SPI `CoordType::Window` extents into visible-frame-relative device pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CoordTransform {
    pub scale: f64,
    pub offset_x: i32,
    pub offset_y: i32,
}

impl CoordTransform {
    /// Builds a transform from the visible frame size (device pixels), main window scale, host
    /// units, the toplevel's window-relative extents, and optional direct-child extents (used to
    /// detect client-side shadow insets when the toplevel is larger than `outer`).
    pub fn from_window(
        outer: (i32, i32),
        scale: f64,
        units: Units,
        toplevel: Option<(i32, i32, i32, i32)>,
        child_extents: &[(i32, i32, i32, i32)],
    ) -> Self {
        let valid_scale = valid_scale(scale);
        let Some((tx, ty, tw, th)) = toplevel.filter(|e| valid_extents(*e)) else {
            let scale = if matches!(units, Units::Logical) {
                valid_scale
            } else {
                1.0
            };
            return Self {
                scale,
                offset_x: 0,
                offset_y: 0,
            };
        };
        let coord_scale = choose_scale(outer, (tw, th), valid_scale);
        let scaled = |v: i32| (f64::from(v) * coord_scale).round() as i32;
        let (mut offset_x, mut offset_y) = (scaled(tx), scaled(ty));
        let (tw_dev, th_dev) = (scaled(tw), scaled(th));
        // Client-side drop shadows inflate the toplevel's allocation beyond the visible frame.
        if tw_dev > outer.0 + 4 || th_dev > outer.1 + 4 {
            let (dx, dy) = shadow_from_children(child_extents, (tx, ty), coord_scale, outer)
                .unwrap_or(((tw_dev - outer.0).max(0) / 2, (th_dev - outer.1).max(0) / 2));
            offset_x += dx;
            offset_y += dy;
        }
        Self {
            scale: coord_scale,
            offset_x,
            offset_y,
        }
    }

    pub fn convert(&self, (x, y, w, h): (i32, i32, i32, i32)) -> Option<ScreenRect> {
        if !valid_extents((x, y, w, h)) {
            return None;
        }
        let map = |v: i32, off: i32| (f64::from(v) * self.scale).round() as i32 - off;
        let (left, top) = (map(x, self.offset_x), map(y, self.offset_y));
        let (right, bottom) = (map(x + w, self.offset_x), map(y + h, self.offset_y));
        (right > left && bottom > top).then_some(ScreenRect {
            left,
            top,
            right,
            bottom,
        })
    }
}

pub(crate) fn valid_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

fn valid_extents((x, y, w, h): (i32, i32, i32, i32)) -> bool {
    let range = -MAX_COORD..=MAX_COORD;
    w > 0 && h > 0 && w <= MAX_COORD && h <= MAX_COORD && range.contains(&x) && range.contains(&y)
}

pub(crate) fn choose_scale(outer: (i32, i32), toplevel: (i32, i32), scale: f64) -> f64 {
    if (scale - 1.0).abs() <= 0.01 {
        return 1.0;
    }
    let unscaled = (toplevel.0 - outer.0).abs() + (toplevel.1 - outer.1).abs();
    let scaled_w = (f64::from(toplevel.0) * scale).round() as i32;
    let scaled_h = (f64::from(toplevel.1) * scale).round() as i32;
    let scaled = (scaled_w - outer.0).abs() + (scaled_h - outer.1).abs();
    if scaled < unscaled {
        scale
    } else {
        1.0
    }
}

/// If direct children span the visible frame inset inside a CSD shadow, returns that inset.
fn shadow_from_children(
    children: &[(i32, i32, i32, i32)],
    origin: (i32, i32),
    scale: f64,
    outer: (i32, i32),
) -> Option<(i32, i32)> {
    let mut bounds: Option<(i32, i32, i32, i32)> = None;
    for &(x, y, w, h) in children {
        if !valid_extents((x, y, w, h)) {
            continue;
        }
        let s = |v: i32| (f64::from(v) * scale).round() as i32;
        let (l, t) = (s(x - origin.0), s(y - origin.1));
        let (r, b) = (s(x + w - origin.0), s(y + h - origin.1));
        bounds = Some(match bounds {
            None => (l, t, r, b),
            Some((bl, bt, br, bb)) => (bl.min(l), bt.min(t), br.max(r), bb.max(b)),
        });
    }
    let (l, t, r, b) = bounds?;
    let fits = l >= 0 && t >= 0 && ((r - l) - outer.0).abs() <= 8 && ((b - t) - outer.1).abs() <= 8;
    fits.then_some((l, t))
}

/// One accessible application registered on the AT-SPI bus.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AppCandidate {
    pub pid: Option<u32>,
}

/// Indices of applications matching `target_pid`, exact PID first then ancestor/descendant
/// (browsers and launchers). When `target_pid` is 0 (unknown), every application is returned.
pub(crate) fn pick_apps(
    target_pid: u32,
    candidates: &[AppCandidate],
    parent_of: &dyn Fn(u32) -> Option<u32>,
) -> Vec<usize> {
    if target_pid == 0 {
        return (0..candidates.len()).collect();
    }
    let (mut exact, mut related) = (Vec::new(), Vec::new());
    for (i, cand) in candidates.iter().enumerate() {
        let Some(pid) = cand.pid.filter(|p| *p != 0) else {
            continue;
        };
        if pid == target_pid {
            exact.push(i);
        } else if descends_from(pid, target_pid, parent_of)
            || descends_from(target_pid, pid, parent_of)
        {
            related.push(i);
        }
    }
    exact.extend(related);
    exact
}

/// One top-level accessible child of an application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToplevelCandidate {
    pub name: String,
    pub size: Option<(i32, i32)>,
    pub role: Role,
    pub visible: bool,
}

fn title_score(target: &str, candidate: &str) -> u8 {
    if target.is_empty() || candidate.is_empty() {
        return 0;
    }
    if candidate == target {
        return 3;
    }
    let (t, c) = (screen_of(target), screen_of(candidate));
    if !t.is_empty() && c == t {
        return 2;
    }
    u8::from(candidate.contains(target) || target.contains(candidate))
}

fn size_distance(target: (i32, i32), scale: f64, cand: Option<(i32, i32)>) -> i32 {
    let Some((cw, ch)) = cand.filter(|(w, h)| *w > 0 && *h > 0) else {
        return i32::MAX / 2;
    };
    let dev = (cw - target.0).abs().saturating_add((ch - target.1).abs());
    if !scale.is_finite() || (scale - 1.0).abs() <= 0.01 {
        return dev;
    }
    let lw = (f64::from(target.0) / scale).round() as i32;
    let lh = (f64::from(target.1) / scale).round() as i32;
    dev.min((cw - lw).abs().saturating_add((ch - lh).abs()))
}

/// Picks the toplevel best matching `target_title` and `target_size` (device pixels).
pub(crate) fn pick_toplevel(
    target_title: &str,
    target_size: (i32, i32),
    scale: f64,
    candidates: &[ToplevelCandidate],
) -> Option<usize> {
    candidates
        .iter()
        .enumerate()
        .max_by_key(|(_, c)| {
            let window = matches!(
                c.role,
                Role::Frame
                    | Role::Window
                    | Role::Dialog
                    | Role::FileChooser
                    | Role::ColorChooser
                    | Role::FontChooser
            );
            (
                title_score(target_title, &c.name),
                u8::from(window),
                u8::from(c.visible),
                std::cmp::Reverse(size_distance(target_size, scale, c.size)),
            )
        })
        .map(|(i, _)| i)
}
