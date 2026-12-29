use super::*;

#[test]
fn off_reads_nothing() {
    let off = listing(false, || {
        panic!("the environment was asked for while checking is off")
    });
    assert!(!off.checking);
    assert_eq!(off.servers.len(), 5);
    assert!(off.servers.iter().all(|server| server
        .connected
        .values()
        .all(|state| *state == State::Unknown)));
    assert!(
        !commands::checking(),
        "the process starts with checking off"
    );
}

#[test]
fn each_format_gives_only_yerminal_names() {
    let json = br#"{"mcpServers":{"yerminal-design":{"command":"anything"},"other":{}}}"#;
    for tool in [Tool::Claude, Tool::Antigravity, Tool::Kimi] {
        assert_eq!(parse(tool, json), Ok(only(&["yerminal-design"])));
    }
    let toml = b"model = \"x\"\n[mcp_servers.yerminal-agents]\ncommand = \"npx\"\n[mcp_servers.other]\ncommand = \"y\"\n";
    assert_eq!(parse(Tool::Codex, toml), Ok(only(&["yerminal-agents"])));
    let old = br#"{ "mcp": { "yerminal-apps": {"type":"local"} } }"#;
    let new = b"// c\n{ \"mcp\": { /* c */ \"servers\": { \"yerminal-usage\": {\"url\":\"http://a//b\"}, }, }, }\n";
    assert_eq!(parse(Tool::OpenCode, old), Ok(only(&["yerminal-apps"])));
    assert_eq!(parse(Tool::OpenCode, new), Ok(only(&["yerminal-usage"])));
    assert_eq!(
        parse(
            Tool::Claude,
            b"{\"projects\":{\"/a\":{\"mcpServers\":{\"yerminal-apps\":{}}}}}"
        ),
        Ok(Found::default()),
        "user scope only"
    );
}

#[test]
fn broken_huge_and_unreadable_files_cannot_be_checked() {
    for tool in Tool::ALL {
        assert_eq!(parse(tool, b"{ not"), Err(Broken), "{tool:?}");
        assert_eq!(parse(tool, &[0xff, 0xfe]), Err(Broken));
    }
    assert_eq!(parse(Tool::Claude, b"{\"mcpServers\":3}"), Err(Broken));
    let home = Home::new();
    let file = home.write(".claude.json", "");
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    assert_eq!(read_tool(&home.env(), Tool::Claude), Err(Broken));
    std::fs::create_dir_all(home.path(".codex/config.toml")).unwrap();
    assert_eq!(read_tool(&home.env(), Tool::Codex), Err(Broken));
    assert_eq!(
        read_tool(&home.env(), Tool::Antigravity),
        Ok(Found::default()),
        "no file, no servers"
    );
}

#[cfg(unix)]
#[test]
fn states_and_nothing_else_of_the_claude_file() {
    const CANARY: &str = "canary-7f3a";
    let home = Home::new();
    home.program("claude", "exit 0");
    home.program("codex", "exit 0");
    home.write(
        ".codex/config.toml",
        format!("token = \"{CANARY}\"\n[broken"),
    );
    let text = format!(
        r#"{{"oauthAccount":{{"emailAddress":"{CANARY}@example.com"}},"userID":"{CANARY}","mcpServers":{{"yerminal-agents":{{"env":{{"KEY":"{CANARY}"}}}},"{CANARY}":{{}}}}}}"#
    );
    home.write(".claude.json", &text);
    let list = listing(true, || home.env());
    let agents = &list.servers[index("yerminal-agents")];
    assert_eq!(agents.connected["claude"], State::Connected);
    assert_eq!(agents.connected["codex"], State::Unknown);
    assert_eq!(agents.connected["kimi"], State::NotInstalled);
    assert_eq!(
        list.servers[index("yerminal-design")].connected["claude"],
        State::NotConnected
    );
    let shown = serde_json::to_string(&list).unwrap() + &format!("{list:?}");
    assert!(!shown.contains(CANARY), "{shown}");

    let planned = plan(&home.env(), "yerminal-agents", "claude", Action::Remove).unwrap();
    assert!(!format!("{planned:?}").contains(CANARY));
    for broken in [
        format!("{{\"userID\":\"{CANARY}\""),
        format!("{{\"mcpServers\":\"{CANARY}\"}}"),
    ] {
        home.write(".claude.json", broken);
        let list = listing(true, || home.env());
        assert_eq!(list.servers[0].connected["claude"], State::Unknown);
        assert!(!serde_json::to_string(&list).unwrap().contains(CANARY));
    }
}

#[test]
fn the_config_places_follow_the_tools_own_variables() {
    let home = Home::new();
    let mut env = home.env();
    assert_eq!(
        env.write_file(Tool::OpenCode),
        home.path(".config/opencode/opencode.json")
    );
    home.write(".config/opencode/opencode.jsonc", "{}");
    assert_eq!(
        env.write_file(Tool::OpenCode),
        home.path(".config/opencode/opencode.jsonc")
    );
    env.claude_dir = Some(home.path("c"));
    env.codex_home = Some(home.path("x"));
    assert_eq!(env.write_file(Tool::Claude), home.path("c/.claude.json"));
    assert_eq!(env.write_file(Tool::Codex), home.path("x/config.toml"));
    assert_eq!(env.write_file(Tool::Kimi), home.path(".kimi-code/mcp.json"));
    std::fs::create_dir(home.path(".kimi")).unwrap();
    assert_eq!(env.write_file(Tool::Kimi), home.path(".kimi/mcp.json"));
    std::fs::create_dir(home.path(".kimi-code")).unwrap();
    assert_eq!(env.write_file(Tool::Kimi), home.path(".kimi-code/mcp.json"));
}
