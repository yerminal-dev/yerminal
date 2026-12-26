use super::*;

struct Fixture {
    _dir: tempfile::TempDir,
    roots: UsageRoots,
    now: DateTime<Utc>,
    /// Every synthetic log line written, used to prove the privacy test is not vacuous.
    raw: String,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let now = Utc::now();
    let mut raw = String::new();
    let codex_file = home.join(".codex/sessions/2026/11/20/rollout-1.jsonl");
    let codex_lines = [
        codex_session_meta(),
        codex_line(now - Duration::days(2), 1000),
        codex_line(now, 1200),
        codex_rate_line(now, 20.0),
        codex_line(now, 1500),
    ];
    for line in &codex_lines {
        append(&codex_file, &format!("{line}\n"));
        raw.push_str(line);
    }
    let claude_file = home.join(".claude/projects/project-x/session.jsonl");
    let claude_lines = [
        claude_user_line(now),
        claude_line(now, "SYNTH_MSG_1", "opus", 10, 5),
        claude_line(now, "SYNTH_MSG_1", "opus", 10, 5),
        claude_line(now - Duration::days(2), "SYNTH_MSG_2", "sonnet", 1, 1),
        claude_line(now - Duration::days(8), "SYNTH_MSG_3", "haiku", 50, 49),
    ];
    for line in &claude_lines {
        append(&claude_file, &format!("{line}\n"));
        raw.push_str(line);
    }
    let roots = UsageRoots::from_home(home);
    Fixture { _dir: dir, roots, now, raw }
}

#[test]
fn disabled_snapshot_never_opens_a_log_file() {
    let fixture = fixture();
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, false, &fixture.roots, fixture.now).unwrap();
    assert_eq!(snapshot.status, "disabled");
    assert!(snapshot.agents.is_empty());
    assert_eq!(cache.lock().unwrap().opens, 0);
}

#[test]
fn enabled_snapshot_summarises_codex_and_claude_within_the_week_window() {
    let fixture = fixture();
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &fixture.roots, fixture.now).unwrap();
    assert_eq!(snapshot.status, "ok");
    assert!(cache.lock().unwrap().opens > 0);

    let ids: Vec<&str> = snapshot.agents.iter().map(|agent| agent.id.as_str()).collect();
    assert_eq!(ids, vec!["codex", "claude", "agy", "custom"]);
    let codex = &snapshot.agents[0];
    assert!(codex.available && codex.limits_supported);
    // Deltas: 1000 two days ago, then 200 and 300 today (cumulative 1000 -> 1200 -> 1500).
    assert_eq!(codex.today.total, 500);
    assert_eq!(codex.week.total, 1500);
    let limits = codex.limits.as_ref().expect("codex limits");
    assert_eq!(limits.primary.as_ref().unwrap().remaining_percent, Some(80.0));
    assert!(!limits.primary.as_ref().unwrap().ended);
    assert_eq!(limits.primary.as_ref().unwrap().window_minutes, 300);
    assert!(limits.secondary.is_none());

    let claude = &snapshot.agents[1];
    assert!(claude.available && claude.limits_supported && claude.limits.is_none());
    assert_eq!(claude.today.total, 15);
    assert_eq!(claude.week.total, 17);
    assert_eq!(
        claude.models,
        vec![
            ModelUsage { model: "opus".into(), total: 15 },
            ModelUsage { model: "sonnet".into(), total: 2 },
        ]
    );
    let agy = &snapshot.agents[2];
    assert!(agy.supported && agy.limits_supported && !agy.available && agy.limits.is_none());
    assert!(!snapshot.agents[3].supported);
}

#[test]
fn snapshot_json_carries_no_paths_ids_or_message_content() {
    let fixture = fixture();
    // The fixture really contains the sentinel values (cwd, session id, message id, text).
    for sentinel in ["SYNTH_CWD_MARKER", "SYNTH_CODEX_SESSION", "SYNTH_CLAUDE_SESSION", "SYNTH_MSG_1", "SYNTH_TEXT_MARKER"] {
        assert!(fixture.raw.contains(sentinel), "fixture lacks {sentinel}");
    }
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &fixture.roots, fixture.now).unwrap();
    let json = serde_json::to_string(&snapshot).unwrap();
    let dir_name = fixture._dir.path().file_name().unwrap().to_str().unwrap().to_owned();
    for forbidden in ["SYNTH_", "C:/", "cwd", ".jsonl", "rollout-", "session", dir_name.as_str()] {
        assert!(!json.contains(forbidden), "snapshot leaked {forbidden}");
    }
}

#[test]
fn candidate_listing_keeps_the_newest_files_when_capped() {
    let dir = tempfile::tempdir().unwrap();
    let base = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    // Alphabetical order (what read_dir tends to return) lists the oldest files first.
    for index in 0..5u64 {
        let path = dir.path().join(format!("rollout-{index}.jsonl"));
        append(&path, "{}\n");
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_modified(base + std::time::Duration::from_secs(index * 60)).unwrap();
    }
    let mut out = Vec::new();
    collect_jsonl(dir.path(), is_codex_name, i64::MIN, 0, &mut out, 2).unwrap();
    let mut names: Vec<String> = out
        .iter()
        .map(|candidate| candidate.path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, vec!["rollout-3.jsonl", "rollout-4.jsonl"]);
}

#[test]
fn expired_rate_window_is_flagged_and_has_no_percentage() {
    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let ended_at = (now - Duration::minutes(1)).timestamp();
    append(
        &dir.path().join(".codex/sessions/rollout-x.jsonl"),
        &format!("{}\n", codex_rate_line_resetting(now, 20.0, ended_at)),
    );
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), now).unwrap();
    let primary = snapshot.agents[0].limits.as_ref().unwrap().primary.clone().unwrap();
    assert!(primary.ended);
    assert_eq!(primary.remaining_percent, None);
}

#[test]
fn codex_home_honours_absolute_override_on_linux_and_windows_and_falls_back_otherwise() {
    use super::super::cache::{is_absolute_for_os, resolve_codex_home_str};

    // Linux / POSIX
    assert!(is_absolute_for_os("/custom/codex", false));
    assert!(!is_absolute_for_os("relative/codex", false));
    assert_eq!(resolve_codex_home_str(Some("/custom/codex"), "/home/dev", false), "/custom/codex");
    assert_eq!(resolve_codex_home_str(Some("relative"), "/home/dev", false), "/home/dev/.codex");
    assert_eq!(resolve_codex_home_str(Some(""), "/home/dev", false), "/home/dev/.codex");
    assert_eq!(resolve_codex_home_str(None, "/home/dev/", false), "/home/dev/.codex");

    // Windows (drive paths, forward-slash drive paths, UNC paths vs relative/drive-relative)
    assert!(is_absolute_for_os(r"D:\codex-home", true));
    assert!(is_absolute_for_os("D:/codex-home", true));
    assert!(is_absolute_for_os(r"\\server\share\codex", true));
    assert!(!is_absolute_for_os("relative", true));
    assert!(!is_absolute_for_os(r"\root-relative", true));
    assert!(!is_absolute_for_os("C:drive-relative", true));
    assert_eq!(resolve_codex_home_str(Some(r"D:\codex-home"), r"C:\Users\dev", true), r"D:\codex-home");
    assert_eq!(resolve_codex_home_str(Some("relative"), r"C:\Users\dev", true), r"C:\Users\dev\.codex");
    assert_eq!(resolve_codex_home_str(None, r"C:\Users\dev\", true), r"C:\Users\dev\.codex");

    // End-to-end UsageRoots with an absolute CODEX_HOME directory.
    let dir = tempfile::tempdir().unwrap();
    let custom = dir.path().join("custom-codex");
    let now = Utc::now();
    append(
        &custom.join("archived_sessions/rollout-archived.jsonl"),
        &format!("{}\n{}\n", codex_line(now, 420), codex_rate_line(now, 35.0)),
    );
    let roots = UsageRoots::from_home_with_codex_home(&dir.path().join("home"), Some(custom.as_os_str()));
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &roots, now).unwrap();
    let codex = &snapshot.agents[0];
    assert!(codex.available);
    assert_eq!(codex.today.total, 420);
    assert_eq!(codex.limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent, Some(65.0));
}

#[test]
fn codex_missing_or_empty_folders_report_a_clean_empty_state() {
    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let cache = Mutex::new(AgentUsageCache::default());

    // Missing ~/.codex altogether.
    let missing = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), now).unwrap();
    let codex = &missing.agents[0];
    assert!(codex.supported && codex.limits_supported && !codex.available);
    assert!(codex.limits.is_none() && codex.error.is_none());
    assert_eq!(codex.today.total, 0);

    // Existing but empty sessions folder (machine with no sessions).
    fs::create_dir_all(dir.path().join(".codex/sessions")).unwrap();
    let empty = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), now).unwrap();
    let codex = &empty.agents[0];
    assert!(!codex.available && codex.limits.is_none() && codex.error.is_none());
}

#[test]
fn codex_prefers_default_codex_limit_id_over_model_specific_bucket() {
    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let reset = (now + Duration::hours(2)).timestamp();
    let default_line = format!(
        r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":null,"rate_limits":{{"limit_id":"codex","primary":{{"used_percent":25.0,"window_minutes":300,"resets_at":{reset}}},"secondary":null,"plan_type":"pro"}}}}}}"#,
        now.to_rfc3339()
    );
    let model_line = format!(
        r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":null,"rate_limits":{{"limit_id":"codex_bengalfox","primary":{{"used_percent":90.0,"window_minutes":300,"resets_at":{reset}}},"secondary":null,"plan_type":"pro"}}}}}}"#,
        (now + Duration::seconds(1)).to_rfc3339()
    );
    let path = dir.path().join(".codex/sessions/rollout-multi.jsonl");
    append(&path, &format!("{default_line}\n{model_line}\n"));

    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), now).unwrap();
    let primary = snapshot.agents[0].limits.as_ref().unwrap().primary.as_ref().unwrap();
    assert_eq!(primary.remaining_percent, Some(75.0));

    // When only a model-specific bucket exists, fall back to it instead of showing nothing.
    let dir2 = tempfile::tempdir().unwrap();
    append(&dir2.path().join(".codex/sessions/rollout-only-model.jsonl"), &format!("{model_line}\n"));
    let cache2 = Mutex::new(AgentUsageCache::default());
    let snap2 = snapshot_with(&cache2, true, &UsageRoots::from_home(dir2.path()), now).unwrap();
    assert_eq!(snap2.agents[0].limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent, Some(10.0));
}

#[test]
fn codex_null_reset_and_over_hundred_percent_clamp_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let line = format!(
        r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":null,"rate_limits":{{"primary":{{"used_percent":115.0,"window_minutes":null,"resets_at":null}},"secondary":null}}}}}}"#,
        now.to_rfc3339()
    );
    append(&dir.path().join(".codex/sessions/rollout-null-reset.jsonl"), &format!("{line}\n"));
    let cache = Mutex::new(AgentUsageCache::default());
    let snapshot = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), now).unwrap();
    let primary = snapshot.agents[0].limits.as_ref().unwrap().primary.clone().unwrap();
    assert!(!primary.ended);
    assert_eq!(primary.window_minutes, 300);
    assert_eq!(primary.resets_at_ms, None);
    assert_eq!(primary.remaining_percent, Some(0.0));
}

#[test]
fn codex_null_reset_window_expires_after_observed_time_plus_window_length() {
    let dir = tempfile::tempdir().unwrap();
    let observed = Utc::now() - Duration::hours(6);
    let line = format!(
        r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":null,"rate_limits":{{"primary":{{"used_percent":85.0,"window_minutes":300,"resets_at":null}},"secondary":{{"used_percent":40.0,"window_minutes":10080,"resets_at":null}}}}}}}}"#,
        observed.to_rfc3339()
    );
    append(&dir.path().join(".codex/sessions/rollout-null-expiry.jsonl"), &format!("{line}\n"));
    let cache = Mutex::new(AgentUsageCache::default());

    // 4 hours after observation: both windows are still current.
    let at_4h = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), observed + Duration::hours(4)).unwrap();
    let limits_4h = at_4h.agents[0].limits.as_ref().unwrap();
    assert!(!limits_4h.primary.as_ref().unwrap().ended);
    assert_eq!(limits_4h.primary.as_ref().unwrap().remaining_percent, Some(15.0));
    assert!(!limits_4h.secondary.as_ref().unwrap().ended);
    assert_eq!(limits_4h.secondary.as_ref().unwrap().remaining_percent, Some(60.0));

    // 6 hours after observation (> 300 minutes): primary has ended, weekly is still current.
    let at_6h = snapshot_with(&cache, true, &UsageRoots::from_home(dir.path()), observed + Duration::hours(6)).unwrap();
    let limits_6h = at_6h.agents[0].limits.as_ref().unwrap();
    let primary_6h = limits_6h.primary.as_ref().unwrap();
    assert!(primary_6h.ended);
    assert_eq!(primary_6h.resets_at_ms, None);
    assert_eq!(primary_6h.remaining_percent, None);
    assert!(!limits_6h.secondary.as_ref().unwrap().ended);
    assert_eq!(limits_6h.secondary.as_ref().unwrap().remaining_percent, Some(60.0));
}
