//! Adds a status line to the user's Antigravity CLI settings, so `agy` reports its quota limits.
//!
//! Mirrors `status_line.rs` (Claude Code): happens only with explicit consent while "Agent usage"
//! is on. A status line the user wrote or changed is never replaced or removed. `stack_with_default`
//! is set to `true` so Antigravity CLI keeps rendering its built-in status line.

use super::agy_limits::{CAPTURE_FLAG, LIMITS_FILE};
use super::settings_text::{with_agy_status_line, without_status_line};
use super::status_line::{
    busy, data_folder, read_record_file, read_settings, replace_settings, status_line, store_record_file,
    Record, StatusLineReport, StatusLineState, ATTEMPTS,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub(super) const RECORD_FILE: &str = "agy-status-line.json";

fn read_record(dir: &Path) -> Option<Record> {
    read_record_file(dir, RECORD_FILE)
}

fn store_record(dir: &Path, record: Option<&Record>) -> Result<(), String> {
    store_record_file(dir, RECORD_FILE, record)
}

/// Whether captured Antigravity limits may be stored.
pub(super) fn is_on(dir: &Path) -> bool {
    read_record(dir).is_some_and(|record| record.on)
}

/// Antigravity CLI's user settings file: `~/.gemini/antigravity-cli/settings.json` on POSIX and
/// `%USERPROFILE%\.gemini\antigravity-cli\settings.json` on Windows.
pub(super) fn settings_path(home: &Path) -> PathBuf {
    home.join(".gemini").join("antigravity-cli").join("settings.json")
}

/// Pure string-level settings path builder for cross-OS unit tests.
#[cfg(test)]
pub(super) fn settings_path_str(home: &str, windows: bool) -> String {
    let sep = if windows { "\\" } else { "/" };
    let trimmed = home.trim_end_matches(['/', '\\']);
    format!("{trimmed}{sep}.gemini{sep}antigravity-cli{sep}settings.json")
}

/// The command line Antigravity CLI runs via `sh -c` on POSIX or `cmd /c` on Windows.
/// On Windows, plain paths go bare with backslashes (so `cmd.exe` does not treat `/` as a switch);
/// paths with spaces or safe punctuation go through `powershell.exe -NoProfile -Command` (starting
/// without a quote avoids `cmd /c` quote-stripping). `None` when a path holds an unsafe character.
pub(super) fn capture_command(exe: &str, dir: &str, windows: bool) -> Option<String> {
    if !windows {
        let quote = |text: &str| format!("'{}'", text.replace('\'', r"'\''"));
        return Some(format!("{} {CAPTURE_FLAG} {}", quote(exe), quote(dir)));
    }
    let (exe_win, dir_win) = (exe.replace('/', "\\"), dir.replace('/', "\\"));
    let only_bare = |extra: &str| exe_win.chars().chain(dir_win.chars()).all(|c| c.is_alphanumeric() || extra.contains(c));
    if only_bare(r"\:._-") {
        return Some(format!("{exe_win} {CAPTURE_FLAG} {dir_win}"));
    }
    let (exe_ps, dir_ps) = (exe.replace('\\', "/"), dir.replace('\\', "/"));
    let only_ps = |extra: &str| exe_ps.chars().chain(dir_ps.chars()).all(|c| c.is_alphanumeric() || extra.contains(c));
    if only_ps("/:._- ~()+,@#=[]{}") {
        Some(format!("powershell.exe -NoProfile -Command \"& '{exe_ps}' {CAPTURE_FLAG} '{dir_ps}'\""))
    } else {
        None
    }
}

/// Whether `line` is yerminal's own Antigravity entry, allowing for Antigravity CLI's startup
/// normalization that strips keys equal to their default values (e.g. `"type": "command"`).
pub(super) fn is_own_entry(line: &Value, expected_command: &str) -> bool {
    let Some(map) = line.as_object() else { return false };
    if map.get("command").and_then(Value::as_str) != Some(expected_command) {
        return false;
    }
    map.iter().all(|(key, val)| match key.as_str() {
        "command" => true,
        "type" => val.as_str() == Some("command"),
        "stack_with_default" => val.as_bool() == Some(true),
        "enabled" => val.as_bool() == Some(true),
        "padding" => val.as_u64() == Some(0),
        _ => false,
    })
}

/// Takes yerminal's own entry out again. Without a record nothing was written, and nothing is read.
fn switch_off(dir: &Path) -> Result<(), String> {
    let Some(record) = read_record(dir) else {
        return store_record(dir, None);
    };
    let path = &record.settings_file;
    let remove = || {
        for _ in 0..ATTEMPTS {
            let Some(text) = read_settings(path)? else { return Ok(()) };
            let Some(current) = status_line(path, &text)? else { return Ok(()) };
            if !is_own_entry(&current, &record.command) {
                return Ok(());
            }
            let edited = without_status_line(&text).ok_or_else(|| format!("yerminal could not edit {}.", path.display()))?;
            if replace_settings(path, Some(&text), &edited)? {
                return Ok(());
            }
        }
        Err(busy(path))
    };
    match remove() {
        Ok(()) => store_record(dir, None),
        Err(error) => {
            store_record(dir, Some(&Record { on: false, ..record.clone() }))?;
            Err(error)
        }
    }
}

fn switch_on(dir: &Path, settings: &Path, exe: &Path) -> Result<StatusLineState, String> {
    let exe = crate::display_path::simplified(exe);
    let command = exe
        .to_str()
        .zip(dir.to_str())
        .and_then(|(exe, dir)| capture_command(exe, dir, cfg!(windows)))
        .ok_or("The folder yerminal is installed in has a character that a status line command cannot hold.")?;
    let mut record = read_record(dir);
    if record.as_ref().is_some_and(|record| record.settings_file != settings) {
        switch_off(dir)?;
        record = None;
    }
    let wanted = Record { settings_file: settings.to_owned(), command, on: true };

    for _ in 0..ATTEMPTS {
        let text = read_settings(settings)?;
        let current = text.as_deref().map(|text| status_line(settings, text)).transpose()?.flatten();
        match &current {
            Some(line) if is_own_entry(line, &wanted.command) => {
                store_record(dir, Some(&wanted))?;
                return Ok(StatusLineState::Active);
            }
            // The entry of an earlier yerminal location is brought up to date below.
            Some(line) if record.as_ref().is_some_and(|record| is_own_entry(line, &record.command)) => {}
            Some(line) => {
                // Changed by the user, yet it still runs yerminal: it works and stays theirs.
                let enabled = line.get("enabled").and_then(Value::as_bool) != Some(false);
                let calls_capture = enabled
                    && line.get("command").and_then(Value::as_str).is_some_and(|cmd| cmd.contains(CAPTURE_FLAG));
                store_record(dir, calls_capture.then_some(&wanted))?;
                return Ok(if calls_capture { StatusLineState::Active } else { StatusLineState::Own });
            }
            None if record.as_ref().is_some_and(|record| record.on) => return Ok(StatusLineState::Removed),
            None => {}
        }
        let edited = with_agy_status_line(text.as_deref().unwrap_or("{}\n"), &wanted.command)
            .ok_or_else(|| format!("yerminal could not edit {}.", settings.display()))?;
        store_record(dir, Some(&wanted))?;
        match replace_settings(settings, text.as_deref(), &edited) {
            Ok(true) => return Ok(StatusLineState::Active),
            Ok(false) => store_record(dir, record.as_ref())?,
            Err(error) => {
                store_record(dir, record.as_ref())?;
                return Err(error);
            }
        }
    }
    Err(busy(settings))
}

/// Brings the Antigravity CLI settings in line with `on`.
pub(super) fn apply(dir: &Path, settings: &Path, exe: &Path, on: bool) -> Result<StatusLineState, String> {
    let state = if on { switch_on(dir, settings, exe) } else { switch_off(dir).map(|()| StatusLineState::Off) };
    if !on || matches!(state, Ok(StatusLineState::Own | StatusLineState::Removed)) {
        let _ = std::fs::remove_file(dir.join(LIMITS_FILE));
    }
    state
}

/// [`apply`] for the running app.
pub fn configure(app: &AppHandle, on: bool) -> StatusLineReport {
    static RUNNING: Mutex<()> = Mutex::new(());
    let _running = RUNNING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let settings = app
        .path()
        .home_dir()
        .map_err(|_| "Home folder is unavailable".to_owned())
        .map(|home| settings_path(&home));
    let result = settings.clone().and_then(|settings| {
        let dir = data_folder(app).ok_or("Data folder is unavailable")?;
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        apply(&dir, &settings, &exe, on)
    });
    StatusLineReport {
        state: *result.as_ref().unwrap_or(&StatusLineState::Failed),
        settings_file: settings.ok().map(|path| path.display().to_string()),
        error: result.err(),
    }
}
