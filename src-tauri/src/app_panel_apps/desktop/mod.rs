//! The applications of a Linux desktop: `.desktop` files, the default application of an address and
//! the checks an app of the dock has to pass. Every function takes the folders as a value
//! (`XdgEnv`), starts nothing and never uses a shell.

use std::path::{Path, PathBuf};

mod entry;
mod icon;
mod xdg;

pub use entry::*;
pub use xdg::*;

const NOT_INSTALLED: &str = "Choose the .desktop file of an installed app";

/// Syntax of an acceptable path: absolute, no `.`, `..` or empty part, no control character, and
/// a `.desktop` file.
pub fn check_desktop_syntax(raw: &str) -> Result<(), String> {
    if raw.chars().any(char::is_control) {
        return Err("The path contains characters that are not allowed".to_owned());
    }
    let Some(below) = raw.strip_prefix('/') else {
        return Err(NOT_INSTALLED.to_owned());
    };
    if below.split('/').any(|s| matches!(s, "" | "." | "..")) {
        return Err("The path must not contain relative parts".to_owned());
    }
    match file_name(below).strip_suffix(".desktop") {
        Some(stem) if !stem.is_empty() => Ok(()),
        _ => Err(NOT_INSTALLED.to_owned()),
    }
}

/// The apps the user can add to the dock: shown in the application menu and with a window of
/// their own, by name.
pub fn addable(env: &XdgEnv) -> Vec<DesktopEntry> {
    let mut apps = env.installed();
    apps.retain(|e| env.shown(e) && !e.terminal);
    apps.sort_by_key(|e| e.name.to_lowercase());
    apps
}

/// The installed app a picked or stored path stands for. The file has to be in one of the
/// desktop's own application folders (a downloaded `.desktop` file is refused), and the entry the
/// desktop itself would use for that id decides: an override in the user's folder wins.
pub fn installed_app(raw: &str, env: &XdgEnv) -> Result<DesktopEntry, String> {
    check_desktop_syntax(raw)?;
    let id = env.id_of(Path::new(raw)).ok_or(NOT_INSTALLED)?;
    let entry = env.installed().into_iter().find(|e| e.id == id);
    let entry = entry.ok_or("That app is not installed")?;
    if entry.terminal {
        return Err("That app runs in a terminal and has no window of its own".to_owned());
    }
    Ok(entry)
}

/// Check of a picked path: also one of `addable`.
pub fn pick_app(raw: &str, env: &XdgEnv) -> Result<DesktopEntry, String> {
    let app = installed_app(raw, env)?;
    let listed = addable(env).into_iter().any(|e| e.id == app.id);
    if listed {
        Ok(app)
    } else {
        Err("That app is not in the application menu".to_owned())
    }
}
