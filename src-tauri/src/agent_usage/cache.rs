//! Per-file usage state and the cache that keeps it between snapshots.

use super::parse::{parse_claude_line, parse_codex_line};
use super::types::{ClaudeEntry, CodexEvent, CodexTotals, RefreshedLimits, Source, TokenTotals};
use chrono::{NaiveDate, TimeZone};
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

#[derive(Debug, Default)]
pub struct CodexFileUsage {
    pub prev: Option<CodexTotals>,
    pub daily: BTreeMap<NaiveDate, TokenTotals>,
}

impl CodexFileUsage {
    /// `total_token_usage` is cumulative per session; the day's usage is the delta
    /// attributed to the day of the event. A decrease means a counter reset.
    pub fn apply<Tz: TimeZone>(&mut self, event: &CodexEvent, tz: &Tz) {
        let Some(current) = event.totals else { return };
        let delta = match self.prev {
            Some(prev) if current.total >= prev.total => CodexTotals {
                input: current.input.saturating_sub(prev.input),
                output: current.output.saturating_sub(prev.output),
                cached: current.cached.saturating_sub(prev.cached),
                total: current.total - prev.total,
            },
            _ => current,
        };
        self.prev = Some(current);
        let day = event.at.with_timezone(tz).date_naive();
        let entry = self.daily.entry(day).or_default();
        // Codex input_tokens includes the cached part; keep only the uncached input so
        // input + output + cache_read equals total.
        entry.input += delta.input.saturating_sub(delta.cached);
        entry.output += delta.output;
        entry.cache_read += delta.cached;
        entry.total += delta.total;
    }
}

#[derive(Debug, Default)]
pub struct TrackedFile {
    pub offset: u64,
    pub codex: CodexFileUsage,
    pub claude_by_id: HashMap<String, ClaudeEntry>,
    pub claude_anonymous: Vec<ClaudeEntry>,
}

impl TrackedFile {
    pub fn ingest_line<Tz: TimeZone>(&mut self, source: Source, line: &str, tz: &Tz) {
        match source {
            Source::Codex => {
                if !line.contains("token_count") {
                    return;
                }
                if let Some(event) = parse_codex_line(line) {
                    self.codex.apply(&event, tz);
                }
            }
            Source::Claude => {
                if !line.contains("\"usage\"") {
                    return;
                }
                let Some(event) = parse_claude_line(line) else { return };
                let entry = ClaudeEntry {
                    day: event.at.with_timezone(tz).date_naive(),
                    model: event.model,
                    tokens: event.tokens,
                };
                match event.message_id {
                    Some(id) => {
                        self.claude_by_id
                            .entry(id)
                            .and_modify(|existing| existing.absorb(&entry))
                            .or_insert(entry);
                    }
                    None => self.claude_anonymous.push(entry),
                }
            }
        }
    }
}

#[derive(Debug, Default)]
pub struct AgentUsageCache {
    pub files: HashMap<PathBuf, TrackedFile>,
    pub rate_tails: HashMap<PathBuf, (u64, Option<CodexEvent>)>,
    pub refreshed_codex: Option<RefreshedLimits>,
    pub refreshed_agy: Option<RefreshedLimits>,
    pub opens: u64,
}

#[derive(Debug, Clone)]
pub struct UsageRoots {
    pub codex: Vec<PathBuf>,
    pub claude: PathBuf,
    /// File with the last known Claude limits (see `claude_limits`).
    pub claude_limits: Option<PathBuf>,
    /// File with the last known Antigravity limits (see `agy_limits`).
    pub agy_limits: Option<PathBuf>,
}

/// Pure OS-aware check for whether `path` is absolute (drive or UNC root on Windows, `/` on POSIX).
pub(super) fn is_absolute_for_os(path: &str, windows: bool) -> bool {
    if !windows {
        return path.starts_with('/');
    }
    let bytes = path.as_bytes();
    let is_drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/');
    let is_unc = (path.starts_with(r"\\") || path.starts_with("//"))
        && path[2..].chars().next().is_some_and(|c| c != '\\' && c != '/');
    is_drive || is_unc
}

/// Resolves the Codex home folder: `CODEX_HOME` when set and absolute, otherwise `<home>/.codex`.
pub(super) fn codex_home_dir(codex_home: Option<&OsStr>, home: &Path) -> PathBuf {
    match codex_home.filter(|value| !value.is_empty()) {
        Some(value) => {
            let is_abs = value
                .to_str()
                .map_or_else(|| Path::new(value).is_absolute(), |text| is_absolute_for_os(text, cfg!(windows)));
            if is_abs {
                PathBuf::from(value)
            } else {
                home.join(".codex")
            }
        }
        None => home.join(".codex"),
    }
}

/// Pure string-level Codex home resolver for cross-OS unit tests.
#[cfg(test)]
pub(super) fn resolve_codex_home_str(codex_home: Option<&str>, home: &str, windows: bool) -> String {
    if let Some(value) = codex_home.filter(|v| !v.is_empty()) {
        if is_absolute_for_os(value, windows) {
            return value.to_owned();
        }
    }
    let sep = if windows { "\\" } else { "/" };
    let trimmed = home.trim_end_matches(['/', '\\']);
    format!("{trimmed}{sep}.codex")
}

impl UsageRoots {
    pub fn from_home(home: &Path) -> Self {
        Self::from_home_with_codex_home(home, None)
    }

    pub fn from_home_with_codex_home(home: &Path, codex_home: Option<&OsStr>) -> Self {
        let codex_root = codex_home_dir(codex_home, home);
        Self {
            codex: vec![
                codex_root.join("sessions"),
                codex_root.join("archived_sessions"),
            ],
            claude: home.join(".claude").join("projects"),
            claude_limits: None,
            agy_limits: None,
        }
    }

    /// Also reads the Claude and Antigravity limits stored in `folder`.
    pub fn with_data_folder(mut self, folder: Option<PathBuf>) -> Self {
        self.claude_limits = folder.as_ref().map(|folder| folder.join(super::claude_limits::LIMITS_FILE));
        self.agy_limits = folder.map(|folder| folder.join(super::agy_limits::LIMITS_FILE));
        self
    }
}
