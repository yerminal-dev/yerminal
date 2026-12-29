//! Connect and remove: what will happen (shown before the click) and doing it (after the click).

use super::read::{parse, read_bytes};
use super::{jsonc, run, Env, Server, Tool, SERVERS};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Connect,
    Remove,
}

#[derive(Debug, Serialize)]
pub struct Plan {
    /// The command Yerminal runs; `None` when it edits the file itself.
    pub command: Option<String>,
    /// The edit Yerminal makes, when there is no command.
    pub change: Option<String>,
    pub file: String,
    /// Of the file as it is now; an edit is refused when it no longer matches.
    pub fingerprint: Option<String>,
}

const OPENCODE_PATHS: &[&[&str]] = &[&["mcp"], &["mcp", "servers"]];
const KIMI_PATHS: &[&[&str]] = &[&["mcpServers"]];
const CHANGED: &str = "The file changed meanwhile. Nothing was changed.";

/// Whether Yerminal can do `action` for the tool at all.
pub(super) fn supported(env: &Env, tool: Tool, action: Action) -> bool {
    !(tool == Tool::Kimi && action == Action::Connect && !env.kimi_is_old())
}

/// The tool's own arguments; `None` when it has no command for this.
pub(super) fn arguments(
    env: &Env,
    server: &Server,
    tool: Tool,
    action: Action,
) -> Option<Vec<String>> {
    let name = server.name;
    let new_kimi = tool == Tool::Kimi && !env.kimi_is_old();
    let mut args: Vec<&str> = vec!["mcp"];
    match action {
        _ if new_kimi => return None,
        Action::Connect => {
            args.push("add");
            match tool {
                Tool::Claude => args.extend(["-s", "user"]),
                Tool::OpenCode => args.push("--global"),
                Tool::Kimi => args.extend(["--transport", "stdio"]),
                Tool::Codex | Tool::Antigravity => {}
            }
            args.extend([name, "--", "npx", "-y", server.package]);
        }
        Action::Remove => {
            args.push("remove");
            match tool {
                Tool::OpenCode => return None,
                Tool::Claude => args.extend(["-s", "user"]),
                _ => {}
            }
            args.push(name);
        }
    }
    Some(args.into_iter().map(str::to_owned).collect())
}

fn lookup(server: &str, tool: &str) -> Result<(&'static Server, Tool), String> {
    let server = SERVERS
        .iter()
        .find(|item| item.name == server)
        .ok_or("Unknown MCP server")?;
    Ok((server, Tool::from_id(tool).ok_or("Unknown tool")?))
}

/// The paths an own edit may touch. Claude Code's file has none: it is never edited here.
fn paths(tool: Tool) -> Option<&'static [&'static [&'static str]]> {
    match tool {
        Tool::OpenCode => Some(OPENCODE_PATHS),
        Tool::Kimi => Some(KIMI_PATHS),
        Tool::Claude | Tool::Codex | Tool::Antigravity => None,
    }
}

/// The file that holds the entry to take out, with its text.
fn holding(env: &Env, server: &Server, tool: Tool) -> Result<(PathBuf, String), String> {
    let paths = paths(tool).ok_or("Yerminal does not edit this file")?;
    for file in env.config_files(tool) {
        let Some(bytes) = read_bytes(&file).map_err(|_| "Could not read the file")? else {
            continue;
        };
        parse(tool, &bytes).map_err(|_| "Could not read the file")?;
        let text = String::from_utf8(bytes).map_err(|_| "Could not read the file")?;
        if jsonc::location(&text, paths, server.name).is_some() {
            return Ok((file, text));
        }
    }
    Err("The entry is no longer there".into())
}

fn fingerprint(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn check(env: &Env, server: &Server, tool: Tool, action: Action) -> Result<PathBuf, String> {
    let program = env
        .find_program(tool.program())
        .ok_or_else(|| format!("{} is not installed", tool.label()))?;
    if action == Action::Connect && !server.published() {
        return Err("Not published yet".into());
    }
    if !supported(env, tool, action) {
        return Err(format!("{} has no command to add a server", tool.label()));
    }
    Ok(program)
}

pub fn plan(env: &Env, server: &str, tool: &str, action: Action) -> Result<Plan, String> {
    let (server, tool) = lookup(server, tool)?;
    check(env, server, tool, action)?;
    if let Some(args) = arguments(env, server, tool, action) {
        let command = format!("{} {}", tool.program(), args.join(" "));
        return Ok(Plan {
            command: Some(command),
            change: None,
            file: env.shown(&env.write_file(tool)),
            fingerprint: None,
        });
    }
    let (file, text) = holding(env, server, tool)?;
    let path =
        jsonc::location(&text, paths(tool).unwrap_or_default(), server.name).unwrap_or_default();
    let mut change = String::from("delete ");
    for step in path.iter().chain([&server.name]) {
        change.push_str(&format!("\"{step}\" → "));
    }
    change.truncate(change.len() - " → ".len());
    Ok(Plan {
        command: None,
        change: Some(change),
        file: env.shown(&file),
        fingerprint: Some(fingerprint(text.as_bytes())),
    })
}

pub fn apply(
    env: &Env,
    server: &str,
    tool: &str,
    action: Action,
    expected: Option<&str>,
) -> Result<(), String> {
    let (server, tool) = lookup(server, tool)?;
    let program = check(env, server, tool, action)?;
    if let Some(args) = arguments(env, server, tool, action) {
        return run::run(env, &program, &args);
    }
    let (file, text) = holding(env, server, tool)?;
    if expected != Some(fingerprint(text.as_bytes()).as_str()) {
        return Err(CHANGED.into());
    }
    let next = jsonc::remove(&text, paths(tool).unwrap_or_default(), server.name)
        .ok_or("Yerminal could not take the entry out safely. Nothing was changed.")?;
    replace(&file, text.as_bytes(), next.as_bytes(), || {})
}

/// Writes `next` over `file` in one step, keeping `old` beside it. Refused when the file no longer
/// holds `old`. `before_swap` is where tests change the file.
pub(super) fn replace(
    file: &Path,
    old: &[u8],
    next: &[u8],
    before_swap: impl FnOnce(),
) -> Result<(), String> {
    let fail = |error: std::io::Error| format!("Could not write the file: {error}");
    // Through a link to the file itself, so the link stays a link.
    let target = std::fs::canonicalize(file).map_err(fail)?;
    let permissions = std::fs::metadata(&target).map_err(fail)?.permissions();
    let beside = |suffix: &str| {
        let mut name = target.file_name().unwrap_or_default().to_os_string();
        name.push(suffix);
        target.with_file_name(name)
    };
    let write = |path: &Path, bytes: &[u8]| -> std::io::Result<()> {
        let _ = std::fs::remove_file(path);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options.open(path)?;
        out.write_all(bytes)?;
        out.set_permissions(permissions.clone())?;
        out.sync_all()
    };
    write(&beside(".yerminal-backup"), old).map_err(fail)?;
    let temporary = beside(&format!(".yerminal-{}", std::process::id()));
    let swapped = write(&temporary, next).map_err(fail).and_then(|()| {
        before_swap();
        if std::fs::read(&target).map_err(fail)? != old {
            return Err(CHANGED.to_owned());
        }
        std::fs::rename(&temporary, &target).map_err(fail)
    });
    if swapped.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    swapped
}
