use super::*;

#[test]
fn codex_token_count_line_yields_totals_and_rate_limits() {
    let event = parse_codex_line(CODEX_TOKEN_LINE).expect("token_count line");
    assert_eq!(event.totals, Some(CodexTotals { input: 1000, output: 200, cached: 400, total: 1200 }));
    let rate = event.rate.expect("rate limits");
    assert_eq!(rate.plan_type.as_deref(), Some("plus"));
    assert_eq!(
        rate.primary,
        Some(CodexRateWindow { used_percent: 25.0, window_minutes: 300, resets_at: Some(1763632800) })
    );
    assert_eq!(rate.secondary.map(|window| window.window_minutes), Some(10080));
}

#[test]
fn codex_parser_ignores_other_events_and_broken_lines() {
    let text_only = r#"{"timestamp":"2026-11-20T10:00:00.000Z","type":"event_msg","payload":{"type":"agent_message","message":"token_count is only text"}}"#;
    assert!(parse_codex_line(text_only).is_none());
    assert!(parse_codex_line("not json at all").is_none());
}

#[test]
fn codex_daily_totals_use_cumulative_deltas_attributed_to_event_day() {
    let mut usage = CodexFileUsage::default();
    usage.apply(&event("2026-11-19T23:00:00Z", 100), &Utc);
    usage.apply(&event("2026-11-20T09:00:00Z", 250), &Utc);
    usage.apply(&event("2026-11-20T10:00:00Z", 260), &Utc);
    assert_eq!(usage.daily[&day(2026, 11, 19)].total, 100);
    assert_eq!(usage.daily[&day(2026, 11, 20)].total, 160);
}

#[test]
fn codex_counter_reset_starts_a_new_baseline() {
    let mut usage = CodexFileUsage::default();
    usage.apply(&event("2026-11-20T09:00:00Z", 260), &Utc);
    usage.apply(&event("2026-11-20T10:00:00Z", 40), &Utc);
    assert_eq!(usage.daily[&day(2026, 11, 20)].total, 300);
}

#[test]
fn claude_assistant_line_yields_model_message_id_and_all_token_kinds() {
    let event = parse_claude_line(CLAUDE_ASSISTANT_LINE).expect("assistant usage line");
    assert_eq!(event.message_id.as_deref(), Some("msg_A"));
    assert_eq!(event.model, "claude-sonnet-x");
    assert_eq!(
        event.tokens,
        TokenTotals { input: 10, output: 5, cache_read: 100, cache_write: 20, total: 135 }
    );
}

#[test]
fn claude_parser_skips_user_lines_and_assistant_lines_without_usage() {
    let user = r#"{"type":"user","timestamp":"2026-11-20T09:00:00.000Z","message":{"role":"user","content":"hi"}}"#;
    let no_usage = r#"{"type":"assistant","timestamp":"2026-11-20T09:00:00.000Z","message":{"id":"m","content":[]}}"#;
    assert!(parse_claude_line(user).is_none());
    assert!(parse_claude_line(no_usage).is_none());
}

#[test]
fn streaming_duplicates_of_one_message_keep_the_largest_usage() {
    let tokens = |output| TokenTotals { input: 10, output, cache_read: 0, cache_write: 0, total: 10 + output };
    let mut entry = ClaudeEntry { day: day(2026, 11, 20), model: "m".into(), tokens: tokens(5) };
    entry.absorb(&ClaudeEntry { day: day(2026, 11, 20), model: "m".into(), tokens: tokens(12) });
    entry.absorb(&ClaudeEntry { day: day(2026, 11, 20), model: "m".into(), tokens: tokens(7) });
    assert_eq!(entry.tokens.output, 12);
    assert_eq!(entry.tokens.total, 22);
}

#[test]
fn repeated_claude_message_id_in_one_file_is_counted_once() {
    let mut file = TrackedFile::default();
    file.ingest_line(Source::Claude, CLAUDE_ASSISTANT_LINE, &Utc);
    file.ingest_line(Source::Claude, CLAUDE_ASSISTANT_LINE, &Utc);
    assert_eq!(file.claude_by_id.len(), 1);
    assert!(file.claude_anonymous.is_empty());
    assert_eq!(file.claude_by_id["msg_A"].tokens.total, 135);
}


#[test]
fn codex_breakdown_counts_cached_input_once_so_the_parts_sum_to_total() {
    let event = parse_codex_line(CODEX_TOKEN_LINE).unwrap();
    let mut usage = CodexFileUsage::default();
    usage.apply(&event, &Utc);
    let totals = usage.daily[&day(2026, 11, 20)];
    assert_eq!(totals.total, 1200);
    // input_tokens (1000) includes the 400 cached tokens; uncached input is 600.
    assert_eq!(totals.input, 600);
    assert_eq!(totals.output, 200);
    assert_eq!(totals.cache_read, 400);
    assert_eq!(totals.input + totals.output + totals.cache_read + totals.cache_write, totals.total);
}

#[test]
fn codex_handles_null_rate_limits_nullable_window_fields_and_aliases() {
    let null_limits = r#"{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":50,"cached_input_tokens":10,"cache_write_input_tokens":5,"output_tokens":20,"total_tokens":70}},"rate_limits":null}}"#;
    let parsed = parse_codex_line(null_limits).expect("token_count with null rate_limits");
    assert!(parsed.rate.is_none());
    assert_eq!(parsed.totals.unwrap().total, 70);

    let empty_windows = r#"{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","primary":null,"secondary":null,"plan_type":"pro"}}}"#;
    assert!(parse_codex_line(empty_windows).unwrap().rate.is_none());

    // Nullable window_minutes and resets_at per codex-protocol RateLimitWindow.
    let nullable = r#"{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","primary":{"used_percent":120.5,"window_minutes":null,"resets_at":null},"secondary":{"used_percent":15.0,"window_duration_mins":10080,"resets_in_seconds":3600},"plan_type":"plus"}}}"#;
    let event = parse_codex_line(nullable).unwrap();
    let rate = event.rate.expect("rate with nullable fields");
    assert_eq!(rate.limit_id.as_deref(), Some("codex"));
    assert_eq!(
        rate.primary,
        Some(CodexRateWindow { used_percent: 120.5, window_minutes: 300, resets_at: None })
    );
    assert_eq!(
        rate.secondary,
        Some(CodexRateWindow {
            used_percent: 15.0,
            window_minutes: 10080,
            resets_at: Some(event.at.timestamp() + 3600),
        })
    );

    // reset_at alias and malformed values (negative used_percent, zero window_minutes, non-positive resets_at).
    let alias_and_bad = r#"{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":-5.0,"window_minutes":300,"resets_at":1763632800},"secondary":{"used_percent":30.0,"window_minutes":10080,"reset_at":1764000000}}}}"#;
    let rate = parse_codex_line(alias_and_bad).unwrap().rate.unwrap();
    assert!(rate.primary.is_none());
    assert_eq!(rate.secondary.unwrap().resets_at, Some(1764000000));

    let zero_window = r#"{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":10.0,"window_minutes":0,"resets_at":1763632800},"secondary":{"used_percent":10.0,"window_minutes":10080,"resets_at":0}}}}"#;
    assert!(parse_codex_line(zero_window).unwrap().rate.is_none());
}

