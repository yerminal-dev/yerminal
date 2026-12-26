//! Regression tests for refresh process lifecycle, PATH/symlink resolution, ended-window
//! filtering, and `agents.toml` profile alias lookup.

use super::*;
use crate::agent_usage::refresh::cli::{build_child_path_env, nvm_node_bins};
use crate::agent_usage::refresh::parse::parse_agy_usage_output;
use crate::agent_usage::refresh::refresh_with_command;
use serde_json::json;
use std::time::{Duration as StdDuration, Instant};

#[test]
fn agy_parser_ignores_ended_windows_when_picking_busiest_group_and_bucket() {
    let now_ms = DateTime::parse_from_rfc3339("2026-12-26T12:00:00Z")
        .unwrap()
        .timestamp_millis();
    let payload = json!({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": [
                    {
                        "name": "Gemini Models",
                        "buckets": [
                            // Ended 5h bucket (reset in the past) with 95% used must NOT skew choice.
                            {
                                "id": "g_5h_old",
                                "window": "5h",
                                "remaining_fraction": 0.05,
                                "reset_time": "2026-12-26T11:00:00Z"
                            },
                            // Live weekly bucket with only 5% used.
                            {
                                "id": "g_w",
                                "window": "weekly",
                                "remaining_fraction": 0.95,
                                "reset_time": "2026-12-31T06:00:00Z"
                            }
                        ]
                    },
                    {
                        "name": "Claude and GPT models",
                        "buckets": [
                            // Within one group, live 60% bucket must beat an ended 99% bucket.
                            {
                                "id": "c_5h_ended",
                                "window": "5h",
                                "remaining_fraction": 0.01,
                                "reset_time": "2026-12-26T10:00:00Z"
                            },
                            {
                                "id": "c_5h_live",
                                "window": "5h",
                                "remaining_fraction": 0.40,
                                "reset_time": "2026-12-26T16:00:00Z"
                            },
                            {
                                "id": "c_w",
                                "window": "weekly",
                                "remaining_fraction": 0.90,
                                "reset_time": "2026-12-31T06:00:00Z"
                            }
                        ]
                    }
                ]
            }
        }
    });

    let limits = parse_agy_usage_output(&serde_json::to_vec(&payload).unwrap(), now_ms).unwrap();
    assert_eq!(limits.primary.unwrap().used_percent, 60.0);
    assert_eq!(limits.secondary.unwrap().used_percent, 10.0);
}

#[test]
fn agy_profile_id_honors_user_agy_entry_and_falls_back_to_antigravity_alias() {
    let dir_custom = tempfile::tempdir().unwrap();
    fs::write(
        dir_custom.path().join("agents.toml"),
        "[[agents]]\nid = \"agy\"\nname = \"Custom Agy\"\ncommand = \"/opt/custom/agy-bin\"\n",
    )
    .unwrap();
    let custom = crate::terminal::find_agent_profile_in(
        dir_custom.path(),
        RefreshTool::Agy.profile_id(),
    )
    .unwrap()
    .expect("custom agy profile");
    assert_eq!(custom.command, "/opt/custom/agy-bin");

    let dir_default = tempfile::tempdir().unwrap();
    let fallback = crate::terminal::find_agent_profile_in(
        dir_default.path(),
        RefreshTool::Agy.profile_id(),
    )
    .unwrap()
    .expect("bundled antigravity profile via agy alias");
    assert_eq!(fallback.id, "antigravity");
    assert_eq!(fallback.command, "agy");
}

#[test]
fn child_path_finds_fallback_node_for_shims_outside_nvm_and_resolves_symlinks() {
    let dir = tempfile::tempdir().unwrap();
    let npm_global_bin = dir.path().join("npm-global").join("bin");
    let local_bin = dir.path().join("local-bin");
    let pkg_dir = dir.path().join("pkg-target");
    let nvm_bin = dir.path().join("nvm").join("versions").join("node").join("v24.24.0").join("bin");
    let empty_sys = dir.path().join("empty-sys");
    for d in [&npm_global_bin, &local_bin, &pkg_dir, &nvm_bin, &empty_sys] {
        fs::create_dir_all(d).unwrap();
    }

    let codex_in_npm = npm_global_bin.join("codex");
    fs::write(&codex_in_npm, "#!/usr/bin/env node\n").unwrap();
    let target_script = pkg_dir.join("codex.js");
    fs::write(&target_script, "#!/usr/bin/env node\n").unwrap();
    let node_bin = nvm_bin.join("node");
    fs::write(&node_bin, "#!/bin/sh\n").unwrap();

    let fallback = nvm_node_bins(&dir.path().join("nvm").join("versions").join("node"));
    let path_for_npm = build_child_path_env(
        &codex_in_npm,
        None,
        Some(empty_sys.as_os_str()),
        &fallback,
        None,
        false,
    )
    .unwrap();
    let npm_parts: Vec<PathBuf> = std::env::split_paths(&path_for_npm).collect();
    assert!(npm_parts.contains(&npm_global_bin));
    assert!(npm_parts.contains(&nvm_bin));

    #[cfg(unix)]
    {
        let symlink_codex = local_bin.join("codex");
        std::os::unix::fs::symlink(&target_script, &symlink_codex).unwrap();
        let canonical = fs::canonicalize(&symlink_codex).unwrap();
        let path_for_link = build_child_path_env(
            &symlink_codex,
            Some(&canonical),
            Some(empty_sys.as_os_str()),
            &fallback,
            None,
            false,
        )
        .unwrap();
        let link_parts: Vec<PathBuf> = std::env::split_paths(&path_for_link).collect();
        assert!(link_parts.contains(&local_bin));
        assert!(link_parts.contains(&pkg_dir));
        assert!(link_parts.contains(&nvm_bin));

        // Double symlink (~/.local/bin/codex -> /custom-node/bin/codex -> ../pkg/codex.js) keeps
        // the intermediate symlink's directory on PATH so its sibling `node` is found.
        let custom_node_bin = dir.path().join("custom-node").join("bin");
        fs::create_dir_all(&custom_node_bin).unwrap();
        fs::write(custom_node_bin.join("node"), "#!/bin/sh\n").unwrap();
        let mid_link = custom_node_bin.join("codex");
        std::os::unix::fs::symlink(&target_script, &mid_link).unwrap();
        let outer_link = local_bin.join("codex-chained");
        std::os::unix::fs::symlink(&mid_link, &outer_link).unwrap();
        let outer_canonical = fs::canonicalize(&outer_link).unwrap();
        let path_chained = build_child_path_env(
            &outer_link,
            Some(&outer_canonical),
            Some(empty_sys.as_os_str()),
            &[],
            None,
            false,
        )
        .unwrap();
        let chained_parts: Vec<PathBuf> = std::env::split_paths(&path_chained).collect();
        assert!(chained_parts.contains(&local_bin));
        assert!(chained_parts.contains(&custom_node_bin));
        assert!(chained_parts.contains(&pkg_dir));
    }
}

#[cfg(unix)]
mod unix_regression_tests {
    use super::super::refresh::unix_fake_cli_tests::{write_script, AGY_TEST_LOCK, CODEX_TEST_LOCK};
    use super::*;

    fn wait_pid_dead(pid: i32, limit: StdDuration) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if (unsafe { libc::kill(pid, 0) }) != 0 {
                return true;
            }
            std::thread::sleep(StdDuration::from_millis(20));
        }
        (unsafe { libc::kill(pid, 0) }) != 0
    }

    fn read_pid_file(path: &Path, limit: StdDuration) -> Option<i32> {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if let Ok(text) = fs::read_to_string(path) {
                if let Ok(pid) = text.trim().parse::<i32>() {
                    return Some(pid);
                }
            }
            std::thread::sleep(StdDuration::from_millis(15));
        }
        None
    }

    #[test]
    fn codex_rpc_with_more_than_channel_capacity_lines_does_not_deadlock() {
        let _lock = CODEX_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("codex-spam-desc.pid");
        // Writes id=1, id=2, spawns a descendant holding pipes, and writes 60 extra notifications
        // (exceeding sync_channel(32)) without closing stdout.
        let spam_script = write_script(
            dir.path(),
            "fake-codex-spam",
            &format!(
                r#"#!/bin/sh
read -r _init
printf '{{"id":1,"result":{{"userAgent":"fake"}}}}\n'
read -r _initialized
read -r _req
sleep 30 &
echo $! > "{}"
printf '{{"id":2,"result":{{"rateLimits":{{"primary":{{"usedPercent":22,"windowDurationMins":300,"resetsAt":1800003600}}}}}}}}\n'
i=0
while [ "$i" -lt 60 ]; do
  printf '{{"method":"notice","params":{{"n":%d}}}}\n' "$i"
  i=$((i + 1))
done
exit 0
"#,
                pid_file.display()
            ),
        );
        let started = Instant::now();
        let res = refresh_with_command(
            RefreshTool::Codex,
            &spam_script,
            None,
            StdDuration::from_secs(5),
            1_800_000_000_000,
        )
        .expect("spam codex should succeed without deadlock");
        assert!(started.elapsed() < StdDuration::from_secs(3), "took {:?}", started.elapsed());
        assert_eq!(res.primary.unwrap().used_percent, 22.0);
        let desc_pid = read_pid_file(&pid_file, StdDuration::from_millis(200)).expect("descendant pid");
        assert!(
            wait_pid_dead(desc_pid, StdDuration::from_millis(800)),
            "descendant {desc_pid} survived codex rpc cleanup"
        );

        // InFlightGuard must have been released so a second refresh runs immediately.
        let _ = fs::remove_file(&pid_file);
        let second = refresh_with_command(
            RefreshTool::Codex,
            &spam_script,
            None,
            StdDuration::from_secs(5),
            1_800_000_000_000,
        )
        .expect("second codex refresh should succeed");
        assert_eq!(second.primary.unwrap().used_percent, 22.0);
        if let Some(pid2) = read_pid_file(&pid_file, StdDuration::from_millis(200)) {
            assert!(wait_pid_dead(pid2, StdDuration::from_millis(800)));
        }
    }

    #[test]
    fn wrapper_exiting_with_background_child_holding_pipes_kills_descendant_and_releases_guard() {
        let _lock = AGY_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("descendant.pid");
        let wrapper = write_script(
            dir.path(),
            "fake-agy-wrapper",
            &format!(
                r#"#!/bin/sh
sleep 30 &
echo $! > "{}"
printf '{{"conversation_id":"","status":"SUCCESS","num_turns":0,"command":{{"name":"usage","data":{{"groups":[{{"name":"Gemini Models","buckets":[{{"window":"5h","remaining_fraction":0.75,"reset_time":"2026-12-26T18:00:00Z"}}]}}]}}}}}}'
exit 0
"#,
                pid_file.display()
            ),
        );
        let now_ms = DateTime::parse_from_rfc3339("2026-12-26T15:00:00Z")
            .unwrap()
            .timestamp_millis();

        let started = Instant::now();
        let res = refresh_with_command(
            RefreshTool::Agy,
            &wrapper,
            None,
            StdDuration::from_secs(5),
            now_ms,
        )
        .expect("wrapper exiting with background child should still succeed within bound");
        assert!(started.elapsed() < StdDuration::from_secs(2), "took {:?}", started.elapsed());
        assert_eq!(res.primary.unwrap().used_percent, 25.0);

        let desc_pid = read_pid_file(&pid_file, StdDuration::from_millis(200)).expect("descendant pid");
        assert!(
            wait_pid_dead(desc_pid, StdDuration::from_millis(800)),
            "descendant {desc_pid} survived normal wrapper exit"
        );

        // Second refresh must be able to start and succeed.
        let _ = fs::remove_file(&pid_file);
        let second = refresh_with_command(
            RefreshTool::Agy,
            &wrapper,
            None,
            StdDuration::from_secs(5),
            now_ms,
        )
        .expect("second refresh should start and succeed");
        assert_eq!(second.primary.unwrap().used_percent, 25.0);
        if let Some(pid2) = read_pid_file(&pid_file, StdDuration::from_millis(200)) {
            assert!(wait_pid_dead(pid2, StdDuration::from_millis(800)));
        }
    }

    #[test]
    fn app_stop_kills_descendant_holding_pipes_and_releases_guard() {
        let _lock = AGY_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("stop-descendant.pid");
        let wrapper = write_script(
            dir.path(),
            "fake-agy-stop-wrapper",
            &format!(
                "#!/bin/sh\nsleep 30 &\necho $! > \"{}\"\nexit 0\n",
                pid_file.display()
            ),
        );
        let ok_script = write_script(
            dir.path(),
            "fake-agy-ok-after-stop",
            r#"#!/bin/sh
printf '{"conversation_id":"","status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.8,"reset_time":"2026-12-26T18:00:00Z"}]}]}}}'
"#,
        );
        let now_ms = DateTime::parse_from_rfc3339("2026-12-26T15:00:00Z")
            .unwrap()
            .timestamp_millis();

        let wrapper_clone = wrapper.clone();
        let started = Instant::now();
        let handle = std::thread::spawn(move || {
            refresh_with_command(
                RefreshTool::Agy,
                &wrapper_clone,
                None,
                StdDuration::from_secs(5),
                now_ms,
            )
        });

        let desc_pid = read_pid_file(&pid_file, StdDuration::from_secs(2)).expect("descendant pid");
        stop_all_refreshes();

        let res = handle.join().unwrap();
        assert!(started.elapsed() < StdDuration::from_secs(2), "took {:?}", started.elapsed());
        assert!(res.is_err(), "stopped refresh should not succeed");
        assert!(
            wait_pid_dead(desc_pid, StdDuration::from_millis(800)),
            "descendant {desc_pid} survived stop_all_refreshes"
        );

        // A second refresh must start cleanly after cancellation.
        let after = refresh_with_command(
            RefreshTool::Agy,
            &ok_script,
            None,
            StdDuration::from_secs(5),
            now_ms,
        )
        .expect("second refresh after stop_all_refreshes should succeed");
        assert_eq!(after.primary.unwrap().used_percent, 20.0);
    }

    #[test]
    fn symlinked_env_node_shim_runs_using_fallback_node_from_nvm_dir() {
        let _lock = CODEX_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let local_bin = dir.path().join("local-bin");
        let pkg_dir = dir.path().join("pkg-target");
        let nvm_bin = dir.path().join("nvm").join("versions").join("node").join("v24.24.0").join("bin");
        let empty_sys = dir.path().join("empty-sys");
        for d in [&local_bin, &pkg_dir, &nvm_bin, &empty_sys] {
            fs::create_dir_all(d).unwrap();
        }

        // Fake `node` binary in nvm dir executes the passed script via `/bin/sh` skipping line 1.
        write_script(
            &nvm_bin,
            "node",
            r#"#!/bin/sh
read -r _init
printf '{"id":1,"result":{"userAgent":"fake-node"}}\n'
read -r _initialized
read -r _req
printf '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":1800003600}}}}\n'
"#,
        );
        let real_shim = write_script(&pkg_dir, "codex.js", "#!/usr/bin/env node\n");
        let symlink_shim = local_bin.join("codex");
        std::os::unix::fs::symlink(&real_shim, &symlink_shim).unwrap();

        let fallback = nvm_node_bins(&dir.path().join("nvm").join("versions").join("node"));
        let canonical = fs::canonicalize(&symlink_shim).unwrap();

        // Use a minimal env-only dir so any system `node` in `/usr/bin` cannot mask the test.
        let env_only = dir.path().join("env-only");
        fs::create_dir_all(&env_only).unwrap();
        if Path::new("/usr/bin/env").is_file() {
            std::os::unix::fs::symlink("/usr/bin/env", env_only.join("env")).unwrap();
        }
        let strict_path = build_child_path_env(
            &symlink_shim,
            Some(&canonical),
            Some(env_only.as_os_str()),
            &fallback,
            None,
            false,
        )
        .unwrap();

        let res = refresh_with_command(
            RefreshTool::Codex,
            &symlink_shim,
            Some(&strict_path),
            StdDuration::from_secs(5),
            1_800_000_000_000,
        )
        .expect("symlinked #!/usr/bin/env node shim should find fallback node");
        assert_eq!(res.primary.unwrap().used_percent, 12.0);
    }
}
