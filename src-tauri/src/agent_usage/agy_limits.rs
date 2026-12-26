//! Antigravity CLI (`agy`) quota limits, captured from the JSON `agy` pipes to its status line command.
//!
//! The capture side is the yerminal executable itself, started by `agy` as
//! `--agy-usage-capture <folder>`: no window and no Tauri. It keeps only the 5-hour and weekly
//! percentages, their reset times, and the time of writing, dropping everything else in the input
//! (including email, conversation id, title, paths, and model details). It prints nothing and
//! ignores every failure, so `agy` never notices it.

use super::agy_status_line::is_on;
use super::claude_limits::{write_atomic, MAX_INPUT_BYTES};
use super::report::{remaining_window, LimitSnapshot, LimitWindow};
use super::types::CodexRateWindow;
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{IsTerminal, Read};
use std::path::{Path, PathBuf};

pub const CAPTURE_FLAG: &str = "--agy-usage-capture";
/// The last known Antigravity limits, next to the record that switches capture on.
pub const LIMITS_FILE: &str = "agy-limits.json";
const FIVE_HOUR_MINUTES: u64 = 300;
const WEEK_MINUTES: u64 = 10_080;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AgyWindow {
    pub used_percentage: f64,
    /// Unix seconds, when reported by `reset_time` or `reset_in_seconds`.
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct AgyLimits {
    pub five_hour: Option<AgyWindow>,
    pub seven_day: Option<AgyWindow>,
    /// When the values last changed, in Unix seconds.
    pub written_at: i64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BucketKind {
    FiveHour,
    SevenDay,
}

fn classify_bucket(key_lower: &str) -> Option<BucketKind> {
    if key_lower.contains("5h")
        || key_lower.contains("5-hour")
        || key_lower.contains("5_hour")
        || key_lower.contains("five_hour")
        || key_lower.contains("five-hour")
    {
        return Some(BucketKind::FiveHour);
    }
    if key_lower.contains("weekly")
        || key_lower.contains("week")
        || key_lower.contains("7d")
        || key_lower.contains("7-day")
        || key_lower.contains("seven_day")
        || key_lower.contains("seven-day")
    {
        return Some(BucketKind::SevenDay);
    }
    None
}

fn active_model_family(value: &Value) -> Option<String> {
    let id = value.get("model")?.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let family = id
        .split(['-', '_', ' ', '/'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    (!family.is_empty()).then_some(family)
}

fn parse_bucket_window(entry: &Value, now: i64) -> Option<AgyWindow> {
    if entry.get("disabled").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let remaining = entry
        .get("remaining_fraction")?
        .as_f64()
        .filter(|frac| frac.is_finite() && (0.0..=1.0).contains(frac))?;
    let used_percentage = (((1.0 - remaining) * 10_000.0).round() / 100.0).clamp(0.0, 100.0);
    let from_rfc3339 = entry
        .get("reset_time")
        .and_then(Value::as_str)
        .and_then(|ts| DateTime::parse_from_rfc3339(ts).ok())
        .map(|dt| dt.timestamp())
        .filter(|&ts| ts > 0);
    let resets_at = from_rfc3339.or_else(|| {
        entry
            .get("reset_in_seconds")
            .and_then(Value::as_f64)
            .filter(|secs| secs.is_finite() && *secs >= 0.0)
            .map(|secs| now.saturating_add(secs.round() as i64))
            .filter(|&ts| ts > 0)
    });
    Some(AgyWindow { used_percentage, resets_at })
}

struct Candidate<'a> {
    key_lower: String,
    window: AgyWindow,
    matches_active: bool,
    is_gemini: bool,
    raw_key: &'a str,
}

fn better_candidate(next: &Candidate<'_>, current: &Candidate<'_>) -> bool {
    if next.matches_active != current.matches_active {
        return next.matches_active;
    }
    if (next.window.used_percentage - current.window.used_percentage).abs() > f64::EPSILON {
        return next.window.used_percentage > current.window.used_percentage;
    }
    if next.is_gemini != current.is_gemini {
        return next.is_gemini;
    }
    next.key_lower < current.key_lower || (next.key_lower == current.key_lower && next.raw_key < current.raw_key)
}

/// The quota limits in an Antigravity status line payload; `None` when broken or holding no usable window.
pub fn parse_status_input(input: &[u8], now: i64) -> Option<AgyLimits> {
    let value: Value = serde_json::from_slice(input).ok()?;
    let quota = value.get("quota")?.as_object()?;
    let family = active_model_family(&value);

    let mut best_5h: Option<Candidate<'_>> = None;
    let mut best_7d: Option<Candidate<'_>> = None;

    for (raw_key, entry) in quota {
        let key_lower = raw_key.to_ascii_lowercase();
        let Some(kind) = classify_bucket(&key_lower) else { continue };
        let Some(window) = parse_bucket_window(entry, now) else { continue };
        let candidate = Candidate {
            matches_active: family.as_deref().is_some_and(|fam| key_lower.starts_with(fam)),
            is_gemini: key_lower.starts_with("gemini"),
            key_lower,
            window,
            raw_key,
        };
        let slot = match kind {
            BucketKind::FiveHour => &mut best_5h,
            BucketKind::SevenDay => &mut best_7d,
        };
        if slot.as_ref().is_none_or(|current| better_candidate(&candidate, current)) {
            *slot = Some(candidate);
        }
    }

    let five_hour = best_5h.map(|c| c.window);
    let seven_day = best_7d.map(|c| c.window);
    (five_hour.is_some() || seven_day.is_some()).then_some(AgyLimits { five_hour, seven_day, written_at: now })
}

/// Several sessions report the same account, and an idle one may repeat an old reading: within one
/// window the highest use wins, and a finished window never replaces a later one.
fn newer(stored: Option<AgyWindow>, incoming: Option<AgyWindow>, now: i64) -> Option<AgyWindow> {
    match (stored, incoming) {
        (Some(old), Some(new)) if old.resets_at.is_some() && old.resets_at == new.resets_at => {
            Some(if old.used_percentage > new.used_percentage { old } else { new })
        }
        (Some(old), Some(new))
            if new.resets_at.is_some_and(|nr| nr <= now)
                && old.resets_at.is_some_and(|or| new.resets_at.is_some_and(|nr| or > nr)) =>
        {
            Some(old)
        }
        (_, Some(new)) => Some(new),
        (old, None) => old,
    }
}

fn read_limits(path: &Path) -> Option<AgyLimits> {
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(MAX_INPUT_BYTES).read_to_end(&mut bytes).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Stores the limits found in `input`. Does nothing while the Antigravity status line is off.
pub(super) fn capture(dir: &Path, input: impl Read, now: i64) -> Option<()> {
    if !is_on(dir) {
        return None;
    }
    let mut bytes = Vec::new();
    input.take(MAX_INPUT_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_INPUT_BYTES {
        return None;
    }
    let incoming = parse_status_input(&bytes, now)?;
    let path = dir.join(LIMITS_FILE);
    let stored = read_limits(&path).unwrap_or_default();
    let merged = AgyLimits {
        five_hour: newer(stored.five_hour, incoming.five_hour, now),
        seven_day: newer(stored.seven_day, incoming.seven_day, now),
        written_at: now,
    };
    if (merged.five_hour, merged.seven_day) == (stored.five_hour, stored.seven_day) {
        return Some(());
    }
    write_atomic(&path, &serde_json::to_vec(&merged).ok()?).ok()
}

/// `[exe, --agy-usage-capture, <folder>]` -> folder.
pub fn parse_capture_args(args: &[String]) -> Option<PathBuf> {
    (args.get(1).map(String::as_str) == Some(CAPTURE_FLAG)).then(|| args.get(2).map(PathBuf::from))?
}

/// Capture body: reads standard input, stores the limits, never reports a failure.
pub fn run_capture(dir: &Path) {
    let stdin = std::io::stdin();
    if !stdin.is_terminal() {
        let _ = capture(dir, stdin.lock(), chrono::Utc::now().timestamp());
    }
}

/// The stored limits as the report shows them; a finished window has no percentage.
pub(super) fn stored_limits(path: &Path, now_ms: i64) -> Option<LimitSnapshot> {
    let limits = read_limits(path)?;
    let report = |window: Option<AgyWindow>, window_minutes| -> Option<LimitWindow> {
        let AgyWindow { used_percentage: used_percent, resets_at } = window?;
        Some(remaining_window(CodexRateWindow { used_percent, window_minutes, resets_at }, now_ms))
    };
    let primary = report(limits.five_hour, FIVE_HOUR_MINUTES);
    let secondary = report(limits.seven_day, WEEK_MINUTES);
    (primary.is_some() || secondary.is_some()).then_some(LimitSnapshot {
        primary,
        secondary,
        observed_at_ms: limits.written_at.saturating_mul(1000),
    })
}
