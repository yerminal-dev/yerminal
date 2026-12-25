use super::files::{ExtensionFiles, FilesState, METADATA};
use super::settings::{self, Gsettings, ShellSettings};
use super::shell::{LoadedExtension, SessionShell, Shell, ShellFacts, HOST_VERSION};
use super::{GnomeSetup, SetupState};
use crate::app_panel::imp_linux::detect::{detect, SessionEnv, SessionKind};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

/// One change at a time, also when the user clicks twice.
static CHANGE: Mutex<()> = Mutex::new(());

/// The user's extension folder, settings and running shell; tests bring their own.
pub struct Setup<'a> {
    pub files: ExtensionFiles,
    pub settings: &'a dyn ShellSettings,
    pub shell: &'a dyn Shell,
}

/// The answer for a session where the extension plays no part; None on GNOME Wayland.
pub fn without_extension(env: &SessionEnv) -> Option<GnomeSetup> {
    match detect(env) {
        SessionKind::GnomeWayland => None,
        SessionKind::X11 => Some(GnomeSetup::not_needed()),
        SessionKind::Unsupported(why) => Some(GnomeSetup {
            state: SetupState::UnsupportedSession,
            detail: Some(why.to_string()),
            installed: false,
        }),
    }
}

pub fn status() -> GnomeSetup {
    with_setup(|setup| Ok(setup.status())).unwrap_or_else(|e| failure(e, false))
}

pub fn install() -> Result<GnomeSetup, String> {
    let _change = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    with_setup(|setup| setup.install())
}

pub fn remove() -> Result<GnomeSetup, String> {
    let _change = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    with_setup(|setup| setup.remove())
}

fn with_setup(run: impl FnOnce(Setup) -> Result<GnomeSetup, String>) -> Result<GnomeSetup, String> {
    if let Some(answer) = without_extension(&SessionEnv::read()) {
        return Ok(answer);
    }
    let var = |name| std::env::var_os(name).map(PathBuf::from);
    let data_home =
        data_home(var("XDG_DATA_HOME"), var("HOME")).ok_or("Your home folder was not found")?;
    run(Setup {
        files: ExtensionFiles::new(data_home),
        settings: &Gsettings,
        shell: &SessionShell,
    })
}

/// The specification says to ignore a relative XDG_DATA_HOME.
pub fn data_home(xdg: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    xdg.filter(|p| p.is_absolute()).or_else(|| {
        home.filter(|p| p.is_absolute())
            .map(|h| h.join(".local/share"))
    })
}

impl Setup<'_> {
    pub fn status(&self) -> GnomeSetup {
        let files = self.files.state();
        let state = |state| GnomeSetup {
            state,
            detail: None,
            installed: files != FilesState::Missing,
        };
        if let FilesState::Unusable(reason) = &files {
            return failure(reason.clone(), false);
        }
        let shell = self.shell.facts();
        if files == FilesState::Missing {
            return match unsupported(&shell) {
                Some(detail) => GnomeSetup {
                    detail: Some(detail),
                    ..state(SetupState::UnsupportedShell)
                },
                None => state(SetupState::NotInstalled),
            };
        }
        let switches = self
            .settings
            .extensions_off()
            .and_then(|off| Ok((off, settings::is_enabled(self.settings)?)));
        match switches {
            Err(reason) => failure(reason, true),
            Ok((true, _)) => state(SetupState::ExtensionsOff),
            Ok((_, false)) => state(SetupState::Disabled),
            Ok(_) => match running(&shell, files == FilesState::Different) {
                Ok(running) => state(running),
                Err(reason) => failure(reason, true),
            },
        }
    }

    pub fn install(&self) -> Result<GnomeSetup, String> {
        let shell = self.shell.facts();
        if let Some(reason) = unsupported(&shell) {
            return Err(reason);
        }
        // Files first: GNOME Shell must not be told about an extension that is not complete.
        self.files.install()?;
        settings::enable(self.settings)?;
        // A shell that loaded it earlier in this session starts it right away, but not at once.
        for _ in 0..10 {
            if shell.extension.is_none() || self.status().state == SetupState::Active {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Ok(self.status())
    }

    pub fn remove(&self) -> Result<GnomeSetup, String> {
        if let FilesState::Unusable(reason) = self.files.state() {
            return Err(reason);
        }
        settings::forget(self.settings)?;
        self.files.remove()?;
        Ok(self.status())
    }
}

/// The state of an installed extension that is turned on. `different`: its files are not the ones
/// of this yerminal. Only the answer of the extension itself can ask for an update: until it runs,
/// the next session comes first.
fn running(shell: &ShellFacts, different: bool) -> Result<SetupState, String> {
    match (shell.host_version, &shell.extension) {
        (Some(version), _) if different && version < HOST_VERSION => Ok(SetupState::UpdateRequired),
        // It runs and is not older; signing out would only start the same files again.
        (Some(_), _) if different => Ok(SetupState::Active),
        (Some(HOST_VERSION), _) => Ok(SetupState::Active),
        // The version from before the update still runs.
        (Some(_), _) => Ok(SetupState::SignOutRequired),
        (None, Some(LoadedExtension::Failed(reason))) => {
            Err(format!("GNOME could not start the extension: {reason}"))
        }
        (None, Some(LoadedExtension::OutOfDate)) => {
            Err("The extension does not support this GNOME version".to_owned())
        }
        (None, Some(LoadedExtension::Running)) => {
            Err("The extension is running but does not answer".to_owned())
        }
        (None, Some(LoadedExtension::Other) | None) => Ok(SetupState::SignOutRequired),
    }
}

/// Why this GNOME cannot load the extension. A shell that does not tell its version is not refused.
fn unsupported(shell: &ShellFacts) -> Option<String> {
    let version = shell.shell_version.as_deref()?;
    let metadata: serde_json::Value = serde_json::from_str(METADATA).ok()?;
    let supported = metadata["shell-version"].as_array()?;
    let names: Vec<&str> = supported.iter().filter_map(|v| v.as_str()).collect();
    if names.contains(&version.split('.').next()?) {
        return None;
    }
    Some(format!(
        "The Apps panel supports GNOME {} on Wayland; this is GNOME {version}",
        names.join(", ")
    ))
}

fn failure(reason: String, installed: bool) -> GnomeSetup {
    GnomeSetup {
        state: SetupState::Error,
        detail: Some(reason),
        installed,
    }
}
