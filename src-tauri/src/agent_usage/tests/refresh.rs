//! Tests for on-demand CLI limit refresh (parsers, CLI discovery, fake CLIs, merging).

use super::*;
use crate::agent_usage::refresh::cli::{build_child_path_env, candidate_names, find_in_dirs, nvm_node_bins};
use crate::agent_usage::refresh::parse::{
    classify_agy_process_error, classify_codex_process_error, classify_codex_rpc_error,
    parse_agy_usage_output, parse_codex_rpc_response,
};
use crate::agent_usage::refresh::refresh_with_command;
use serde_json::json;
use std::time::Duration as StdDuration;

#[test]
fn codex_rpc_parser_prefers_codex_bucket_and_ignores_private_fields() {
    let now_ms = 1_760_000_000_000;
    let payload = json!({
        "accountId": "SYNTH_ACCOUNT_ID",
        "email": "synth@example.com",
        "ordinaryUsageAllowed": true,
        "rateLimitUpsell": { "banner": "ignored" },
        "rateLimits": {
            "limitId": "other",
            "primary": { "usedPercent": 99, "windowDurationMins": 300, "resetsAt": 1760010000 },
            "secondary": null,
            "planType": "free"
        },
        "rateLimitsByLimitId": {
            "other": {
                "limitId": "other",
                "primary": { "usedPercent": 99, "windowDurationMins": 300, "resetsAt": 1760010000 }
            },
            "codex": {
                "limitId": "codex",
                "primary": { "usedPercent": 24, "windowDurationMins": 300, "resetsAt": 1760010800 },
                "secondary": { "usedPercent": 55, "windowDurationMins": 10080, "resetsAt": 1760500000 },
                "planType": "plus",
                "credits": { "hasCredits": true, "unlimited": false, "balance": "10" }
            }
        }
    });

    let limits = parse_codex_rpc_response(&payload, now_ms).expect("codex limits");
    assert_eq!(limits.observed_at_ms, now_ms);
    assert_eq!(limits.plan_type.as_deref(), Some("plus"));
    let p = limits.primary.expect("primary");
    assert_eq!(p.used_percent, 24.0);
    assert_eq!(p.window_minutes, 300);
    assert_eq!(p.resets_at, Some(1_760_010_800));
    let s = limits.secondary.expect("secondary");
    assert_eq!(s.used_percent, 55.0);
    assert_eq!(s.window_minutes, 10_080);
    assert_eq!(s.resets_at, Some(1_760_500_000));
}

#[test]
fn codex_rpc_parser_handles_nulls_other_window_lengths_and_resets_in_seconds() {
    let now_ms = 1_760_000_000_000;
    let payload = json!({
        "rateLimits": {
            "primary": { "usedPercent": 15, "windowDurationMins": 60, "resetsAt": null, "resetsInSeconds": 900 },
            "secondary": { "usedPercent": 40, "windowDurationMins": null, "resetsAt": null }
        }
    });
    let limits = parse_codex_rpc_response(&payload, now_ms).expect("codex limits");
    let p = limits.primary.expect("primary");
    assert_eq!(p.window_minutes, 60);
    assert_eq!(p.resets_at, Some(1_760_000_900));
    let s = limits.secondary.expect("secondary");
    assert_eq!(s.window_minutes, 10_080);
    assert_eq!(s.resets_at, None);

    let empty = json!({ "rateLimits": { "primary": null, "secondary": null } });
    assert_eq!(
        parse_codex_rpc_response(&empty, now_ms),
        Err(RefreshError::NoLimits(RefreshTool::Codex))
    );
}

#[test]
fn agy_usage_parser_reads_groups_selects_busiest_live_and_handles_other_windows() {
    let now_ms = DateTime::parse_from_rfc3339("2026-12-26T12:00:00Z").unwrap().timestamp_millis();
    let payload = json!({
        "conversation_id": "SYNTH_CONV_ID",
        "status": "SUCCESS",
        "num_turns": 0,
        "response": "ignored text",
        "command": {
            "name": "usage",
            "data": {
                "groups": [
                    {
                        "name": "Claude and GPT models",
                        "buckets": [
                            { "id": "c_w", "window": "weekly", "remaining_fraction": 1.0 },
                            { "id": "c_5h", "window": "5h", "remaining_fraction": 1.0 }
                        ]
                    },
                    {
                        "name": "Gemini Models",
                        "buckets": [
                            {
                                "id": "g_w",
                                "window": "weekly",
                                "remaining_fraction": 0.77,
                                "reset_time": "2026-12-31T06:56:17Z"
                            },
                            {
                                "id": "g_5h",
                                "window": "5h",
                                "remaining_fraction": 0.165,
                                "reset_time": "2026-12-26T14:22:41Z"
                            },
                            {
                                "id": "g_dis",
                                "window": "5h",
                                "remaining_fraction": 0.0,
                                "disabled": true
                            }
                        ]
                    }
                ]
            }
        }
    });
    let bytes = serde_json::to_vec(&payload).unwrap();
    let limits = parse_agy_usage_output(&bytes, now_ms).expect("agy limits");
    let p = limits.primary.expect("5h");
    assert_eq!(p.window_minutes, 300);
    assert_eq!(p.used_percent, 83.5);
    assert!(p.resets_at.is_some());
    let s = limits.secondary.expect("weekly");
    assert_eq!(s.window_minutes, 10_080);
    assert_eq!(s.used_percent, 23.0);

    // Other window lengths (1h and 24h) + null reset time.
    let custom = json!({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": [{
                    "name": "Custom",
                    "buckets": [
                        { "window": "1h", "remaining_fraction": 0.5, "reset_time": null },
                        { "window": "24h", "remaining_fraction": 0.25 }
                    ]
                }]
            }
        }
    });
    let custom_limits = parse_agy_usage_output(&serde_json::to_vec(&custom).unwrap(), now_ms).unwrap();
    assert_eq!(custom_limits.primary.unwrap().window_minutes, 60);
    assert_eq!(custom_limits.secondary.unwrap().window_minutes, 1440);
}

#[test]
fn error_classifiers_produce_clear_messages_for_auth_and_old_clis() {
    assert_eq!(
        classify_codex_rpc_error(-32600, "codex account authentication required to read rate limits"),
        RefreshError::NotSignedIn(RefreshTool::Codex)
    );
    assert_eq!(
        classify_codex_rpc_error(-32601, "method not found"),
        RefreshError::TooOld(RefreshTool::Codex)
    );
    assert_eq!(
        classify_codex_process_error("error: unrecognized subcommand 'app-server'"),
        RefreshError::TooOld(RefreshTool::Codex)
    );
    assert_eq!(
        classify_agy_process_error(
            b"Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.",
            ""
        ),
        RefreshError::NotSignedIn(RefreshTool::Agy)
    );
    assert_eq!(
        classify_agy_process_error(b"", "flag provided but not defined: -json"),
        RefreshError::TooOld(RefreshTool::Agy)
    );
}

#[test]
fn cli_lookup_handles_windows_shims_nvm_ordering_and_path_prepend() {
    let win_names = candidate_names("codex", Some(".COM;.EXE;.BAT;.CMD;.JS"), true);
    assert_eq!(win_names, vec!["codex.com", "codex.exe", "codex.bat", "codex.cmd", "codex"]);
    assert_eq!(candidate_names("codex", None, false), vec!["codex"]);

    let dir = tempfile::tempdir().unwrap();
    let nvm_root = dir.path().join("versions").join("node");
    for ver in ["v9.11.2", "v20.19.1", "v24.24.0", "v22.9.0"] {
        fs::create_dir_all(nvm_root.join(ver).join("bin")).unwrap();
    }
    let bins = nvm_node_bins(&nvm_root);
    let ordered: Vec<&str> = bins
        .iter()
        .map(|p| p.parent().unwrap().file_name().unwrap().to_str().unwrap())
        .collect();
    assert_eq!(ordered, vec!["v24.24.0", "v22.9.0", "v20.19.1", "v9.11.2"]);

    // Windows shim resolution prefers .cmd over extensionless shell script.
    let npm_dir = dir.path().join("npm");
    fs::create_dir_all(&npm_dir).unwrap();
    fs::write(npm_dir.join("codex"), "#!/bin/sh\n").unwrap();
    fs::write(npm_dir.join("codex.cmd"), "@echo off\r\n").unwrap();
    let found = find_in_dirs("codex", &[npm_dir.clone()], Some(".EXE;.CMD"), true).unwrap();
    assert_eq!(found.file_name().unwrap(), "codex.cmd");

    let exe = npm_dir.join("codex");
    let updated = build_child_path_env(
        &exe,
        None,
        Some(std::ffi::OsStr::new("/usr/bin")),
        &[],
        None,
        false,
    )
    .unwrap();
    let parts: Vec<PathBuf> = std::env::split_paths(&updated).collect();
    assert_eq!(parts.first().map(PathBuf::as_path), Some(npm_dir.as_path()));
    let unchanged = build_child_path_env(&exe, None, Some(&updated), &[], None, false).unwrap();
    assert_eq!(unchanged, updated);
}

#[test]
fn refreshed_limits_merge_by_observed_time_and_make_empty_agents_available() {
    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let now_ms = now.timestamp_millis();
    let roots = UsageRoots::from_home(dir.path());
    let cache = Mutex::new(AgentUsageCache::default());

    // Initially neither Codex nor Antigravity has files or limits.
    let initial = snapshot_with(&cache, true, &roots, now).unwrap();
    assert!(!initial.agents[0].available);
    assert!(!initial.agents[2].available);

    // Record live Codex refresh with no rollout files: Codex becomes available.
    let refreshed_codex = RefreshedLimits {
        observed_at_ms: now_ms - 5_000,
        primary: Some(CodexRateWindow {
            used_percent: 30.0,
            window_minutes: 300,
            resets_at: Some(now.timestamp() + 3600),
        }),
        secondary: None,
        plan_type: Some("plus".to_owned()),
    };
    let snap = record_refreshed_and_snapshot(&cache, RefreshTool::Codex, refreshed_codex, &roots, now).unwrap();
    assert!(snap.agents[0].available);
    assert_eq!(snap.agents[0].limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent, Some(70.0));

    // An older rollout file must NOT overwrite the newer live refresh.
    let codex_file = dir.path().join(".codex/sessions/2026/11/20/rollout-1.jsonl");
    append(&codex_file, &format!("{}\n", codex_rate_line(now - Duration::seconds(60), 10.0)));
    let snap_older_file = snapshot_with(&cache, true, &roots, now).unwrap();
    assert_eq!(
        snap_older_file.agents[0].limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent,
        Some(70.0)
    );

    // A newer rollout file MUST beat the older live refresh.
    append(&codex_file, &format!("{}\n", codex_rate_line(now - Duration::seconds(1), 45.0)));
    let snap_newer_file = snapshot_with(&cache, true, &roots, now).unwrap();
    assert_eq!(
        snap_newer_file.agents[0].limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent,
        Some(55.0)
    );

    // Record live Antigravity refresh with no status-line file: Agy becomes available.
    let refreshed_agy = RefreshedLimits {
        observed_at_ms: now_ms - 1_000,
        primary: Some(CodexRateWindow {
            used_percent: 60.0,
            window_minutes: 300,
            resets_at: Some(now.timestamp() + 3600),
        }),
        secondary: Some(CodexRateWindow {
            used_percent: 20.0,
            window_minutes: 10_080,
            resets_at: Some(now.timestamp() + 86_400),
        }),
        plan_type: None,
    };
    let snap_agy = record_refreshed_and_snapshot(&cache, RefreshTool::Agy, refreshed_agy, &roots, now).unwrap();
    assert!(snap_agy.agents[2].available);
    let agy_limits = snap_agy.agents[2].limits.as_ref().unwrap();
    assert_eq!(agy_limits.primary.as_ref().unwrap().remaining_percent, Some(40.0));
    assert_eq!(agy_limits.secondary.as_ref().unwrap().remaining_percent, Some(80.0));

    // Once the reset time passes, refreshed limits report ended cleanly.
    let later = now + Duration::hours(2);
    let snap_expired = snapshot_with(&cache, true, &roots, later).unwrap();
    assert!(snap_expired.agents[2].limits.as_ref().unwrap().primary.as_ref().unwrap().ended);
    assert_eq!(snap_expired.agents[2].limits.as_ref().unwrap().primary.as_ref().unwrap().remaining_percent, None);
}

#[cfg(unix)]
pub(super) mod unix_fake_cli_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    // Serialize per-tool fake-CLI tests so parallel test threads do not trigger each other's
    // per-tool single-flight guard unexpectedly.
    pub(in crate::agent_usage::tests) static CODEX_TEST_LOCK: Mutex<()> = Mutex::new(());
    pub(in crate::agent_usage::tests) static AGY_TEST_LOCK: Mutex<()> = Mutex::new(());

    pub(in crate::agent_usage::tests) fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, body).unwrap();
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&path, perms).unwrap();
        path
    }

    #[test]
    fn fake_codex_rpc_succeeds_and_classifies_errors() {
        let _lock = CODEX_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let ok_script = write_script(
            dir.path(),
            "fake-codex-ok",
            r#"#!/bin/sh
read -r _init
printf '{"method":"notice","params":{}}\n'
printf '{"id":1,"result":{"userAgent":"fake"}}\n'
read -r _initialized
read -r _req
printf '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":18,"windowDurationMins":300,"resetsAt":1800003600},"secondary":{"usedPercent":42,"windowDurationMins":10080,"resetsAt":1800500000},"planType":"pro"}}}\n'
"#,
        );
        let res = refresh_with_command(
            RefreshTool::Codex,
            &ok_script,
            None,
            StdDuration::from_secs(5),
            1_800_000_000_000,
        )
        .expect("fake codex ok");
        assert_eq!(res.primary.unwrap().used_percent, 18.0);
        assert_eq!(res.secondary.unwrap().used_percent, 42.0);
        assert_eq!(res.plan_type.as_deref(), Some("pro"));

        let auth_script = write_script(
            dir.path(),
            "fake-codex-noauth",
            r#"#!/bin/sh
read -r _init
printf '{"id":1,"result":{}}\n'
read -r _initialized
read -r _req
printf '{"id":2,"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}\n'
"#,
        );
        assert_eq!(
            refresh_with_command(
                RefreshTool::Codex,
                &auth_script,
                None,
                StdDuration::from_secs(5),
                1_800_000_000_000,
            ),
            Err(RefreshError::NotSignedIn(RefreshTool::Codex))
        );
    }

    #[test]
    fn fake_agy_cli_succeeds_and_handles_missing_or_unauthenticated() {
        let _lock = AGY_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let ok_script = write_script(
            dir.path(),
            "fake-agy-ok",
            r#"#!/bin/sh
if [ "$1" != "usage" ] || [ "$2" != "--json" ]; then
  echo "unexpected args: $*" >&2
  exit 2
fi
printf '{"conversation_id":"","status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.6,"reset_time":"2026-12-26T18:00:00Z"}]}]}}}'
"#,
        );
        let now_ms = DateTime::parse_from_rfc3339("2026-12-26T15:00:00Z").unwrap().timestamp_millis();
        let res = refresh_with_command(
            RefreshTool::Agy,
            &ok_script,
            None,
            StdDuration::from_secs(5),
            now_ms,
        )
        .expect("fake agy ok");
        assert_eq!(res.primary.unwrap().used_percent, 40.0);

        let missing = dir.path().join("does-not-exist");
        assert_eq!(
            refresh_with_command(RefreshTool::Agy, &missing, None, StdDuration::from_secs(2), now_ms),
            Err(RefreshError::CliNotFound(RefreshTool::Agy))
        );
    }

    #[test]
    fn timeout_kills_child_and_descendant_and_single_flight_blocks_duplicate() {
        let _lock = AGY_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("grandchild.pid");
        let hang_script = write_script(
            dir.path(),
            "fake-agy-hang",
            &format!(
                "#!/bin/sh\nsleep 30 &\necho $! > \"{}\"\nwait\n",
                pid_file.display()
            ),
        );
        let script_clone = hang_script.clone();
        let handle = std::thread::spawn(move || {
            refresh_with_command(
                RefreshTool::Agy,
                &script_clone,
                None,
                StdDuration::from_millis(600),
                1_800_000_000_000,
            )
        });
        // Wait for the child to start and write its grandchild PID, then verify single-flight blocks a 2nd run.
        let mut grandchild_pid: Option<i32> = None;
        for _ in 0..40 {
            if let Ok(text) = fs::read_to_string(&pid_file) {
                if let Ok(pid) = text.trim().parse::<i32>() {
                    grandchild_pid = Some(pid);
                    break;
                }
            }
            std::thread::sleep(StdDuration::from_millis(15));
        }
        let dup = refresh_with_command(
            RefreshTool::Agy,
            &hang_script,
            None,
            StdDuration::from_millis(200),
            1_800_000_000_000,
        );
        assert_eq!(dup, Err(RefreshError::AlreadyRunning(RefreshTool::Agy)));

        let first = handle.join().unwrap();
        assert_eq!(first, Err(RefreshError::TimedOut(RefreshTool::Agy)));

        // Confirm the grandchild process in the child's process group was killed too.
        if let Some(pid) = grandchild_pid {
            let mut dead = false;
            for _ in 0..20 {
                let alive = unsafe { libc::kill(pid, 0) } == 0;
                if !alive {
                    dead = true;
                    break;
                }
                std::thread::sleep(StdDuration::from_millis(25));
            }
            assert!(dead, "grandchild process {pid} survived timeout cleanup");
        }
    }

    #[test]
    fn bounded_output_rejects_oversized_stdout() {
        let _lock = AGY_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let flood_script = write_script(
            dir.path(),
            "fake-agy-flood",
            "#!/bin/sh\ndd if=/dev/zero bs=65536 count=24 2>/dev/null | tr '\\0' 'a'\n",
        );
        let res = refresh_with_command(
            RefreshTool::Agy,
            &flood_script,
            None,
            StdDuration::from_secs(5),
            1_800_000_000_000,
        );
        assert!(matches!(res, Err(RefreshError::Failed(RefreshTool::Agy, _))));
    }
}
