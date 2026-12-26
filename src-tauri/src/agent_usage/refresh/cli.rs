//! CLI lookup for on-demand usage refresh.
//!
//! Starts from the configured `agents.toml` profile command (falling back to the default binary
//! name) and reuses `crate::terminal::resolve_agent_program`. When an app launched from the
//! desktop has a short `PATH`, checks a small list of standard user CLI install directories and
//! prepends the resolved directory to the child's `PATH` so `#!/usr/bin/env node` shims find
//! their sibling runtime.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use super::{RefreshError, RefreshTool};

/// Resolved executable and optional `PATH` override for spawning it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedCli {
    pub executable: PathBuf,
    pub path_env: Option<OsString>,
}

/// Resolves the official CLI for `tool` using the user's `agents.toml` profile, `PATH`, and
/// standard per-user fallback directories.
pub fn resolve_cli(app: &AppHandle, tool: RefreshTool) -> Result<ResolvedCli, RefreshError> {
    let command = crate::terminal::find_agent_profile(app, tool.profile_id())
        .ok()
        .flatten()
        .map(|profile| profile.command)
        .filter(|cmd| !cmd.trim().is_empty())
        .unwrap_or_else(|| tool.default_command().to_owned());

    if let Ok(found) = crate::terminal::resolve_agent_program(&command) {
        let executable = PathBuf::from(found);
        let path_env = child_path_env(&executable, std::env::var_os("PATH").as_deref());
        return Ok(ResolvedCli { executable, path_env });
    }

    let home = app.path().home_dir().ok();
    let extra_dirs = fallback_dirs(
        home.as_deref(),
        std::env::var_os("NVM_DIR").as_deref(),
        std::env::var_os("APPDATA").as_deref(),
        std::env::var_os("LOCALAPPDATA").as_deref(),
        std::env::var_os("NVM_SYMLINK").as_deref(),
    );
    let pathext = std::env::var("PATHEXT").ok();
    let executable = find_in_dirs(&command, &extra_dirs, pathext.as_deref(), cfg!(windows))
        .ok_or(RefreshError::CliNotFound(tool))?;
    let path_env = child_path_env(&executable, std::env::var_os("PATH").as_deref());
    Ok(ResolvedCli { executable, path_env })
}

/// Prepends `executable`'s parent directory to `PATH` when it is not already listed, so shims
/// such as `#!/usr/bin/env node` resolve their sibling runtime even under a short desktop `PATH`.
pub fn child_path_env(executable: &Path, current_path: Option<&OsStr>) -> Option<OsString> {
    let parent = executable.parent().filter(|dir| !dir.as_os_str().is_empty())?;
    let mut dirs: Vec<PathBuf> = current_path
        .map(|raw| std::env::split_paths(raw).collect())
        .unwrap_or_default();
    let already_present = dirs.iter().any(|dir| paths_match(dir, parent));
    if already_present {
        return current_path.map(OsStr::to_os_string);
    }
    dirs.insert(0, parent.to_path_buf());
    std::env::join_paths(dirs).ok()
}

fn paths_match(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

/// Searches `dirs` for `command` (or checks `command` directly if it already contains a path
/// separator). On Windows (`windows == true`), tries launchable `PATHEXT` extensions before the
/// bare name so an extensionless npm shell shim does not shadow `.cmd`.
pub(crate) fn find_in_dirs(
    command: &str,
    dirs: &[PathBuf],
    pathext: Option<&str>,
    windows: bool,
) -> Option<PathBuf> {
    let raw = PathBuf::from(command);
    if raw.is_absolute() || command.contains('/') || command.contains('\\') {
        return raw.is_file().then_some(raw);
    }
    let names = candidate_names(command, pathext, windows);
    for dir in dirs {
        for name in &names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Candidate file names for `command`, matching `terminal::launch` ordering on Windows.
pub(crate) fn candidate_names(command: &str, pathext: Option<&str>, windows: bool) -> Vec<String> {
    if !windows {
        return vec![command.to_owned()];
    }
    const LAUNCHABLE: [&str; 4] = [".com", ".exe", ".bat", ".cmd"];
    let pathext = pathext
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(".COM;.EXE;.BAT;.CMD");
    let mut names = Vec::new();
    for ext in pathext.split(';').map(str::trim) {
        let lower = ext.to_ascii_lowercase();
        if !LAUNCHABLE.contains(&lower.as_str()) {
            continue;
        }
        let name = format!("{command}{lower}");
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names.push(command.to_owned());
    names
}

/// Standard user CLI directories checked only when `command` is not found on `PATH`.
pub(super) fn fallback_dirs(
    home: Option<&Path>,
    nvm_dir: Option<&OsStr>,
    appdata: Option<&OsStr>,
    local_appdata: Option<&OsStr>,
    nvm_symlink: Option<&OsStr>,
) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if cfg!(windows) {
        if let Some(appdata) = appdata.filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(home) = home {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join(".gemini").join("antigravity-cli").join("bin"));
            dirs.push(home.join(".cargo").join("bin"));
            dirs.push(home.join(".volta").join("bin"));
        }
        if let Some(symlink) = nvm_symlink.filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(symlink));
        }
        if let Some(local) = local_appdata.filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(local).join("Programs"));
        }
        return dirs;
    }

    if let Some(home) = home {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".gemini").join("antigravity-cli").join("bin"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(home.join(".pnpm"));
        dirs.push(home.join(".volta").join("bin"));
        dirs.push(home.join(".fnm").join("current").join("bin"));
        dirs.push(home.join(".asdf").join("shims"));
        dirs.push(home.join(".mise").join("shims"));
        dirs.push(home.join(".cargo").join("bin"));
    }
    let nvm_root = nvm_dir
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".nvm")));
    if let Some(root) = nvm_root {
        dirs.extend(nvm_node_bins(&root.join("versions").join("node")));
    }
    dirs.push(PathBuf::from("/usr/local/bin"));
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs
}

/// Lists `<nvm_versions_node>/<ver>/bin` directories sorted newest semantic version first.
pub(crate) fn nvm_node_bins(versions_dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(versions_dir) else {
        return Vec::new();
    };
    let mut versions: Vec<((u64, u64, u64), String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let bin = entry.path().join("bin");
            if !bin.is_dir() {
                return None;
            }
            Some((parse_semver_key(&name), name, bin))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    versions.into_iter().map(|(_, _, path)| path).collect()
}

fn parse_semver_key(name: &str) -> (u64, u64, u64) {
    let trimmed = name.trim_start_matches(['v', 'V']);
    let mut parts = trimmed
        .split('.')
        .map(|part| {
            part.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .unwrap_or(0)
        });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}
