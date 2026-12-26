use super::super::agy_limits::{
    capture, encode_capture_dir, parse_capture_args, parse_status_input, stored_limits,
    CAPTURE_B64_FLAG, CAPTURE_FLAG, LIMITS_FILE,
};
use super::super::agy_status_line::RECORD_FILE;
use super::super::claude_limits::MAX_INPUT_BYTES;
use super::*;

const NOW: i64 = 1_790_000_000;
const RESET_5H: i64 = NOW + 3_600;
const RESET_7D: i64 = NOW + 5 * 86_400;

fn rfc3339(ts: i64) -> String {
    DateTime::from_timestamp(ts, 0).unwrap().to_rfc3339()
}

fn bucket(name: &str, remaining_fraction: f64, reset_ts: i64) -> String {
    format!(
        r#""{name}":{{"remaining_fraction":{remaining_fraction},"reset_time":"{}","reset_in_seconds":{}}}"#,
        rfc3339(reset_ts),
        (reset_ts - NOW).max(0)
    )
}

fn input(buckets: &[String], model_id: Option<&str>) -> String {
    let model = match model_id {
        Some(id) => format!(r#"{{"id":"{id}","display_name":"Synthetic Model"}}"#),
        None => "null".to_owned(),
    };
    format!(
        r#"{{"cwd":"C:/SYNTH_CWD","session_id":"SYNTH_SESSION","conversation_id":"SYNTH_CONV","conversation_title":"SYNTH_TITLE","transcript_path":"C:/SYNTH_PATH/t.jsonl","model":{model},"plan_tier":"Pro","email":"synth@example.com","quota":{{{}}}}}"#,
        buckets.join(",")
    )
}

fn full(rem_5h: f64, rem_7d: f64) -> String {
    input(
        &[bucket("gemini-5h", rem_5h, RESET_5H), bucket("gemini-weekly", rem_7d, RESET_7D)],
        Some("gemini-4-neon-medium"),
    )
}

fn folder() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(RECORD_FILE), r#"{"settings_file":"x","command":"y","on":true}"#).unwrap();
    dir
}

fn stored(dir: &Path) -> serde_json::Value {
    serde_json::from_slice(&fs::read(dir.join(LIMITS_FILE)).unwrap()).unwrap()
}

#[test]
fn parses_both_buckets_weekly_only_fallback_reset_and_ignores_invalid() {
    let both = parse_status_input(full(0.765, 0.9378).as_bytes(), NOW).unwrap();
    assert_eq!(both.family, "gemini");
    assert_eq!(both.limits.five_hour.unwrap().used_percentage, 23.5);
    assert_eq!(both.limits.five_hour.unwrap().resets_at, Some(RESET_5H));
    assert_eq!(both.limits.seven_day.unwrap().used_percentage, 6.22);
    assert_eq!(both.limits.seven_day.unwrap().resets_at, Some(RESET_7D));

    // Free/Plus plans report only gemini-weekly.
    let weekly_only = parse_status_input(
        input(&[bucket("gemini-weekly", 0.9, RESET_7D)], None).as_bytes(),
        NOW,
    )
    .unwrap();
    assert_eq!(weekly_only.family, "gemini");
    assert!(weekly_only.limits.five_hour.is_none());
    assert_eq!(weekly_only.limits.seven_day.unwrap().used_percentage, 10.0);

    // reset_in_seconds fallback when reset_time is missing; disabled & count-only buckets are skipped.
    let mixed = input(
        &[
            r#""gemini-5h":{"remaining_fraction":0.8,"reset_in_seconds":1800}"#.to_owned(),
            r#""gemini-weekly":{"remaining_fraction":0.5,"disabled":true,"reset_in_seconds":86400}"#.to_owned(),
            r#""credits-weekly":{"remaining_amount":42,"reset_in_seconds":86400}"#.to_owned(),
            r#""bad-5h":{"remaining_fraction":1.5,"reset_in_seconds":600}"#.to_owned(),
        ],
        None,
    );
    let parsed = parse_status_input(mixed.as_bytes(), NOW).unwrap();
    assert_eq!(parsed.family, "gemini");
    assert_eq!(parsed.limits.five_hour.unwrap().used_percentage, 20.0);
    assert_eq!(parsed.limits.five_hour.unwrap().resets_at, Some(NOW + 1800));
    assert!(parsed.limits.seven_day.is_none());

    for nothing in [
        input(&[], None).as_str(),
        r#"{"quota":null}"#,
        "{}",
        "[]",
        "",
        "{\"quota\":{\"gemini-5h\":",
    ] {
        assert_eq!(parse_status_input(nothing.as_bytes(), NOW), None, "{nothing}");
    }
}

#[test]
fn selects_active_model_bucket_or_busiest_when_model_is_absent() {
    let buckets = [
        bucket("gemini-5h", 0.9, RESET_5H),
        bucket("claude-5h", 0.4, RESET_5H),
        bucket("gemini-weekly", 0.8, RESET_7D),
        bucket("claude-weekly", 0.7, RESET_7D),
    ];
    let with_gemini = parse_status_input(input(&buckets, Some("gemini-4-neon-high")).as_bytes(), NOW).unwrap();
    assert_eq!(with_gemini.family, "gemini");
    assert_eq!(with_gemini.limits.five_hour.unwrap().used_percentage, 10.0);
    assert_eq!(with_gemini.limits.seven_day.unwrap().used_percentage, 20.0);

    let with_claude = parse_status_input(input(&buckets, Some("claude-sonnet")).as_bytes(), NOW).unwrap();
    assert_eq!(with_claude.family, "claude");
    assert_eq!(with_claude.limits.five_hour.unwrap().used_percentage, 60.0);
    assert_eq!(with_claude.limits.seven_day.unwrap().used_percentage, 30.0);

    // Without an active model, pick the busiest family (keeping both windows from that family).
    let no_model = parse_status_input(input(&buckets, None).as_bytes(), NOW).unwrap();
    assert_eq!(no_model.family, "claude");
    assert_eq!(no_model.limits.five_hour.unwrap().used_percentage, 60.0);
    assert_eq!(no_model.limits.seven_day.unwrap().used_percentage, 30.0);
}

#[test]
fn stored_file_keeps_only_family_percentages_reset_times_and_write_time_without_pii() {
    let dir = folder();
    capture(dir.path(), full(0.765, 0.59).as_bytes(), NOW).unwrap();
    let raw = fs::read_to_string(dir.path().join(LIMITS_FILE)).unwrap();
    for forbidden in ["SYNTH_", "example.com", "email", "cwd", "title", "transcript", "Pro", "neon"] {
        assert!(!raw.contains(forbidden), "agy-limits.json leaked {forbidden}");
    }
    assert_eq!(
        stored(dir.path()),
        serde_json::json!({
            "families": {
                "gemini": {
                    "five_hour": { "used_percentage": 23.5, "resets_at": RESET_5H },
                    "seven_day": { "used_percentage": 41.0, "resets_at": RESET_7D },
                    "written_at": NOW,
                }
            }
        })
    );
    let mut names: Vec<_> = fs::read_dir(dir.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, [LIMITS_FILE, RECORD_FILE]);
}

#[test]
fn unusable_or_oversized_input_keeps_last_values_and_off_stores_nothing() {
    let dir = folder();
    capture(dir.path(), full(0.9, 0.8).as_bytes(), NOW).unwrap();
    let before = stored(dir.path());
    let mut huge = full(0.1, 0.1).into_bytes();
    huge.resize(MAX_INPUT_BYTES as usize + 1, b' ');
    for bad in [b"not json".to_vec(), input(&[], None).into_bytes(), huge] {
        assert!(capture(dir.path(), bad.as_slice(), NOW + 5).is_none());
        assert_eq!(stored(dir.path()), before);
    }

    let off = tempfile::tempdir().unwrap();
    assert!(capture(off.path(), full(0.5, 0.5).as_bytes(), NOW).is_none());
    assert_eq!(fs::read_dir(off.path()).unwrap().count(), 0);
    fs::write(off.path().join(RECORD_FILE), r#"{"settings_file":"x","command":"y","on":false}"#).unwrap();
    assert!(capture(off.path(), full(0.5, 0.5).as_bytes(), NOW).is_none());
}

#[test]
fn idle_session_and_ended_window_rules_and_snapshot_integration() {
    let dir = folder();
    let now = Utc::now();
    let at = now.timestamp();
    let r5 = at + 3_600;
    let r7 = at + 5 * 86_400;
    let first = input(&[bucket("gemini-5h", 0.7, r5), bucket("gemini-weekly", 0.8, r7)], None);
    capture(dir.path(), first.as_bytes(), at).unwrap();

    // Idle session repeats a lower used percentage for the same window -> higher used wins, written_at stays.
    let lower = input(&[bucket("gemini-5h", 0.88, r5)], None);
    capture(dir.path(), lower.as_bytes(), at + 60).unwrap();
    assert_eq!(stored(dir.path())["families"]["gemini"]["five_hour"]["used_percentage"], 30.0);
    assert_eq!(stored(dir.path())["families"]["gemini"]["seven_day"]["used_percentage"], 20.0);
    assert_eq!(stored(dir.path())["families"]["gemini"]["written_at"], at);

    // Snapshot reports stored Antigravity limits only while enabled.
    let roots = UsageRoots::from_home(&dir.path().join("home")).with_data_folder(Some(dir.path().to_owned()));
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &roots, now).unwrap();
    let agy = &snapshot.agents[2];
    assert!(agy.supported && agy.available && agy.limits_supported);
    let limits = agy.limits.as_ref().unwrap();
    assert_eq!(limits.primary.as_ref().unwrap().remaining_percent, Some(70.0));
    assert_eq!(limits.secondary.as_ref().unwrap().remaining_percent, Some(80.0));
    assert!(snapshot_with(&cache, false, &roots, now).unwrap().agents.is_empty());

    // After the 5-hour window ends, primary is flagged ended while weekly stays active.
    let after = stored_limits(&dir.path().join(LIMITS_FILE), (r5 + 1) * 1000).unwrap();
    let primary = after.primary.unwrap();
    assert!(primary.ended && primary.remaining_percent.is_none());
    assert_eq!(after.secondary.unwrap().remaining_percent, Some(80.0));
}

#[test]
fn reset_in_seconds_jitter_merges_same_window_without_rewriting_file() {
    let dir = folder();
    let path = dir.path().join(LIMITS_FILE);

    let first = input(
        &[r#""gemini-5h":{"remaining_fraction":0.5,"reset_in_seconds":3600}"#.to_owned()],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), first.as_bytes(), NOW).unwrap();
    let before = fs::read(&path).unwrap();

    // Idle session 1 second later with identical reset_in_seconds (resets_at drifts by +1s) and lower usage.
    let jitter_lower = input(
        &[r#""gemini-5h":{"remaining_fraction":0.8,"reset_in_seconds":3600}"#.to_owned()],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), jitter_lower.as_bytes(), NOW + 1).unwrap();
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(stored(dir.path())["families"]["gemini"]["five_hour"]["used_percentage"], 50.0);
    assert_eq!(stored(dir.path())["families"]["gemini"]["five_hour"]["resets_at"], NOW + 3600);
    assert_eq!(stored(dir.path())["families"]["gemini"]["written_at"], NOW);

    // Same usage with +3s jitter also skips rewriting.
    let jitter_same = input(
        &[r#""gemini-5h":{"remaining_fraction":0.5,"reset_in_seconds":3600}"#.to_owned()],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), jitter_same.as_bytes(), NOW + 3).unwrap();
    assert_eq!(fs::read(&path).unwrap(), before);

    // Higher usage within the same jittered window updates used_percentage and anchors resets_at.
    let jitter_higher = input(
        &[r#""gemini-5h":{"remaining_fraction":0.4,"reset_in_seconds":3600}"#.to_owned()],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), jitter_higher.as_bytes(), NOW + 5).unwrap();
    assert_eq!(stored(dir.path())["families"]["gemini"]["five_hour"]["used_percentage"], 60.0);
    assert_eq!(stored(dir.path())["families"]["gemini"]["five_hour"]["resets_at"], NOW + 3600);
    assert_eq!(stored(dir.path())["families"]["gemini"]["written_at"], NOW + 5);
}

#[test]
fn concurrent_model_families_do_not_clobber_or_mix_and_pick_most_recent_family() {
    let dir = folder();
    let path = dir.path().join(LIMITS_FILE);
    let r_gemini = NOW + 3_600;
    let r_claude = NOW + 7_200;

    let session_a = input(
        &[bucket("gemini-5h", 0.9, r_gemini), bucket("gemini-weekly", 0.85, RESET_7D)],
        Some("gemini-4-neon"),
    );
    let session_b = input(
        &[bucket("claude-5h", 0.3, r_claude)],
        Some("claude-sonnet"),
    );

    capture(dir.path(), session_a.as_bytes(), NOW).unwrap();
    capture(dir.path(), session_b.as_bytes(), NOW + 10).unwrap();

    // Both families stay intact without mixing gemini-weekly into claude.
    let file = stored(dir.path());
    assert_eq!(file["families"]["gemini"]["five_hour"]["used_percentage"], 10.0);
    assert_eq!(file["families"]["gemini"]["seven_day"]["used_percentage"], 15.0);
    assert_eq!(file["families"]["claude"]["five_hour"]["used_percentage"], 70.0);
    assert!(file["families"]["claude"]["seven_day"].is_null());

    // Most recently updated family (claude) is shown deterministically.
    let snap = stored_limits(&path, (NOW + 15) * 1000).unwrap();
    assert_eq!(snap.primary.unwrap().remaining_percent, Some(30.0));
    assert!(snap.secondary.is_none());

    // An idle tick from session A does not clobber or flip the selected family.
    capture(dir.path(), session_a.as_bytes(), NOW + 20).unwrap();
    let snap_after_idle = stored_limits(&path, (NOW + 25) * 1000).unwrap();
    assert_eq!(snap_after_idle.primary.unwrap().remaining_percent, Some(30.0));

    // When session A actually consumes more quota, gemini becomes the most recently updated family.
    let session_a_next = input(
        &[bucket("gemini-5h", 0.8, r_gemini), bucket("gemini-weekly", 0.85, RESET_7D)],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), session_a_next.as_bytes(), NOW + 30).unwrap();
    let snap_gemini = stored_limits(&path, (NOW + 35) * 1000).unwrap();
    assert_eq!(snap_gemini.primary.unwrap().remaining_percent, Some(80.0));
    assert_eq!(snap_gemini.secondary.unwrap().remaining_percent, Some(85.0));
    // Claude remains stored intact.
    assert_eq!(stored(dir.path())["families"]["claude"]["five_hour"]["used_percentage"], 70.0);
}

#[test]
fn ended_or_future_stamped_family_does_not_hide_a_family_with_live_limits() {
    let dir = folder();
    let path = dir.path().join(LIMITS_FILE);

    // Claude was updated more recently (NOW + 10) but its only window ends at NOW + 1_000,
    // while Gemini (NOW) still has a live weekly window until NOW + 86_400.
    let gemini = input(
        &[bucket("gemini-5h", 0.9, NOW + 500), bucket("gemini-weekly", 0.85, NOW + 86_400)],
        Some("gemini-4-neon"),
    );
    let claude = input(&[bucket("claude-5h", 0.4, NOW + 1_000)], Some("claude-sonnet"));
    capture(dir.path(), gemini.as_bytes(), NOW).unwrap();
    capture(dir.path(), claude.as_bytes(), NOW + 10).unwrap();

    // While both are live, the more recently written family (claude) wins.
    let both_live = stored_limits(&path, (NOW + 20) * 1000).unwrap();
    assert_eq!(both_live.primary.unwrap().remaining_percent, Some(40.0));
    assert!(both_live.secondary.is_none());

    // After claude's only window ends at NOW + 1_000, gemini still has a live weekly window and wins.
    let claude_ended = stored_limits(&path, (NOW + 1_500) * 1000).unwrap();
    assert!(claude_ended.primary.unwrap().ended);
    assert_eq!(claude_ended.secondary.unwrap().remaining_percent, Some(85.0));

    // A family stamped in the future (e.g. system clock moved back) must not beat a live non-future family.
    let future_file = serde_json::json!({
        "families": {
            "claude": {
                "five_hour": { "used_percentage": 75.0, "resets_at": NOW + 86_400 },
                "seven_day": null,
                "written_at": NOW + 7_200,
            },
            "gemini": {
                "five_hour": { "used_percentage": 20.0, "resets_at": NOW + 3_600 },
                "seven_day": null,
                "written_at": NOW - 30,
            }
        }
    });
    fs::write(&path, serde_json::to_vec(&future_file).unwrap()).unwrap();
    let chosen = stored_limits(&path, NOW * 1000).unwrap();
    assert_eq!(chosen.primary.unwrap().remaining_percent, Some(80.0));
    assert_eq!(chosen.observed_at_ms, (NOW - 30) * 1000);
}

#[test]
fn legacy_single_slot_file_is_read_and_null_reset_window_expires_after_window_length() {
    let dir = folder();
    let path = dir.path().join(LIMITS_FILE);

    // Backward-compatible read of an older agy-limits.json without `families`.
    let legacy = serde_json::json!({
        "five_hour": { "used_percentage": 25.0, "resets_at": null },
        "seven_day": { "used_percentage": 10.0, "resets_at": null },
        "written_at": NOW,
    });
    fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    // Still current 4 hours after observation.
    let at_4h = stored_limits(&path, (NOW + 4 * 3_600) * 1000).unwrap();
    assert!(!at_4h.primary.as_ref().unwrap().ended);
    assert_eq!(at_4h.primary.as_ref().unwrap().remaining_percent, Some(75.0));
    assert!(!at_4h.secondary.as_ref().unwrap().ended);
    assert_eq!(at_4h.secondary.as_ref().unwrap().remaining_percent, Some(90.0));

    // At 5 hours + 1 second, the 5-hour null-reset window has ended while 7-day stays current.
    let at_5h = stored_limits(&path, (NOW + 5 * 3_600) * 1000).unwrap();
    assert!(at_5h.primary.as_ref().unwrap().ended);
    assert_eq!(at_5h.primary.as_ref().unwrap().remaining_percent, None);
    assert!(!at_5h.secondary.as_ref().unwrap().ended);
    assert_eq!(at_5h.secondary.as_ref().unwrap().remaining_percent, Some(90.0));

    // After 7 days, weekly also ends.
    let at_7d = stored_limits(&path, (NOW + 7 * 86_400) * 1000).unwrap();
    assert!(at_7d.primary.as_ref().unwrap().ended);
    assert!(at_7d.secondary.as_ref().unwrap().ended);
    assert_eq!(at_7d.secondary.as_ref().unwrap().remaining_percent, None);

    // Capture also expires null-reset windows in the new families format.
    let null_reset = input(
        &[r#""gemini-5h":{"remaining_fraction":0.6}"#.to_owned()],
        Some("gemini-4-neon"),
    );
    capture(dir.path(), null_reset.as_bytes(), NOW).unwrap();
    let fresh = stored_limits(&path, (NOW + 3_600) * 1000).unwrap();
    assert_eq!(fresh.primary.unwrap().remaining_percent, Some(60.0));
    let expired = stored_limits(&path, (NOW + 6 * 3_600) * 1000).unwrap();
    let primary = expired.primary.unwrap();
    assert!(primary.ended && primary.remaining_percent.is_none());
}

#[test]
fn only_agy_capture_flags_with_valid_folder_are_accepted() {
    let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
    assert_eq!(parse_capture_args(&args(&["yerminal", CAPTURE_FLAG, "C:/x y"])), Some(PathBuf::from("C:/x y")));
    assert_eq!(parse_capture_args(&args(&["yerminal", CAPTURE_FLAG, ""])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal", CAPTURE_FLAG])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal"])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal", "x", CAPTURE_FLAG])), None);

    let win_dir = r"C:\Users\O'Brien & Co (1)\100% éñ\agent-usage";
    let encoded = encode_capture_dir(win_dir).unwrap();
    assert!(encoded.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')));
    assert_eq!(
        parse_capture_args(&args(&["yerminal.exe", CAPTURE_B64_FLAG, &encoded])),
        Some(PathBuf::from(win_dir))
    );
    assert_eq!(parse_capture_args(&args(&["yerminal.exe", CAPTURE_B64_FLAG, "!!!not-b64!!!"])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal.exe", CAPTURE_B64_FLAG, ""])), None);
}
