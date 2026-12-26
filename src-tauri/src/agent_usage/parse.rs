//! Line parsers for the Codex and Claude JSONL logs. Only numeric fields are kept.

use super::types::{ClaudeEvent, CodexEvent, CodexRate, CodexRateWindow, CodexTotals, TokenTotals};
use chrono::DateTime;
use serde::Deserialize;

// Only the fields we need. Unknown fields (text, cwd, ids) are skipped by serde.
#[derive(Deserialize)]
struct CodexEnvelope {
    timestamp: Option<String>,
    payload: Option<CodexPayload>,
}

#[derive(Deserialize)]
struct CodexPayload {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    info: Option<CodexInfo>,
    #[serde(default)]
    rate_limits: Option<CodexRateRaw>,
}

#[derive(Deserialize)]
struct CodexInfo {
    #[serde(default)]
    total_token_usage: Option<CodexUsageRaw>,
}

#[derive(Deserialize)]
struct CodexUsageRaw {
    input_tokens: Option<i64>,
    output_tokens: Option<i64>,
    cached_input_tokens: Option<i64>,
    total_tokens: Option<i64>,
}

#[derive(Deserialize)]
struct CodexRateRaw {
    #[serde(default)]
    limit_id: Option<String>,
    primary: Option<CodexWindowRaw>,
    secondary: Option<CodexWindowRaw>,
    plan_type: Option<String>,
}

#[derive(Deserialize)]
struct CodexWindowRaw {
    used_percent: Option<f64>,
    #[serde(alias = "window_duration_mins")]
    window_minutes: Option<f64>,
    #[serde(alias = "reset_at")]
    resets_at: Option<f64>,
    resets_in_seconds: Option<f64>,
}

#[derive(Deserialize)]
struct ClaudeEnvelope {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<ClaudeUsageRaw>,
}

#[derive(Deserialize)]
struct ClaudeUsageRaw {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
}

const DEFAULT_PRIMARY_MINUTES: u64 = 300;
const DEFAULT_SECONDARY_MINUTES: u64 = 10_080;

fn non_negative_u64(value: Option<i64>) -> u64 {
    value.filter(|&n| n >= 0).map_or(0, |n| n as u64)
}

fn window_from_raw(raw: CodexWindowRaw, default_minutes: u64, event_at_secs: i64) -> Option<CodexRateWindow> {
    let used_percent = raw.used_percent.filter(|used| used.is_finite() && *used >= 0.0)?;
    let window_minutes = match raw.window_minutes {
        Some(minutes) if minutes.is_finite() && minutes > 0.0 => minutes.round() as u64,
        Some(_) => return None,
        None => default_minutes,
    };
    let resets_at = match raw.resets_at {
        Some(at) if at.is_finite() && at > 0.0 => Some(at as i64),
        Some(_) => return None,
        None => match raw.resets_in_seconds {
            Some(secs) if secs.is_finite() && secs >= 0.0 => Some(event_at_secs.saturating_add(secs as i64)),
            Some(_) => return None,
            None => None,
        },
    };
    Some(CodexRateWindow { used_percent, window_minutes, resets_at })
}

pub fn parse_codex_line(line: &str) -> Option<CodexEvent> {
    if !line.contains("token_count") {
        return None;
    }
    let envelope: CodexEnvelope = serde_json::from_str(line).ok()?;
    let payload = envelope.payload?;
    if payload.kind.as_deref() != Some("token_count") {
        return None;
    }
    let at = DateTime::parse_from_rfc3339(envelope.timestamp.as_deref()?).ok()?;
    let totals = payload
        .info
        .and_then(|info| info.total_token_usage)
        .map(|usage| {
            let input = non_negative_u64(usage.input_tokens);
            let output = non_negative_u64(usage.output_tokens);
            let total = usage
                .total_tokens
                .filter(|&n| n >= 0)
                .map_or(input + output, |n| n as u64);
            CodexTotals {
                input,
                output,
                cached: non_negative_u64(usage.cached_input_tokens),
                total,
            }
        });
    let at_secs = at.timestamp();
    let rate = payload.rate_limits.and_then(|raw| {
        let primary = raw.primary.and_then(|window| window_from_raw(window, DEFAULT_PRIMARY_MINUTES, at_secs));
        let secondary = raw.secondary.and_then(|window| window_from_raw(window, DEFAULT_SECONDARY_MINUTES, at_secs));
        (primary.is_some() || secondary.is_some()).then_some(CodexRate {
            limit_id: raw.limit_id,
            primary,
            secondary,
            plan_type: raw.plan_type,
        })
    });
    Some(CodexEvent { at, totals, rate })
}

pub fn parse_claude_line(line: &str) -> Option<ClaudeEvent> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let envelope: ClaudeEnvelope = serde_json::from_str(line).ok()?;
    if envelope.kind.as_deref() != Some("assistant") {
        return None;
    }
    let message = envelope.message?;
    let usage = message.usage?;
    let at = DateTime::parse_from_rfc3339(envelope.timestamp.as_deref()?).ok()?;
    let input = usage.input_tokens.unwrap_or(0);
    let output = usage.output_tokens.unwrap_or(0);
    let cache_read = usage.cache_read_input_tokens.unwrap_or(0);
    let cache_write = usage.cache_creation_input_tokens.unwrap_or(0);
    Some(ClaudeEvent {
        message_id: message.id,
        at,
        model: message.model.unwrap_or_else(|| "unknown".to_owned()),
        tokens: TokenTotals {
            input,
            output,
            cache_read,
            cache_write,
            total: input + output + cache_read + cache_write,
        },
    })
}
