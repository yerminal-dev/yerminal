//! yerminal's GNOME Shell extension: is it there, install it, remove it.
//!
//! On Wayland only the desktop can move the window of another program, so the Apps panel needs a
//! small extension inside GNOME Shell. `gnome_setup_install` runs only from the user's click on
//! "Allow"; nothing here is called at start-up, by an update or by the agent bridge.

use serde::Serialize;

#[cfg(target_os = "linux")]
mod files;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
mod settings;
#[cfg(all(test, target_os = "linux"))]
mod settings_tests;
#[cfg(target_os = "linux")]
mod shell;
#[cfg(all(test, target_os = "linux"))]
mod source_tests;
#[cfg(all(test, target_os = "linux"))]
mod tests;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SetupState {
    /// The session has a backend that needs no extension (X11).
    NotNeeded,
    /// No backend serves this desktop session, so the Apps panel stays off.
    UnsupportedSession,
    NotInstalled,
    /// Installed; GNOME Shell loads it (or its new version) with the next session.
    SignOutRequired,
    Active,
    /// The extension answers, with a version older than the one of this yerminal.
    UpdateRequired,
    /// Installed, but the user turned it off.
    Disabled,
    /// Installed, but the user turned off all extensions.
    ExtensionsOff,
    /// This GNOME version cannot load the extension.
    UnsupportedShell,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GnomeSetup {
    pub state: SetupState,
    /// The reason, for `UnsupportedSession`, `UnsupportedShell` and `Error`.
    pub detail: Option<String>,
    /// There is something to remove.
    pub installed: bool,
}

impl GnomeSetup {
    pub fn not_needed() -> Self {
        GnomeSetup {
            state: SetupState::NotNeeded,
            detail: None,
            installed: false,
        }
    }
}

/// Also tells the Apps panel whether this Linux session has a backend. Changes nothing.
#[tauri::command(async)]
pub fn gnome_setup_status() -> GnomeSetup {
    #[cfg(target_os = "linux")]
    return linux::status();
    #[cfg(not(target_os = "linux"))]
    GnomeSetup::not_needed()
}

/// Installs (or updates) the extension and turns it on. Only for the user's click on "Allow".
#[tauri::command(async)]
pub fn gnome_setup_install() -> Result<GnomeSetup, String> {
    #[cfg(target_os = "linux")]
    return linux::install();
    #[cfg(not(target_os = "linux"))]
    Ok(GnomeSetup::not_needed())
}

/// Turns the extension off and deletes its files.
#[tauri::command(async)]
pub fn gnome_setup_remove() -> Result<GnomeSetup, String> {
    #[cfg(target_os = "linux")]
    return linux::remove();
    #[cfg(not(target_os = "linux"))]
    Ok(GnomeSetup::not_needed())
}
