//! Where each tool keeps its user-scope MCP servers, and reading only Yerminal's names from there.
//! The places come from the tools' own CLIs. Parser errors are dropped: they can quote the file.

use super::{jsonc, Tool, SERVERS};
use serde::de::{Deserializer, IgnoredAny, MapAccess, Visitor};
use serde::Deserialize;
use std::borrow::Cow;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Largest config file that is read.
pub(super) const MAX_BYTES: u64 = 20 * 1024 * 1024;
/// Longest a tool's own command may run.
const LIMIT: Duration = Duration::from_secs(30);

/// Which of [`SERVERS`] a file names.
pub(super) type Found = [bool; SERVERS.len()];

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Broken;

/// Everything from outside that decides where to look and what to run.
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    pub path: OsString,
    pub claude_dir: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub xdg_config: Option<PathBuf>,
    pub kimi_home: Option<PathBuf>,
    pub limit: Duration,
}

impl Env {
    /// The app's environment, with the PATH of the user's shell.
    pub fn current() -> Env {
        let var = |name: &str| {
            std::env::var_os(name)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        };
        Env {
            home: var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default(),
            path: crate::terminal::sub_agent_path()
                .or_else(|| std::env::var_os("PATH"))
                .unwrap_or_default(),
            claude_dir: var("CLAUDE_CONFIG_DIR"),
            codex_home: var("CODEX_HOME"),
            xdg_config: var("XDG_CONFIG_HOME"),
            kimi_home: var("KIMI_CODE_HOME"),
            limit: LIMIT,
        }
    }

    /// An unset or relative home would turn every place into one below the working directory.
    pub(super) fn has_home(&self) -> bool {
        self.home.is_absolute()
    }

    /// Whether every place the tool's files may be is a full path.
    pub(super) fn can_look(&self, tool: Tool) -> bool {
        self.has_home()
            && self
                .config_files(tool)
                .iter()
                .all(|file| file.is_absolute())
    }

    pub(super) fn find_program(&self, name: &str) -> Option<PathBuf> {
        let suffixes: &[&str] = if cfg!(windows) {
            &[".exe", ".cmd", ".bat"]
        } else {
            &[""]
        };
        std::env::split_paths(&self.path)
            .filter(|dir| dir.is_absolute())
            .flat_map(|dir| {
                suffixes
                    .iter()
                    .map(move |suffix| dir.join(format!("{name}{suffix}")))
            })
            .find(|candidate| is_program(candidate))
    }

    /// Kimi Code (the current CLI) has no `mcp` command; the older kimi-cli has one and its own folder.
    pub(super) fn kimi_is_old(&self) -> bool {
        self.has_home()
            && self.kimi_home.is_none()
            && !self.home.join(".kimi-code").exists()
            && self.home.join(".kimi").is_dir()
    }

    /// The files that hold the tool's user-scope servers. The first that exists is the one its CLI
    /// writes; when none does, the first is the one it creates.
    pub(super) fn config_files(&self, tool: Tool) -> Vec<PathBuf> {
        let home = &self.home;
        match tool {
            Tool::Claude => vec![self
                .claude_dir
                .as_ref()
                .unwrap_or(home)
                .join(".claude.json")],
            Tool::Codex => vec![self
                .codex_home
                .clone()
                .unwrap_or_else(|| home.join(".codex"))
                .join("config.toml")],
            Tool::Antigravity => vec![home.join(".gemini/config/mcp_config.json")],
            Tool::OpenCode => {
                let dir = self
                    .xdg_config
                    .clone()
                    .unwrap_or_else(|| home.join(".config"))
                    .join("opencode");
                vec![dir.join("opencode.json"), dir.join("opencode.jsonc")]
            }
            Tool::Kimi if self.kimi_is_old() => vec![home.join(".kimi/mcp.json")],
            Tool::Kimi => vec![self
                .kimi_home
                .clone()
                .unwrap_or_else(|| home.join(".kimi-code"))
                .join("mcp.json")],
        }
    }

    pub(super) fn write_file(&self, tool: Tool) -> PathBuf {
        let files = self.config_files(tool);
        files
            .iter()
            .find(|file| file.exists())
            .unwrap_or(&files[0])
            .clone()
    }

    /// The path as the page shows it, with the home folder as `~`.
    pub(super) fn shown(&self, path: &Path) -> String {
        match path.strip_prefix(&self.home) {
            Ok(rest) if !self.home.as_os_str().is_empty() => {
                format!("~/{}", rest.to_string_lossy().replace('\\', "/"))
            }
            _ => path.to_string_lossy().into_owned(),
        }
    }
}

fn is_program(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}

/// The file's bytes; `None` when there is none. Anything but a readable file of a sane size is broken.
pub(super) fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, Broken> {
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Broken),
    };
    if !metadata.is_file() || metadata.len() > MAX_BYTES {
        return Err(Broken);
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| Broken)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(Broken);
    }
    Ok(Some(bytes))
}

pub(super) fn read_tool(env: &Env, tool: Tool) -> Result<Found, Broken> {
    if !env.can_look(tool) {
        return Err(Broken);
    }
    let mut found = Found::default();
    for file in env.config_files(tool) {
        if let Some(bytes) = read_bytes(&file)? {
            let here = parse(tool, &bytes)?;
            found
                .iter_mut()
                .zip(here)
                .for_each(|(all, one)| *all |= one);
        }
    }
    Ok(found)
}

pub(super) fn parse(tool: Tool, bytes: &[u8]) -> Result<Found, Broken> {
    let text = std::str::from_utf8(bytes).map_err(|_| Broken)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.trim().is_empty() {
        return Ok(Found::default());
    }
    if tool == Tool::Codex {
        let file: CodexFile = toml::from_str(text).map_err(|_| Broken)?;
        return Ok(file.mcp_servers.unwrap_or_default().0);
    }
    let plain = if tool == Tool::OpenCode {
        jsonc::to_json(text)
    } else {
        text.to_owned()
    };
    if !plain.trim_start().starts_with('{') {
        return Err(Broken);
    }
    if tool == Tool::OpenCode {
        let file: OpenCodeFile = serde_json::from_str(&plain).map_err(|_| Broken)?;
        Ok(file.mcp.unwrap_or_default().0)
    } else {
        let file: JsonFile = serde_json::from_str(&plain).map_err(|_| Broken)?;
        Ok(file.servers.unwrap_or_default().0)
    }
}

#[derive(Deserialize)]
struct JsonFile {
    #[serde(rename = "mcpServers")]
    servers: Option<Names<false>>,
}

#[derive(Deserialize)]
struct CodexFile {
    mcp_servers: Option<Names<false>>,
}

/// OpenCode has used both `mcp.<name>` and `mcp.servers.<name>`.
#[derive(Deserialize)]
struct OpenCodeFile {
    mcp: Option<Names<true>>,
}

/// The keys of an object that are Yerminal's names; every value is skipped unread. With `NESTED`
/// the keys of its `servers` object count too.
#[derive(Default)]
struct Names<const NESTED: bool>(Found);

impl<'de, const NESTED: bool> Deserialize<'de> for Names<NESTED> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Keys<const NESTED: bool>;
        impl<'de, const NESTED: bool> Visitor<'de> for Keys<NESTED> {
            type Value = Names<NESTED>;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut found = Found::default();
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    if NESTED && key == "servers" {
                        let inner: Names<false> = map.next_value()?;
                        found
                            .iter_mut()
                            .zip(inner.0)
                            .for_each(|(all, one)| *all |= one);
                        continue;
                    }
                    if let Some(index) = SERVERS.iter().position(|server| server.name == key) {
                        found[index] = true;
                    }
                    map.next_value::<IgnoredAny>()?;
                }
                Ok(Names(found))
            }
        }
        deserializer.deserialize_map(Keys::<NESTED>)
    }
}
