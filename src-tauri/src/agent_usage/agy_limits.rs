//! Antigravity CLI (`agy`) quota limits, captured from the JSON `agy` pipes to its status line command.
//!
//! The capture side is the yerminal executable itself, started by `agy` as
//! `--agy-usage-capture <folder>` (or `--agy-usage-capture-b64 <url-safe-base64>` on Windows): no
//! window and no Tauri. It keeps only per-family 5-hour and weekly percentages, their reset times,
//! the time of writing, and a short bucket family label (e.g. `gemini`, `claude`), dropping
//! everything else in the input (including email, conversation id, title, paths, and model details).
//! It prints nothing and ignores every failure, so `agy` never notices it.

use super::agy_status_line::is_on;
use super::claude_limits::{write_atomic, MAX_INPUT_BYTES};
use super::report::{remaining_window_at, LimitSnapshot, LimitWindow};
use super::types::CodexRateWindow;
use base64::Engine;
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{IsTerminal, Read};
use std::path::{Path, PathBuf};

pub const CAPTURE_FLAG: &str = "--agy-usage-capture";
/// Quote-free capture flag whose argument is the UTF-8 data folder in unpadded URL-safe base64.
pub const CAPTURE_B64_FLAG: &str = "--agy-usage-capture-b64";
/// The last known Antigravity limits, next to the record that switches capture on.
pub const LIMITS_FILE: &str = "agy-limits.json";
const FIVE_HOUR_MINUTES: u64 = 300;
const WEEK_MINUTES: u64 = 10_080;
const FIVE_HOUR_SECS: i64 = (FIVE_HOUR_MINUTES as i64) * 60;
const WEEK_SECS: i64 = (WEEK_MINUTES as i64) * 60;
/// Reset times within this tolerance are treated as the same window so `reset_in_seconds` jitter
/// does not look like a new window or rewrite the file on every tick.
const RESET_TOLERANCE_SECS: u64 = 60;
const MAX_FAMILY_LEN: usize = 24;
const MAX_STORED_FAMILIES: usize = 16;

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

#[derive(Debug, Clone, PartialEq)]
pub struct AgyFamilyReading {
    pub family: String,
    pub limits: AgyLimits,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct AgyLimitsFile {
    /// Per-family readings keyed by a short bucket family label so concurrent sessions using
    /// different model families do not overwrite or mix with each other.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    families: BTreeMap<String, AgyLimits>,
    /// Legacy top-level fields kept only for reading older `agy-limits.json` files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    five_hour: Option<AgyWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seven_day: Option<AgyWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    written_at: Option<i64>,
}

impl AgyLimitsFile {
    fn legacy_limits(&self) -> Option<AgyLimits> {
        (self.five_hour.is_some() || self.seven_day.is_some()).then_some(AgyLimits {
            five_hour: self.five_hour,
            seven_day: self.seven_day,
            written_at: self.written_at.unwrap_or(0),
        })
    }

    fn selected_limits(&self, now_ms: i64) -> Option<AgyLimits> {
        let now_secs = now_ms.div_euclid(1000);
        let best = self
            .families
            .iter()
            .filter(|(_, limits)| limits.five_hour.is_some() || limits.seven_day.is_some())
            .max_by(|(fam_a, a), (fam_b, b)| {
                has_live_window(**a, now_ms)
                    .cmp(&has_live_window(**b, now_ms))
                    .then_with(|| (a.written_at <= now_secs).cmp(&(b.written_at <= now_secs)))
                    .then_with(|| a.written_at.cmp(&b.written_at))
                    .then_with(|| (fam_a.as_str() == "gemini").cmp(&(fam_b.as_str() == "gemini")))
                    .then_with(|| fam_b.cmp(fam_a))
            })
            .map(|(_, limits)| *limits);
        best.or_else(|| self.legacy_limits())
    }
}

fn has_live_window(limits: AgyLimits, now_ms: i64) -> bool {
    let observed_at_ms = limits.written_at.saturating_mul(1000);
    let is_live = |window: Option<AgyWindow>, window_minutes| {
        window.is_some_and(|AgyWindow { used_percentage: used_percent, resets_at }| {
            !remaining_window_at(CodexRateWindow { used_percent, window_minutes, resets_at }, observed_at_ms, now_ms).ended
        })
    };
    is_live(limits.five_hour, FIVE_HOUR_MINUTES) || is_live(limits.seven_day, WEEK_MINUTES)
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

fn sanitize_family(raw: &str) -> Option<String> {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .take(MAX_FAMILY_LEN)
        .collect();
    let is_window_token = matches!(clean.as_str(), "" | "5h" | "5" | "five" | "7d" | "7" | "seven" | "week" | "weekly");
    (!is_window_token).then_some(clean)
}

fn bucket_family(key_lower: &str) -> String {
    let prefix = key_lower.split(['-', '_', ' ', '/']).next().unwrap_or("");
    sanitize_family(prefix).unwrap_or_else(|| "default".to_owned())
}

fn active_model_family(value: &Value) -> Option<String> {
    let id = value.get("model")?.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let first = id.split(['-', '_', ' ', '/']).next().unwrap_or("");
    sanitize_family(first)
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
    raw_key: &'a str,
}

fn better_candidate(next: &Candidate<'_>, current: &Candidate<'_>) -> bool {
    if (next.window.used_percentage - current.window.used_percentage).abs() > f64::EPSILON {
        return next.window.used_percentage > current.window.used_percentage;
    }
    next.key_lower < current.key_lower || (next.key_lower == current.key_lower && next.raw_key < current.raw_key)
}

fn busiest_used(five_hour: Option<AgyWindow>, seven_day: Option<AgyWindow>) -> f64 {
    five_hour
        .map(|w| w.used_percentage)
        .into_iter()
        .chain(seven_day.map(|w| w.used_percentage))
        .fold(-1.0_f64, f64::max)
}

/// The quota limits for the selected model family in an Antigravity status line payload;
/// `None` when broken or holding no usable window.
pub fn parse_status_input(input: &[u8], now: i64) -> Option<AgyFamilyReading> {
    let value: Value = serde_json::from_slice(input).ok()?;
    let quota = value.get("quota")?.as_object()?;
    let active = active_model_family(&value);

    let mut by_family: BTreeMap<String, (Option<Candidate<'_>>, Option<Candidate<'_>>)> = BTreeMap::new();
    for (raw_key, entry) in quota {
        let key_lower = raw_key.to_ascii_lowercase();
        let Some(kind) = classify_bucket(&key_lower) else { continue };
        let Some(window) = parse_bucket_window(entry, now) else { continue };
        let family = bucket_family(&key_lower);
        let candidate = Candidate { key_lower, window, raw_key };
        let entry = by_family.entry(family).or_default();
        let slot = match kind {
            BucketKind::FiveHour => &mut entry.0,
            BucketKind::SevenDay => &mut entry.1,
        };
        if slot.as_ref().is_none_or(|current| better_candidate(&candidate, current)) {
            *slot = Some(candidate);
        }
    }

    let chosen_family = active
        .filter(|fam| by_family.contains_key(fam))
        .or_else(|| {
            by_family
                .iter()
                .max_by(|(fam_a, (a5, a7)), (fam_b, (b5, b7))| {
                    let used_a = busiest_used(a5.as_ref().map(|c| c.window), a7.as_ref().map(|c| c.window));
                    let used_b = busiest_used(b5.as_ref().map(|c| c.window), b7.as_ref().map(|c| c.window));
                    used_a
                        .total_cmp(&used_b)
                        .then_with(|| (fam_a.as_str() == "gemini").cmp(&(fam_b.as_str() == "gemini")))
                        .then_with(|| fam_b.cmp(fam_a))
                })
                .map(|(fam, _)| fam.clone())
        })?;

    let (best_5h, best_7d) = by_family.remove(&chosen_family)?;
    let five_hour = best_5h.map(|c| c.window);
    let seven_day = best_7d.map(|c| c.window);
    (five_hour.is_some() || seven_day.is_some()).then_some(AgyFamilyReading {
        family: chosen_family,
        limits: AgyLimits { five_hour, seven_day, written_at: now },
    })
}

fn same_window(a: Option<i64>, b: Option<i64>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.abs_diff(b) <= RESET_TOLERANCE_SECS,
        _ => false,
    }
}

/// Several sessions report the same account, and an idle one may repeat an old reading: within one
/// window (matching reset time within tolerance) the highest use wins and the reset anchor stays
/// stable, and a finished window never replaces a later one.
fn newer(stored: Option<AgyWindow>, incoming: Option<AgyWindow>, now: i64) -> Option<AgyWindow> {
    match (stored, incoming) {
        (Some(old), Some(new)) if same_window(old.resets_at, new.resets_at) => {
            if new.used_percentage > old.used_percentage {
                Some(AgyWindow { used_percentage: new.used_percentage, resets_at: old.resets_at })
            } else {
                Some(old)
            }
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

fn prune_expired_null_reset(window: Option<AgyWindow>, observed_at: i64, window_secs: i64, now: i64) -> Option<AgyWindow> {
    window.filter(|w| w.resets_at.is_some() || observed_at.saturating_add(window_secs) > now)
}

fn read_limits_file(path: &Path) -> Option<AgyLimitsFile> {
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
    let reading = parse_status_input(&bytes, now)?;
    let path = dir.join(LIMITS_FILE);
    let mut file = read_limits_file(&path).unwrap_or_default();
    let stored = file.families.get(&reading.family).copied().unwrap_or_default();
    let stored_5h = prune_expired_null_reset(stored.five_hour, stored.written_at, FIVE_HOUR_SECS, now);
    let stored_7d = prune_expired_null_reset(stored.seven_day, stored.written_at, WEEK_SECS, now);
    let merged = AgyLimits {
        five_hour: newer(stored_5h, reading.limits.five_hour, now),
        seven_day: newer(stored_7d, reading.limits.seven_day, now),
        written_at: now,
    };
    if file.families.contains_key(&reading.family)
        && (merged.five_hour, merged.seven_day) == (stored.five_hour, stored.seven_day)
    {
        return Some(());
    }
    file.families.insert(reading.family, merged);
    while file.families.len() > MAX_STORED_FAMILIES {
        let Some(oldest) = file
            .families
            .iter()
            .min_by_key(|(fam, limits)| (limits.written_at, fam.as_str()))
            .map(|(fam, _)| fam.clone())
        else {
            break;
        };
        file.families.remove(&oldest);
    }
    file.five_hour = None;
    file.seven_day = None;
    file.written_at = None;
    write_atomic(&path, &serde_json::to_vec(&file).ok()?).ok()
}

/// Encodes a UTF-8 folder path as unpadded URL-safe base64 (`[A-Za-z0-9_-]`) for quote-free `cmd /c`.
pub(super) fn encode_capture_dir(dir: &str) -> Option<String> {
    (!dir.is_empty() && !dir.contains('\0'))
        .then(|| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(dir.as_bytes()))
}

/// Decodes a folder path produced by [`encode_capture_dir`].
pub(super) fn decode_capture_dir(encoded: &str) -> Option<PathBuf> {
    if encoded.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(encoded).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    (!text.is_empty() && !text.contains('\0')).then(|| PathBuf::from(text))
}

/// `[exe, --agy-usage-capture, <folder>]` or `[exe, --agy-usage-capture-b64, <b64>]` -> folder.
pub fn parse_capture_args(args: &[String]) -> Option<PathBuf> {
    let value = args.get(2)?;
    match args.get(1).map(String::as_str)? {
        CAPTURE_FLAG => (!value.is_empty()).then(|| PathBuf::from(value)),
        CAPTURE_B64_FLAG => decode_capture_dir(value),
        _ => None,
    }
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
    let limits = read_limits_file(path)?.selected_limits(now_ms)?;
    let observed_at_ms = limits.written_at.saturating_mul(1000);
    let report = |window: Option<AgyWindow>, window_minutes| -> Option<LimitWindow> {
        let AgyWindow { used_percentage: used_percent, resets_at } = window?;
        Some(remaining_window_at(CodexRateWindow { used_percent, window_minutes, resets_at }, observed_at_ms, now_ms))
    };
    let primary = report(limits.five_hour, FIVE_HOUR_MINUTES);
    let secondary = report(limits.seven_day, WEEK_MINUTES);
    (primary.is_some() || secondary.is_some()).then_some(LimitSnapshot {
        primary,
        secondary,
        observed_at_ms,
    })
}
