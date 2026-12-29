//! Which of Yerminal's MCP servers each agent tool has, and connecting or removing one. Checking is
//! off until the page says the user allowed it; while off no file is opened or even looked for.
//! Only the matches against [`SERVERS`] ever leave the config parsers.

pub mod actions;
pub mod commands;
mod jsonc;
mod read;
mod run;

#[cfg(test)]
mod tests;

pub use read::Env;
use serde::Serialize;
use std::collections::BTreeMap;

/// Packages that are not on npm yet; they cannot be connected.
pub const UNPUBLISHED: [&str; 2] = ["@yerminal/mcps-mcp", "@yerminal/usage-mcp"];

#[derive(Debug)]
pub struct Server {
    pub name: &'static str,
    pub package: &'static str,
    pub summary: &'static str,
    pub example: &'static str,
}

pub const SERVERS: [Server; 5] = [
    Server {
        name: "yerminal-mcps",
        package: "@yerminal/mcps-mcp",
        summary: "Shows an agent which Yerminal MCPs exist and which tools have them.",
        example: "Which Yerminal MCPs am I missing?",
    },
    Server {
        name: "yerminal-agents",
        package: "@yerminal/agents-mcp",
        summary: "Lets an agent start sub-agents in linked terminals and wait for their reports.",
        example: "Start two sub-agents: one writes the tests, one reviews the change.",
    },
    Server {
        name: "yerminal-design",
        package: "@yerminal/design-mcp",
        summary:
            "Lets an agent read the marks you draw on your running app and apply them in code.",
        example: "Open this app in Yerminal design mode and wait for my design rounds.",
    },
    Server {
        name: "yerminal-apps",
        package: "@yerminal/apps-mcp",
        summary: "Lets an agent list your apps and ask to add one to the Apps panel.",
        example: "Add the tools this project needs to my Yerminal apps.",
    },
    Server {
        name: "yerminal-usage",
        package: "@yerminal/usage-mcp",
        summary: "Lets an agent read how much rate limit each AI tool has left.",
        example: "Check the limits and give this task to the tool with the most left.",
    },
];

impl Server {
    pub fn published(&self) -> bool {
        !UNPUBLISHED.contains(&self.package)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    Claude,
    Codex,
    Antigravity,
    OpenCode,
    Kimi,
}

impl Tool {
    pub const ALL: [Tool; 5] = [
        Tool::Claude,
        Tool::Codex,
        Tool::Antigravity,
        Tool::OpenCode,
        Tool::Kimi,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Tool::Claude => "claude",
            Tool::Codex => "codex",
            Tool::Antigravity => "antigravity",
            Tool::OpenCode => "opencode",
            Tool::Kimi => "kimi",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Tool::Claude => "Claude Code",
            Tool::Codex => "Codex",
            Tool::Antigravity => "Antigravity",
            Tool::OpenCode => "OpenCode",
            Tool::Kimi => "Kimi",
        }
    }

    /// The program that is looked for on PATH.
    pub fn program(self) -> &'static str {
        match self {
            Tool::Antigravity => "agy",
            _ => self.id(),
        }
    }

    pub fn from_id(id: &str) -> Option<Tool> {
        Tool::ALL.into_iter().find(|tool| tool.id() == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Connected,
    NotConnected,
    NotInstalled,
    Unknown,
}

#[derive(Debug, Serialize)]
pub struct ServerStatus {
    pub name: &'static str,
    pub package: &'static str,
    pub summary: &'static str,
    pub example: &'static str,
    pub published: bool,
    pub connected: BTreeMap<&'static str, State>,
}

/// What the bridge answers: `mcps_list`.
#[derive(Debug, Serialize)]
pub struct Listing {
    pub checking: bool,
    pub servers: Vec<ServerStatus>,
}

/// The list of servers. `env` is asked for only when `checking`, so nothing is read otherwise.
pub fn listing(checking: bool, env: impl FnOnce() -> Env) -> Listing {
    let env = checking.then(env).filter(Env::has_home);
    let tools: Vec<(Tool, Option<Result<read::Found, read::Broken>>)> = if let Some(env) = env {
        Tool::ALL
            .into_iter()
            .map(|tool| {
                (
                    tool,
                    env.find_program(tool.program())
                        .map(|_| read::read_tool(&env, tool)),
                )
            })
            .collect()
    } else {
        Vec::new()
    };
    let servers = SERVERS
        .iter()
        .enumerate()
        .map(|(index, server)| {
            let mut connected: BTreeMap<&'static str, State> = Tool::ALL
                .into_iter()
                .map(|tool| (tool.id(), State::Unknown))
                .collect();
            for (tool, found) in &tools {
                let state = match found {
                    None => State::NotInstalled,
                    Some(Err(read::Broken)) => State::Unknown,
                    Some(Ok(found)) if found[index] => State::Connected,
                    Some(Ok(_)) => State::NotConnected,
                };
                connected.insert(tool.id(), state);
            }
            ServerStatus {
                name: server.name,
                package: server.package,
                summary: server.summary,
                example: server.example,
                published: server.published(),
                connected,
            }
        })
        .collect();
    Listing { checking, servers }
}
