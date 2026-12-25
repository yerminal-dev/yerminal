use super::launch::{launch_and_find, parent_of, start, LAUNCH_WAIT};
use super::*;
use crate::app_panel_apps::desktop::{
    file_name, flatpak_run, installed_app, program_index, DesktopEntry, XdgEnv,
};
use std::collections::HashMap;

/// Icons of the own apps opened so far, by id (a data URL).
static ICONS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub fn icon(id: &str) -> Option<String> {
    let icons = ICONS.lock().unwrap_or_else(|p| p.into_inner());
    icons.as_ref()?.get(id).cloned()
}

fn remember_icon(id: &str, png: Option<Vec<u8>>) {
    let mut icons = ICONS.lock().unwrap_or_else(|p| p.into_inner());
    let icons = icons.get_or_insert_default();
    match png {
        Some(png) => icons.insert(id.to_owned(), png_data_url(&png)),
        None => icons.remove(id),
    };
}

/// Starts one of the user's own apps and returns the window it opens. The stored path is checked
/// again: the app may have been removed or replaced since it was saved.
pub fn obtain(host: &dyn LinuxHost, own: &app_panel_apps::CustomApp) -> Result<WindowId, String> {
    let env = XdgEnv::read();
    let entry = installed_app(&own.exe_path, &env)?;
    remember_icon(&own.id, env.icon_png(&entry, MAX_ICON_SIDE as u32));
    let args = app_panel_apps::split_args(&own.args);
    let dir = Some(Path::new(&entry.dir)).filter(|d| d.is_dir());
    obtain_with(host, &env, &entry, args, LAUNCH_WAIT, &|argv| {
        start(argv, dir)
    })
}

pub fn obtain_with(
    host: &dyn LinuxHost,
    env: &XdgEnv,
    entry: &DesktopEntry,
    args: Vec<String>,
    wait: std::time::Duration,
    start: &dyn Fn(&[String]) -> Result<u32, String>,
) -> Result<WindowId, String> {
    let mut argv = entry.argv(None)?;
    argv.extend(args);
    let owner = Owner::of(env, entry, &argv);
    launch_and_find(
        host,
        wait,
        NO_OWN_WINDOW_MESSAGE,
        || start(&argv),
        |launched, top, info| {
            owner.has(top, info) || (top.pid != 0 && descends_from(top.pid, launched, &parent_of))
        },
    )
}

/// What tells an app's windows from those of every other program, besides the started process.
struct Owner {
    /// StartupWMClass and the desktop file name (the app id a Wayland app should use).
    classes: Vec<String>,
    /// StartupWMClass once more, for the class part of WM_CLASS. Empty for a browser: its site
    /// windows carry the same one, only the instance tells them from its own.
    program_class: String,
    /// Flatpak app id or snap name.
    sandbox: Option<String>,
    /// The program file, links resolved. Empty for interpreters and wrappers.
    exe: String,
}

/// Programs that run others: their file says nothing about which app a window belongs to.
const RUNNERS: [&str; 13] = [
    "bash", "sh", "dash", "zsh", "python", "java", "node", "electron", "perl", "ruby", "wine",
    "mono", "gjs",
];

impl Owner {
    fn of(env: &XdgEnv, entry: &DesktopEntry, argv: &[String]) -> Owner {
        let stem = entry.id.strip_suffix(".desktop").unwrap_or(&entry.id);
        let mut classes = vec![entry.wm_class.clone(), stem.to_owned()];
        classes.retain(|c| !c.is_empty());
        let program = argv.get(program_index(argv)).map_or("", String::as_str);
        let snap = program.strip_prefix("/snap/bin/");
        let snap = snap.map(|name| name.split('.').next().unwrap_or(name));
        let flatpak = flatpak_run(argv);
        let file = env.program_path(program);
        let file = file.and_then(|p| std::fs::canonicalize(p).ok());
        let exe = match (flatpak, snap, file) {
            (None, None, Some(path)) => path.to_string_lossy().into_owned(),
            _ => String::new(),
        };
        let name = file_name(&exe).trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
        let program_class = match browser::recognise(entry) {
            Some(_) => String::new(),
            None => entry.wm_class.clone(),
        };
        Owner {
            classes,
            program_class,
            sandbox: flatpak.or(snap).map(str::to_owned),
            exe: if RUNNERS.contains(&name) {
                String::new()
            } else {
                exe
            },
        }
    }

    fn has(&self, window: &TopWindow, info: &WindowInfo) -> bool {
        if let Some(id) = info.sandbox_id.as_deref().filter(|id| !id.is_empty()) {
            let own = self.sandbox.as_deref();
            return own == Some(id) || own.is_some() && id.split('_').next() == own;
        }
        let by_class = self
            .classes
            .iter()
            .any(|c| c.eq_ignore_ascii_case(&info.class));
        let by_program = !self.program_class.is_empty()
            && self.program_class.eq_ignore_ascii_case(&info.program_class);
        by_class || by_program || (!self.exe.is_empty() && self.exe == window.exe)
    }
}
