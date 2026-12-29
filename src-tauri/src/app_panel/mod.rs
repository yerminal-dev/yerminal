//! App panel: host an installed browser's `--app` window inside the right dock.
//!
//! The window belongs to the user's own browser process (default profile, accounts
//! signed in). Safety rules that everything below follows:
//! - the browser process is never killed; a hosted window is closed with WM_CLOSE only;
//! - every hosted window is released (clip region removed, original geometry restored) when a tab is dropped, when the main window is destroyed, when the app exits and from a panic hook;
//! - follow mode: the browser window stays top-level (no parent, no owner, style untouched). A
//!   40 ms loop keeps it on the dock box, hides it with the main window and keeps the main
//!   window directly below it in z-order.
//!
//! Geometry, window selection and bookkeeping are portable and unit tested; the Win32
//! work lives in `imp_windows`, the Linux work in `imp_linux` (behind its `LinuxHost` trait), and
//! `imp_other` is the error stub for every platform or desktop session without a backend.

use crate::app_panel_apps::{self, Launch};
use crate::app_panel_rescue::{self, RescueFile};
#[cfg(windows)]
use crate::app_panel_rescue::RescueWindow;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
mod capture;
mod commands;
mod free_plan;
mod geometry;
pub mod gnome_setup;
mod icon;
mod placement;
mod registry;
mod restore;
mod state;
mod types;
mod window_select;

#[cfg(windows)]
mod imp_windows;
#[cfg(windows)]
use imp_windows as imp;
#[cfg(target_os = "linux")]
mod imp_linux;
#[cfg(target_os = "linux")]
use imp_linux as imp;
#[cfg(target_os = "linux")]
pub(crate) use imp_linux::{
    active_window, clean_launch_env, rescue_x11_window, ActiveWindow, Units,
};
#[cfg(not(windows))]
mod imp_other;
#[cfg(not(any(windows, target_os = "linux")))]
use imp_other as imp;

pub use capture::*;
pub use commands::*;
pub use free_plan::*;
pub use geometry::*;
pub use icon::*;
pub use placement::*;
pub use registry::*;
pub use restore::*;
pub use state::*;
pub use types::*;
pub use window_select::*;

#[cfg(test)]
mod tests;
