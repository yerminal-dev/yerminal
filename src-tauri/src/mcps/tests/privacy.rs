//! From the independent review: nothing foreign leaves a file, and odd files are not read.
use super::*;
use crate::mcps::read;
use std::os::unix::fs::PermissionsExt;

fn install_all(home: &Home) {
    for tool in Tool::ALL {
        home.program(tool.program(), "exit 0");
    }
}

const CANARY: [&str; 5] = [
    "CANARY_ACCOUNT_MAIL_7f3a",
    "CANARY_TOKEN_9b2c",
    "CANARY_COMMAND_4d1e",
    "CANARY_ENV_VALUE_8e0f",
    "CANARY_FOREIGN_SERVER_5a6b",
];

fn formats(home: &Home) {
    home.write(
        ".claude.json",
        format!(
            r#"{{"oauthAccount":{{"emailAddress":"{a}"}},"primaryApiKey":"{b}",
            "mcpServers":{{"yerminal-mcps":{{"command":"{c}","env":{{"T":"{d}"}}}},"{e}":{{"command":"{c}"}}}},
            "projects":{{"/x":{{"mcpServers":{{"yerminal-agents":{{}}}}}}}}}}"#,
            a = CANARY[0], b = CANARY[1], c = CANARY[2], d = CANARY[3], e = CANARY[4]
        ),
    );
    home.write(
        ".codex/config.toml",
        format!(
            "api_key = \"{b}\"\n[mcp_servers.yerminal-design]\ncommand = \"{c}\"\n[mcp_servers.\"{e}\"]\ncommand = \"{c}\"\n[projects.\"/x\"]\ntrust = \"{a}\"\n",
            a = CANARY[0], b = CANARY[1], c = CANARY[2], e = CANARY[4]
        ),
    );
    home.write(
        ".gemini/config/mcp_config.json",
        format!(
            r#"{{"mcpServers":{{"yerminal-apps":{{"command":"{c}"}},"{e}":{{}}}},"token":"{b}"}}"#,
            b = CANARY[1],
            c = CANARY[2],
            e = CANARY[4]
        ),
    );
    home.write(
        ".config/opencode/opencode.jsonc",
        format!(
            "// {a}\n{{\n \"mcp\": {{ \"servers\": {{ \"yerminal-usage\": {{\"environment\":{{\"K\":\"{d}\"}}}}, \"{e}\": {{}}, }}, \"{e}\": {{}} }},\n \"apiKey\": \"{b}\",\n}}\n",
            a = CANARY[0], b = CANARY[1], d = CANARY[3], e = CANARY[4]
        ),
    );
    home.write(
        ".kimi/mcp.json",
        format!(
            r#"{{"mcpServers":{{"yerminal-agents":{{"command":"{c}"}}}},"auth":"{b}","{e}":{{}}}}"#,
            b = CANARY[1],
            c = CANARY[2],
            e = CANARY[4]
        ),
    );
}

#[test]
fn secrets_and_foreign_names_never_reach_the_page() {
    let home = Home::new();
    install_all(&home);
    formats(&home);
    let env = home.env();
    let json = serde_json::to_string(&listing(true, || env.clone())).unwrap();
    for canary in CANARY {
        assert!(!json.contains(canary), "{canary} in listing: {json}");
    }
    let list = listing(true, || env.clone());
    let state = |name: &str, tool: &str| {
        let server = list.servers.iter().find(|s| s.name == name).unwrap();
        server.connected[tool]
    };
    assert_eq!(state("yerminal-mcps", "claude"), State::Connected);
    assert_eq!(
        state("yerminal-agents", "claude"),
        State::NotConnected,
        "project scope must not count"
    );
    assert_eq!(state("yerminal-design", "codex"), State::Connected);
    assert_eq!(state("yerminal-apps", "antigravity"), State::Connected);
    assert_eq!(state("yerminal-usage", "opencode"), State::Connected);
    assert_eq!(state("yerminal-agents", "kimi"), State::Connected);
    for tool in ["claude", "codex", "antigravity", "opencode", "kimi"] {
        for server in [
            "yerminal-mcps",
            "yerminal-agents",
            "yerminal-design",
            "yerminal-apps",
            "yerminal-usage",
        ] {
            let p = plan(&env, server, tool, Action::Remove);
            if let Ok(p) = p {
                let text = format!("{:?}", p);
                for canary in CANARY {
                    assert!(!text.contains(canary), "{canary} in plan {text}");
                }
            }
        }
    }
}

#[test]
fn odd_files_are_broken_without_waiting() {
    let home = Home::new();
    install_all(&home);
    let env = home.env();
    // FIFO in place of Claude's file: must not block, must be Could not check.
    let path = home.path(".claude.json");
    let c = std::ffi::CString::new(path.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o644) }, 0);
    let start = Instant::now();
    let fifo = read::read_tool(&env, Tool::Claude);
    assert!(fifo.is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
    std::fs::remove_file(&path).unwrap();
    // Directory in place.
    std::fs::create_dir(&path).unwrap();
    assert!(read::read_tool(&env, Tool::Claude).is_err());
    std::fs::remove_dir(&path).unwrap();
    // 20 MB + 1 byte file.
    let big = home.path(".claude.json");
    let f = std::fs::File::create(&big).unwrap();
    f.set_len(20 * 1024 * 1024 + 1).unwrap();
    assert!(read::read_tool(&env, Tool::Claude).is_err());
    drop(f);
    let mut body = b"{}".to_vec();
    body.resize(20 * 1024 * 1024, b' ');
    std::fs::write(&big, &body).unwrap();
    // Exactly 20 MB is still read.
    assert!(read::read_tool(&env, Tool::Claude).is_ok());
    std::fs::remove_file(&big).unwrap();
    // Invalid UTF-8.
    home.write(
        ".claude.json",
        b"{\"mcpServers\":{\"yerminal-apps\":\"\xff\xfe\"}}",
    );
    assert!(read::read_tool(&env, Tool::Claude).is_err());
    // Symlink to a real file: read through.
    std::fs::remove_file(home.path(".claude.json")).unwrap();
    let real = home.write("real.json", r#"{"mcpServers":{"yerminal-apps":{}}}"#);
    std::os::unix::fs::symlink(&real, home.path(".claude.json")).unwrap();
    assert!(read::read_tool(&env, Tool::Claude).unwrap()[index("yerminal-apps")]);
    // Symlink to a FIFO.
    std::fs::remove_file(home.path(".claude.json")).unwrap();
    let fifo2 = home.path("fifo2");
    let c2 = std::ffi::CString::new(fifo2.to_str().unwrap()).unwrap();
    unsafe { libc::mkfifo(c2.as_ptr(), 0o644) };
    std::os::unix::fs::symlink(&fifo2, home.path(".claude.json")).unwrap();
    let start = Instant::now();
    assert!(read::read_tool(&env, Tool::Claude).is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
    // Unreadable file (mode 000) when not root.
    std::fs::remove_file(home.path(".claude.json")).unwrap();
    let locked = home.write(".claude.json", "{}");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = read::read_tool(&env, Tool::Claude);
    // Root reads it all the same.
    assert!(unreadable.is_err() || unsafe { libc::geteuid() } == 0);
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();
}
