//! What the independent review asked for.
use super::*;

fn remove(env: &Env, server: &str, tool: &str) {
    let planned = plan(env, server, tool, Action::Remove).unwrap();
    apply(
        env,
        server,
        tool,
        Action::Remove,
        planned.fingerprint.as_deref(),
    )
    .unwrap();
}

#[cfg(unix)]
#[test]
fn an_existing_backup_is_never_replaced() {
    let home = Home::new();
    home.program("opencode", "exit 0");
    let dir = ".config/opencode";
    let first = "{\"mcp\":{\"yerminal-apps\":{},\"yerminal-usage\":{},\"yerminal-design\":{}}}";
    home.write(&format!("{dir}/opencode.json"), first);
    home.write(
        &format!("{dir}/opencode.json.yerminal-2"),
        "a file of the user",
    );
    remove(&home.env(), "yerminal-apps", "opencode");
    let second = home.read(&format!("{dir}/opencode.json"));
    remove(&home.env(), "yerminal-usage", "opencode");
    let third = home.read(&format!("{dir}/opencode.json"));
    remove(&home.env(), "yerminal-design", "opencode");
    assert_eq!(
        home.read(&format!("{dir}/opencode.json.yerminal-backup")),
        first
    );
    assert_eq!(
        home.read(&format!("{dir}/opencode.json.yerminal-backup-2")),
        second
    );
    assert_eq!(
        home.read(&format!("{dir}/opencode.json.yerminal-backup-3")),
        third
    );
    assert_eq!(
        home.read(&format!("{dir}/opencode.json.yerminal-2")),
        "a file of the user"
    );
    assert_eq!(
        std::fs::read_dir(home.path(dir)).unwrap().count(),
        5,
        "one new file per edit"
    );
}

#[test]
fn the_bridge_keys_are_the_ones_the_package_reads() {
    let list = listing(false, || unreachable!());
    let keys: Vec<_> = list.servers[0].connected.keys().copied().collect();
    assert_eq!(keys, ["antigravity", "claude", "codex", "kimi", "opencode"]);
}

#[test]
fn kimi_reads_plain_json_only_and_so_does_yerminal() {
    for text in [
        "{\"mcpServers\":{\"yerminal-apps\":{},}}",
        "// c\n{\"mcpServers\":{}}",
    ] {
        assert_eq!(parse(Tool::Kimi, text.as_bytes()), Err(Broken), "{text}");
    }
}

#[cfg(unix)]
#[test]
fn a_clis_own_words_never_leave() {
    let home = Home::new();
    home.program("claude", "echo CANARY_TOKEN; echo CANARY_TOKEN >&2; exit 3");
    let failed = apply(
        &home.env(),
        "yerminal-apps",
        "claude",
        Action::Connect,
        None,
    )
    .unwrap_err();
    assert_eq!(
        failed,
        "Claude Code could not do this (exit code 3). Run the command in a terminal to see why."
    );
    home.program("claude", "echo CANARY_TOKEN >&2; sleep 30");
    let mut env = home.env();
    env.limit = Duration::from_secs(1);
    let hung = apply(&env, "yerminal-apps", "claude", Action::Connect, None).unwrap_err();
    assert_eq!(hung, "Claude Code did not finish in 1 seconds.");
}

#[cfg(unix)]
#[test]
fn without_an_absolute_home_nothing_is_read() {
    let home = Home::new();
    for tool in Tool::ALL {
        home.program(tool.program(), "exit 0");
    }
    for bad in ["", "relative/home"] {
        let mut env = home.env();
        env.home = PathBuf::from(bad);
        let list = listing(true, || env.clone());
        assert!(
            list.servers.iter().all(|server| server
                .connected
                .values()
                .all(|state| *state == State::Unknown)),
            "{bad}"
        );
        for tool in Tool::ALL {
            assert_eq!(read_tool(&env, tool), Err(Broken), "{bad} {tool:?}");
            assert!(plan(&env, "yerminal-apps", tool.id(), Action::Connect).is_err());
            assert!(apply(&env, "yerminal-apps", tool.id(), Action::Remove, None).is_err());
        }
    }
    // A relative folder of a tool's own is not read either.
    let mut env = home.env();
    env.codex_home = Some(PathBuf::from("codex"));
    assert_eq!(read_tool(&env, Tool::Codex), Err(Broken));
    assert!(plan(&env, "yerminal-apps", "codex", Action::Connect).is_err());
}
