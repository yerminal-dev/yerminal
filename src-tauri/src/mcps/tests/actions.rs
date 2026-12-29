use super::*;

const PATHS: &[&[&str]] = &[&["mcp"], &["mcp", "servers"]];

fn cut(text: &str, name: &str) -> String {
    jsonc::remove(text, PATHS, name).unwrap()
}

#[test]
fn removing_keeps_comments_order_and_every_other_byte() {
    let text = "// top\n{\n  \"theme\": \"x\", // why\n  \"mcp\": {\n    \"servers\": {\n      \"a\": {\"url\": \"u\"}, /* a */\n      \"yerminal-design\": {\n        \"command\": [\"npx\", \"}\"]\n      },\n      // about b\n      \"b\": {}\n    }\n  }\n}\n";
    let expected = text.replace(
        "      \"yerminal-design\": {\n        \"command\": [\"npx\", \"}\"]\n      },\n",
        "",
    );
    assert_eq!(cut(text, "yerminal-design"), expected);

    let last = "{\r\n  \"mcp\": {\r\n    \"a\": 1,\r\n    \"yerminal-apps\": {}\r\n  }\r\n}";
    assert_eq!(
        cut(last, "yerminal-apps"),
        "{\r\n  \"mcp\": {\r\n    \"a\": 1\r\n  }\r\n}"
    );
    assert_eq!(
        cut("{\"mcp\":{\"yerminal-apps\":{},}}", "yerminal-apps"),
        "{\"mcp\":{}}"
    );
    assert_eq!(
        cut("{\"mcp\":{\"a\":1,\"yerminal-apps\":2}}", "yerminal-apps"),
        "{\"mcp\":{\"a\":1}}"
    );
    assert_eq!(
        cut(
            "{\"mcp\":{\"yerminal-apps\":1,\"servers\":{\"yerminal-apps\":2}}}",
            "yerminal-apps"
        ),
        "{\"mcp\":{\"servers\":{}}}"
    );
    let comment = "{\"mcp\":{\n\"a\":1, // x\n\"yerminal-apps\":2}}";
    assert_eq!(
        cut(comment, "yerminal-apps"),
        "{\"mcp\":{\n\"a\":1 // x\n}}"
    );
    assert_eq!(jsonc::remove(comment, PATHS, "yerminal-design"), None);
}

#[test]
fn a_file_changed_meanwhile_is_left_alone() {
    let home = Home::new();
    let file = home.write("f.json", "old");
    let refused = replace(&file, b"old", b"new", || {
        std::fs::write(&file, "theirs").unwrap()
    });
    assert!(refused.unwrap_err().contains("changed meanwhile"));
    assert_eq!(home.read("f.json"), "theirs");
    assert_eq!(
        std::fs::read_dir(home.dir.path()).unwrap().count(),
        3,
        "bin, the file, the backup"
    );
}

#[cfg(unix)]
#[test]
fn opencode_entry_is_removed_by_yerminal_with_a_backup() {
    use std::os::unix::fs::PermissionsExt;
    let home = Home::new();
    home.program("opencode", "echo must-not-run >&2; exit 1");
    let text = "{\n  // keep\n  \"mcp\": { \"servers\": { \"yerminal-design\": {} } }\n}\n";
    let real = home.write("dotfiles/opencode.json", text);
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o640)).unwrap();
    std::fs::create_dir_all(home.path(".config/opencode")).unwrap();
    std::os::unix::fs::symlink(&real, home.path(".config/opencode/opencode.json")).unwrap();
    let planned = plan(&home.env(), "yerminal-design", "opencode", Action::Remove).unwrap();
    assert_eq!(planned.command, None);
    assert_eq!(
        planned.change.as_deref(),
        Some("delete \"mcp\" → \"servers\" → \"yerminal-design\"")
    );
    assert_eq!(planned.file, "~/.config/opencode/opencode.json");
    assert_eq!(
        home.read("dotfiles/opencode.json"),
        text,
        "planning changes nothing"
    );

    let stale = apply(
        &home.env(),
        "yerminal-design",
        "opencode",
        Action::Remove,
        Some("other"),
    );
    assert!(stale.unwrap_err().contains("changed meanwhile"));
    apply(
        &home.env(),
        "yerminal-design",
        "opencode",
        Action::Remove,
        planned.fingerprint.as_deref(),
    )
    .unwrap();
    assert_eq!(
        home.read("dotfiles/opencode.json"),
        "{\n  // keep\n  \"mcp\": { \"servers\": {  } }\n}\n"
    );
    assert_eq!(home.read("dotfiles/opencode.json.yerminal-backup"), text);
    assert_eq!(
        std::fs::metadata(&real).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert!(
        std::fs::symlink_metadata(home.path(".config/opencode/opencode.json"))
            .unwrap()
            .is_symlink()
    );
}

#[cfg(unix)]
#[test]
fn each_tool_runs_its_own_command_as_a_list() {
    let home = Home::new();
    for tool in Tool::ALL {
        home.program(tool.program(), "for a in \"$@\"; do echo \"$a\"; done > \"$(dirname \"$0\")/../$(basename \"$0\").args\"");
    }
    std::fs::create_dir(home.path(".kimi")).unwrap();
    let add = "-- npx -y @yerminal/apps-mcp";
    let commands = [
        (
            "claude",
            format!("mcp add -s user yerminal-apps {add}"),
            "mcp remove -s user yerminal-apps",
        ),
        (
            "codex",
            format!("mcp add yerminal-apps {add}"),
            "mcp remove yerminal-apps",
        ),
        (
            "antigravity",
            format!("mcp add yerminal-apps {add}"),
            "mcp remove yerminal-apps",
        ),
        (
            "opencode",
            format!("mcp add --global yerminal-apps {add}"),
            "",
        ),
        (
            "kimi",
            format!("mcp add --transport stdio yerminal-apps {add}"),
            "mcp remove yerminal-apps",
        ),
    ];
    for (tool, connect, remove) in commands {
        for (action, expected) in [
            (Action::Connect, connect.as_str()),
            (Action::Remove, remove),
        ] {
            if expected.is_empty() {
                continue;
            }
            let planned = plan(&home.env(), "yerminal-apps", tool, action).unwrap();
            let program = Tool::from_id(tool).unwrap().program();
            assert_eq!(planned.command.unwrap(), format!("{program} {expected}"));
            assert!(
                !home.path(&format!("{program}.args")).exists(),
                "planning runs nothing"
            );
            apply(&home.env(), "yerminal-apps", tool, action, None).unwrap();
            assert_eq!(
                home.read(&format!("{program}.args"))
                    .lines()
                    .collect::<Vec<_>>()
                    .join(" "),
                expected
            );
            std::fs::remove_file(home.path(&format!("{program}.args"))).unwrap();
        }
    }
}

#[cfg(unix)]
#[test]
fn kimi_code_has_no_add_command_and_its_entry_is_removed_in_the_file() {
    let home = Home::new();
    home.program("kimi", "exit 1");
    home.write(
        ".kimi-code/mcp.json",
        "{\"mcpServers\":{\"yerminal-apps\":{},\"a\":{}}}",
    );
    assert!(plan(&home.env(), "yerminal-apps", "kimi", Action::Connect)
        .unwrap_err()
        .contains("no command"));
    let planned = plan(&home.env(), "yerminal-apps", "kimi", Action::Remove).unwrap();
    apply(
        &home.env(),
        "yerminal-apps",
        "kimi",
        Action::Remove,
        planned.fingerprint.as_deref(),
    )
    .unwrap();
    assert_eq!(
        home.read(".kimi-code/mcp.json"),
        "{\"mcpServers\":{\"a\":{}}}"
    );
}

#[cfg(unix)]
#[test]
fn failing_hanging_and_missing_programs() {
    let home = Home::new();
    let missing = plan(&home.env(), "yerminal-apps", "codex", Action::Connect).unwrap_err();
    assert_eq!(missing, "Codex is not installed");
    home.program("codex", "exit 3");
    let failed = apply(&home.env(), "yerminal-apps", "codex", Action::Connect, None).unwrap_err();
    assert!(
        failed.starts_with("Codex could not do this (exit code 3)."),
        "{failed}"
    );
    home.program("codex", "sleep 30 & sleep 30");
    let mut env = home.env();
    env.limit = Duration::from_millis(300);
    let start = Instant::now();
    let hung = apply(&env, "yerminal-apps", "codex", Action::Connect, None).unwrap_err();
    assert!(hung.contains("did not finish"), "{hung}");
    assert!(start.elapsed() < Duration::from_secs(5));
    let unpublished = apply(
        &home.env(),
        "yerminal-usage",
        "codex",
        Action::Connect,
        None,
    )
    .unwrap_err();
    assert_eq!(unpublished, "Not published yet");
}

#[test]
fn the_bridge_answer() {
    tauri::async_runtime::block_on(bridge_answer());
}

async fn bridge_answer() {
    let off = crate::bridge::mcps::answer(false, || panic!("read while off"))
        .await
        .unwrap();
    assert_eq!(off["checking"], false);
    assert_eq!(off["servers"][0]["name"], "yerminal-mcps");
    assert_eq!(off["servers"][0]["published"], false);
    assert_eq!(off["servers"][1]["published"], true);
    assert_eq!(off["servers"][1]["connected"]["claude"], "unknown");
    let home = Home::new();
    let env = home.env();
    let on = crate::bridge::mcps::answer(true, move || env)
        .await
        .unwrap();
    assert_eq!(
        on["servers"][4]["connected"]["antigravity"],
        "not_installed"
    );
    let names: Vec<_> = on["servers"][0]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert_eq!(
        names,
        [
            "connected",
            "example",
            "name",
            "package",
            "published",
            "summary"
        ]
    );
}
