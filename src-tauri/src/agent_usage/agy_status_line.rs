//! Adds a status line to the user's Antigravity CLI settings, so `agy` reports its quota limits.
//!
//! Mirrors `status_line.rs` (Claude Code): happens only with explicit consent while "Agent usage"
//! is on. A status line the user wrote or changed is never replaced or removed. `stack_with_default`
//! is set to `true` so Antigravity CLI keeps rendering its built-in status line.

use super::agy_limits::{encode_capture_dir, CAPTURE_B64_FLAG, CAPTURE_FLAG, LIMITS_FILE};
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

fn is_cmd_unrepresentable(c: char) -> bool {
    c.is_control() || matches!(c, '"' | '%' | '!' | '<' | '>' | '|' | '*' | '?')
}

fn is_cmd_meta(c: char) -> bool {
    matches!(c, '&' | '^' | '(' | ')' | ',' | ';' | '=')
}

fn escape_cmd_meta(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if is_cmd_meta(ch) {
            out.push('^');
        }
        out.push(ch);
    }
    out
}

/// Builds a double-quote-free `cmd /c` command line that runs `exe` with `args` and forwards
/// piped stdin untouched, working identically whether `cmd /c` is started with ordinary argument
/// escaping (outer quotes added) or as a raw command line.
///
/// Caret-escaping spaces in the executable path itself (`C:\Program^ Files\...`) breaks `cmd`
/// lookup or splits `argv[0]` in `CommandLineToArgvW`, so paths containing spaces or `cmd`
/// metacharacters use `cd /d <caret-escaped-dir> && .\<exe-name> <args>`: `cd` accepts unquoted
/// spaces natively, never reads stdin, and `.\<exe-name>` avoids `PATH` hijacking and `argv[0]`
/// splitting.
pub(super) fn windows_cmd_for(exe: &str, args: &str) -> Option<String> {
    let exe_win = crate::display_path::strip_verbatim_prefix(exe).replace('/', "\\");
    if exe_win.is_empty() || exe_win.chars().any(is_cmd_unrepresentable) {
        return None;
    }
    if !exe_win.starts_with('@') && !exe_win.chars().any(|c| c.is_whitespace() || is_cmd_meta(c)) {
        return Some(format!("{exe_win} {args}"));
    }
    let (parent, name) = exe_win.rsplit_once('\\')?;
    if name.is_empty() || name.starts_with('@') || name.chars().any(char::is_whitespace) {
        return None;
    }
    let bytes = parent.as_bytes();
    let is_drive_dir = bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'\\');
    if !is_drive_dir || parent.chars().last().is_some_and(char::is_whitespace) {
        return None;
    }
    let parent_dir = if parent.len() == 2 { format!("{parent}\\") } else { parent.to_owned() };
    Some(format!("cd /d {} && .\\{} {args}", escape_cmd_meta(&parent_dir), escape_cmd_meta(name)))
}

/// The command line Antigravity CLI runs via `sh -c` on POSIX or `cmd /c` on Windows.
/// On Windows the command line contains no double quotes (so it works whether `agy` passes it as
/// an escaped argument or raw command line), avoids PowerShell, and passes the data folder as
/// unpadded URL-safe base64 of its UTF-8 path. `None` when a path cannot be represented safely.
pub(super) fn capture_command(exe: &str, dir: &str, windows: bool) -> Option<String> {
    if !windows {
        let quote = |text: &str| format!("'{}'", text.replace('\'', r"'\''"));
        return Some(format!("{} {CAPTURE_FLAG} {}", quote(exe), quote(dir)));
    }
    let dir_win = crate::display_path::strip_verbatim_prefix(dir).replace('/', "\\");
    let encoded_dir = encode_capture_dir(&dir_win)?;
    windows_cmd_for(exe, &format!("{CAPTURE_B64_FLAG} {encoded_dir}"))
}

/// Whether `line` is yerminal's own Antigravity entry, allowing for Antigravity CLI's startup
/// normalization that strips keys equal to their default values (e.g. `"type": "command"`).
/// `stack_with_default: true` is non-default and must still be present; removing it or setting it
/// to `false` makes the entry the user's own.
pub(super) fn is_own_entry(line: &Value, expected_command: &str) -> bool {
    let Some(map) = line.as_object() else { return false };
    if map.get("command").and_then(Value::as_str) != Some(expected_command) {
        return false;
    }
    if map.get("stack_with_default").and_then(Value::as_bool) != Some(true) {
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
    let simplified_dir = crate::display_path::simplified(dir);
    let command = exe
        .to_str()
        .zip(simplified_dir.to_str())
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
