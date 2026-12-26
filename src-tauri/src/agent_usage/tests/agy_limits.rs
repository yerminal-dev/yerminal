use super::super::agy_limits::{capture, parse_capture_args, parse_status_input, stored_limits, CAPTURE_FLAG, LIMITS_FILE};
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
    assert_eq!(both.five_hour.unwrap().used_percentage, 23.5);
    assert_eq!(both.five_hour.unwrap().resets_at, Some(RESET_5H));
    assert_eq!(both.seven_day.unwrap().used_percentage, 6.22);
    assert_eq!(both.seven_day.unwrap().resets_at, Some(RESET_7D));

    // Free/Plus plans report only gemini-weekly.
    let weekly_only = parse_status_input(
        input(&[bucket("gemini-weekly", 0.9, RESET_7D)], None).as_bytes(),
        NOW,
    )
    .unwrap();
    assert!(weekly_only.five_hour.is_none());
    assert_eq!(weekly_only.seven_day.unwrap().used_percentage, 10.0);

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
    assert_eq!(parsed.five_hour.unwrap().used_percentage, 20.0);
    assert_eq!(parsed.five_hour.unwrap().resets_at, Some(NOW + 1800));
    assert!(parsed.seven_day.is_none());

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
    assert_eq!(with_gemini.five_hour.unwrap().used_percentage, 10.0);
    assert_eq!(with_gemini.seven_day.unwrap().used_percentage, 20.0);

    let with_claude = parse_status_input(input(&buckets, Some("claude-sonnet")).as_bytes(), NOW).unwrap();
    assert_eq!(with_claude.five_hour.unwrap().used_percentage, 60.0);
    assert_eq!(with_claude.seven_day.unwrap().used_percentage, 30.0);

    // Without an active model, pick the busiest (highest used percentage).
    let no_model = parse_status_input(input(&buckets, None).as_bytes(), NOW).unwrap();
    assert_eq!(no_model.five_hour.unwrap().used_percentage, 60.0);
    assert_eq!(no_model.seven_day.unwrap().used_percentage, 30.0);
}

#[test]
fn stored_file_keeps_only_percentages_reset_times_and_write_time_without_pii() {
    let dir = folder();
    capture(dir.path(), full(0.765, 0.59).as_bytes(), NOW).unwrap();
    let raw = fs::read_to_string(dir.path().join(LIMITS_FILE)).unwrap();
    for forbidden in ["SYNTH_", "example.com", "email", "cwd", "title", "transcript", "Pro"] {
        assert!(!raw.contains(forbidden), "agy-limits.json leaked {forbidden}");
    }
    assert_eq!(
        stored(dir.path()),
        serde_json::json!({
            "five_hour": { "used_percentage": 23.5, "resets_at": RESET_5H },
            "seven_day": { "used_percentage": 41.0, "resets_at": RESET_7D },
            "written_at": NOW,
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
    assert_eq!(stored(dir.path())["five_hour"]["used_percentage"], 30.0);
    assert_eq!(stored(dir.path())["seven_day"]["used_percentage"], 20.0);
    assert_eq!(stored(dir.path())["written_at"], at);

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
fn only_agy_capture_flag_with_folder_is_accepted() {
    let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
    assert_eq!(parse_capture_args(&args(&["yerminal", CAPTURE_FLAG, "C:/x y"])), Some(PathBuf::from("C:/x y")));
    assert_eq!(parse_capture_args(&args(&["yerminal", CAPTURE_FLAG])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal"])), None);
    assert_eq!(parse_capture_args(&args(&["yerminal", "x", CAPTURE_FLAG])), None);
}
