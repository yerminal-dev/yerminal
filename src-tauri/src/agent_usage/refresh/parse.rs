//! Pure parsers and error classifiers for on-demand CLI limit reads (Codex and Antigravity).
//!
//! Only numeric percentages, window lengths, reset times, and (for Codex) plan type are retained.
//! Account ids, emails, conversation ids, and other extra fields are ignored.

use chrono::DateTime;
use serde_json::Value;

use super::{RefreshError, RefreshTool};
use crate::agent_usage::report::remaining_window_at;
use crate::agent_usage::types::{CodexRateWindow, RefreshedLimits};

const FIVE_HOUR_MINUTES: u64 = 300;
const WEEK_MINUTES: u64 = 10_080;

/// Parses a `codex app-server` `account/rateLimits/read` `result` object into [`RefreshedLimits`].
pub fn parse_codex_rpc_response(result: &Value, observed_at_ms: i64) -> Result<RefreshedLimits, RefreshError> {
    let observed_at_secs = observed_at_ms.div_euclid(1000);
    let mut selected: Option<(Option<CodexRateWindow>, Option<CodexRateWindow>, Option<String>)> = None;

    if let Some(by_id) = result
        .get("rateLimitsByLimitId")
        .or_else(|| result.get("rate_limits_by_limit_id"))
        .and_then(Value::as_object)
    {
        if let Some((_, snap)) = by_id.iter().find(|(k, _)| k.eq_ignore_ascii_case("codex")) {
            selected = parse_codex_snapshot(snap, observed_at_secs);
        }
    }

    if selected.is_none() {
        if let Some(snap) = result.get("rateLimits").or_else(|| result.get("rate_limits")) {
            selected = parse_codex_snapshot(snap, observed_at_secs);
        }
    }

    if selected.is_none() {
        if let Some(by_id) = result
            .get("rateLimitsByLimitId")
            .or_else(|| result.get("rate_limits_by_limit_id"))
            .and_then(Value::as_object)
        {
            let mut keys: Vec<&String> = by_id.keys().collect();
            keys.sort();
            for key in keys {
                if let Some(parsed) = parse_codex_snapshot(&by_id[key], observed_at_secs) {
                    selected = Some(parsed);
                    break;
                }
            }
        }
    }

    let (primary, secondary, plan_type) = selected.ok_or(RefreshError::NoLimits(RefreshTool::Codex))?;
    Ok(RefreshedLimits {
        observed_at_ms,
        primary,
        secondary,
        plan_type,
    })
}

fn parse_codex_snapshot(
    value: &Value,
    observed_at_secs: i64,
) -> Option<(Option<CodexRateWindow>, Option<CodexRateWindow>, Option<String>)> {
    let obj = value.as_object()?;
    let primary = obj
        .get("primary")
        .and_then(|v| parse_codex_window(v, FIVE_HOUR_MINUTES, observed_at_secs));
    let secondary = obj
        .get("secondary")
        .and_then(|v| parse_codex_window(v, WEEK_MINUTES, observed_at_secs));
    let plan_type = obj
        .get("planType")
        .or_else(|| obj.get("plan_type"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    (primary.is_some() || secondary.is_some()).then_some((primary, secondary, plan_type))
}

fn parse_codex_window(value: &Value, default_minutes: u64, observed_at_secs: i64) -> Option<CodexRateWindow> {
    let obj = value.as_object()?;
    let used_percent = obj
        .get("usedPercent")
        .or_else(|| obj.get("used_percent"))
        .and_then(Value::as_f64)
        .filter(|used| used.is_finite() && *used >= 0.0)?;

    let raw_minutes = obj
        .get("windowDurationMins")
        .or_else(|| obj.get("window_duration_mins"))
        .or_else(|| obj.get("windowMinutes"))
        .or_else(|| obj.get("window_minutes"));
    let window_minutes = match raw_minutes {
        None | Some(Value::Null) => default_minutes,
        Some(v) => {
            let mins = v.as_f64().filter(|m| m.is_finite() && *m > 0.0)?;
            mins.round() as u64
        }
    };

    let raw_resets_at = obj
        .get("resetsAt")
        .or_else(|| obj.get("resets_at"))
        .or_else(|| obj.get("resetAt"))
        .or_else(|| obj.get("reset_at"));
    let resets_at = match raw_resets_at {
        Some(Value::Null) | None => {
            let raw_in = obj
                .get("resetsInSeconds")
                .or_else(|| obj.get("resets_in_seconds"));
            match raw_in {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let secs = v.as_f64().filter(|s| s.is_finite() && *s >= 0.0)?;
                    Some(observed_at_secs.saturating_add(secs as i64))
                }
            }
        }
        Some(v) => {
            let at = v.as_f64().filter(|a| a.is_finite() && *a > 0.0)?;
            Some(at as i64)
        }
    };

    Some(CodexRateWindow {
        used_percent,
        window_minutes,
        resets_at,
    })
}

/// Parses `agy usage --json` stdout into [`RefreshedLimits`].
pub fn parse_agy_usage_output(stdout: &[u8], observed_at_ms: i64) -> Result<RefreshedLimits, RefreshError> {
    let value: Value = serde_json::from_slice(stdout)
        .map_err(|_| RefreshError::Failed(RefreshTool::Agy, "Unexpected response from Antigravity CLI.".to_owned()))?;

    if let Some(status) = value.get("status").and_then(Value::as_str) {
        if !status.eq_ignore_ascii_case("success") {
            let msg = value
                .get("error")
                .and_then(Value::as_str)
                .or_else(|| value.get("message").and_then(Value::as_str))
                .or_else(|| value.get("response").and_then(Value::as_str))
                .unwrap_or("");
            return Err(classify_agy_error_text(msg));
        }
    }

    let groups = value
        .get("command")
        .and_then(|c| c.get("data"))
        .and_then(|d| d.get("groups"))
        .or_else(|| value.get("data").and_then(|d| d.get("groups")))
        .or_else(|| value.get("groups"))
        .and_then(Value::as_array)
        .ok_or(RefreshError::NoLimits(RefreshTool::Agy))?;

    let mut parsed_groups: Vec<ParsedAgyGroup> = Vec::new();
    for group in groups {
        if let Some(parsed) = parse_agy_group(group, observed_at_ms) {
            parsed_groups.push(parsed);
        }
    }

    let chosen = parsed_groups
        .into_iter()
        .max_by(|a, b| {
            group_has_live(a, observed_at_ms)
                .cmp(&group_has_live(b, observed_at_ms))
                .then_with(|| {
                    group_busiest_used(a, observed_at_ms)
                        .total_cmp(&group_busiest_used(b, observed_at_ms))
                })
                .then_with(|| a.is_gemini.cmp(&b.is_gemini))
                .then_with(|| b.name_lower.cmp(&a.name_lower))
        })
        .ok_or(RefreshError::NoLimits(RefreshTool::Agy))?;

    Ok(RefreshedLimits {
        observed_at_ms,
        primary: chosen.primary,
        secondary: chosen.secondary,
        plan_type: None,
    })
}

struct ParsedAgyGroup {
    name_lower: String,
    is_gemini: bool,
    primary: Option<CodexRateWindow>,
    secondary: Option<CodexRateWindow>,
}

fn parse_agy_group(group: &Value, observed_at_ms: i64) -> Option<ParsedAgyGroup> {
    let observed_at_secs = observed_at_ms.div_euclid(1000);
    let buckets = group.get("buckets")?.as_array()?;
    let name_lower = group
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_gemini = name_lower.contains("gemini");

    let mut windows: Vec<CodexRateWindow> = Vec::new();
    for bucket in buckets {
        if let Some(win) = parse_agy_bucket(bucket, observed_at_secs) {
            windows.push(win);
        }
    }
    if windows.is_empty() {
        return None;
    }

    let mut primary: Option<CodexRateWindow> = None;
    let mut secondary: Option<CodexRateWindow> = None;
    let mut others: Vec<CodexRateWindow> = Vec::new();
    for win in windows {
        match win.window_minutes {
            FIVE_HOUR_MINUTES => pick_busier(&mut primary, win, observed_at_ms),
            WEEK_MINUTES => pick_busier(&mut secondary, win, observed_at_ms),
            _ => others.push(win),
        }
    }
    others.sort_by(|a, b| {
        is_window_live(*b, observed_at_ms)
            .cmp(&is_window_live(*a, observed_at_ms))
            .then_with(|| a.window_minutes.cmp(&b.window_minutes))
            .then_with(|| b.used_percent.total_cmp(&a.used_percent))
    });
    for win in others {
        if primary.is_none() && win.window_minutes < WEEK_MINUTES {
            primary = Some(win);
        } else if secondary.is_none() {
            secondary = Some(win);
        } else if primary.is_none() {
            primary = Some(win);
        }
    }
    (primary.is_some() || secondary.is_some()).then_some(ParsedAgyGroup {
        name_lower,
        is_gemini,
        primary,
        secondary,
    })
}

fn is_window_live(window: CodexRateWindow, observed_at_ms: i64) -> bool {
    !remaining_window_at(window, observed_at_ms, observed_at_ms).ended
}

fn pick_busier(slot: &mut Option<CodexRateWindow>, candidate: CodexRateWindow, observed_at_ms: i64) {
    let better = match slot.as_ref() {
        None => true,
        Some(cur) => {
            let cand_live = is_window_live(candidate, observed_at_ms);
            let cur_live = is_window_live(*cur, observed_at_ms);
            cand_live > cur_live || (cand_live == cur_live && candidate.used_percent > cur.used_percent)
        }
    };
    if better {
        *slot = Some(candidate);
    }
}

fn parse_agy_bucket(bucket: &Value, observed_at_secs: i64) -> Option<CodexRateWindow> {
    let obj = bucket.as_object()?;
    if obj.get("disabled").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let window_minutes = obj
        .get("window")
        .and_then(Value::as_str)
        .and_then(parse_window_minutes)
        .or_else(|| {
            obj.get("id")
                .and_then(Value::as_str)
                .and_then(parse_window_minutes)
        })
        .or_else(|| {
            obj.get("name")
                .and_then(Value::as_str)
                .and_then(parse_window_minutes)
        })?;

    let used_percent = if let Some(remaining) = obj
        .get("remaining_fraction")
        .or_else(|| obj.get("remainingFraction"))
        .and_then(Value::as_f64)
        .filter(|frac| frac.is_finite() && (0.0..=1.0).contains(frac))
    {
        (((1.0 - remaining) * 10_000.0).round() / 100.0).clamp(0.0, 100.0)
    } else if let Some(used) = obj
        .get("used_percent")
        .or_else(|| obj.get("used_percentage"))
        .or_else(|| obj.get("usedPercent"))
        .and_then(Value::as_f64)
        .filter(|u| u.is_finite() && *u >= 0.0)
    {
        used.clamp(0.0, 100.0)
    } else {
        return None;
    };

    let from_rfc3339 = obj
        .get("reset_time")
        .or_else(|| obj.get("resetTime"))
        .and_then(Value::as_str)
        .and_then(|ts| DateTime::parse_from_rfc3339(ts).ok())
        .map(|dt| dt.timestamp())
        .filter(|&ts| ts > 0);
    let resets_at = from_rfc3339.or_else(|| {
        obj.get("reset_in_seconds")
            .or_else(|| obj.get("resetInSeconds"))
            .and_then(Value::as_f64)
            .filter(|secs| secs.is_finite() && *secs >= 0.0)
            .map(|secs| observed_at_secs.saturating_add(secs.round() as i64))
            .filter(|&ts| ts > 0)
    });

    Some(CodexRateWindow {
        used_percent,
        window_minutes,
        resets_at,
    })
}

/// Converts window labels such as `"5h"`, `"weekly"`, `"24h"`, `"30m"`, `"14d"`, or `"five_hour"`
/// into minutes.
pub(super) fn parse_window_minutes(raw: &str) -> Option<u64> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if let Some(mins) = parse_compact_duration(&lower) {
        return Some(mins);
    }
    if lower.contains("5h")
        || lower.contains("5-hour")
        || lower.contains("5_hour")
        || lower.contains("five_hour")
        || lower.contains("five-hour")
        || lower.contains("five hour")
    {
        return Some(FIVE_HOUR_MINUTES);
    }
    if lower.contains("weekly")
        || lower.contains("week")
        || lower.contains("7d")
        || lower.contains("7-day")
        || lower.contains("seven_day")
        || lower.contains("seven-day")
        || lower.contains("seven day")
    {
        return Some(WEEK_MINUTES);
    }
    if lower.contains("daily") || lower.contains("24h") || lower.contains("1d") {
        return Some(1440);
    }
    None
}

fn parse_compact_duration(lower: &str) -> Option<u64> {
    let bytes = lower.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let unit = *bytes.last()?;
    let digits = &lower[..lower.len() - 1];
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let count: u64 = digits.parse().ok().filter(|&n| n > 0)?;
    match unit {
        b'm' => Some(count),
        b'h' => count.checked_mul(60),
        b'd' => count.checked_mul(1440),
        b'w' => count.checked_mul(WEEK_MINUTES),
        _ => None,
    }
}

fn group_has_live(group: &ParsedAgyGroup, observed_at_ms: i64) -> bool {
    group.primary.is_some_and(|w| is_window_live(w, observed_at_ms))
        || group.secondary.is_some_and(|w| is_window_live(w, observed_at_ms))
}

fn group_busiest_used(group: &ParsedAgyGroup, observed_at_ms: i64) -> f64 {
    let live_max = [group.primary, group.secondary]
        .into_iter()
        .flatten()
        .filter(|w| is_window_live(*w, observed_at_ms))
        .map(|w| w.used_percent)
        .fold(-1.0_f64, f64::max);
    if live_max >= 0.0 {
        return live_max;
    }
    [group.primary, group.secondary]
        .into_iter()
        .flatten()
        .map(|w| w.used_percent)
        .fold(-1.0_f64, f64::max)
}

/// Maps a JSON-RPC error returned by `codex app-server` into a short user-facing error.
pub fn classify_codex_rpc_error(code: i64, message: &str) -> RefreshError {
    let lower = message.to_ascii_lowercase();
    if code == -32601
        || lower.contains("method not found")
        || lower.contains("unknown method")
        || lower.contains("unsupported method")
    {
        return RefreshError::TooOld(RefreshTool::Codex);
    }
    if is_auth_error(&lower) {
        return RefreshError::NotSignedIn(RefreshTool::Codex);
    }
    RefreshError::Failed(RefreshTool::Codex, "Could not refresh Codex limits.".to_owned())
}

/// Maps a failed `codex app-server` process exit/stderr into a short user-facing error.
pub fn classify_codex_process_error(stderr: &str) -> RefreshError {
    let lower = stderr.to_ascii_lowercase();
    if is_too_old_cli_error(&lower) {
        return RefreshError::TooOld(RefreshTool::Codex);
    }
    if is_auth_error(&lower) {
        return RefreshError::NotSignedIn(RefreshTool::Codex);
    }
    RefreshError::Failed(RefreshTool::Codex, "Could not refresh Codex limits.".to_owned())
}

/// Maps a failed `agy usage --json` run into a short user-facing error.
pub fn classify_agy_process_error(stdout: &[u8], stderr: &str) -> RefreshError {
    let combined = format!("{} {}", String::from_utf8_lossy(stdout), stderr);
    classify_agy_error_text(&combined)
}

fn classify_agy_error_text(text: &str) -> RefreshError {
    let lower = text.to_ascii_lowercase();
    if is_auth_error(&lower) {
        return RefreshError::NotSignedIn(RefreshTool::Agy);
    }
    if is_too_old_cli_error(&lower) || lower.contains("usage of agy:") {
        return RefreshError::TooOld(RefreshTool::Agy);
    }
    RefreshError::Failed(RefreshTool::Agy, "Could not refresh Antigravity limits.".to_owned())
}

fn is_auth_error(lower: &str) -> bool {
    lower.contains("sign in")
        || lower.contains("signed in")
        || lower.contains("log in")
        || lower.contains("logged in")
        || lower.contains("authentication required")
        || lower.contains("not authenticated")
        || lower.contains("unauthenticated")
        || lower.contains("unauthorized")
        || lower.contains("login required")
}

fn is_too_old_cli_error(lower: &str) -> bool {
    lower.contains("unrecognized subcommand")
        || lower.contains("unknown subcommand")
        || lower.contains("unknown command")
        || lower.contains("invalid subcommand")
        || lower.contains("flag provided but not defined")
        || lower.contains("unknown flag")
        || lower.contains("unexpected argument")
        || lower.contains("unrecognized option")
        || lower.contains("method not found")
}
