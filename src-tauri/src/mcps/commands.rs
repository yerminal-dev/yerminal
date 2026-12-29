//! The page's commands, and the one switch that allows reading at all. The page keeps the permission
//! with the app settings and repeats it here; this process starts with it off.

use super::actions::{self, Action, Plan};
use super::{listing, Env, Listing, Tool};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static CHECKING: AtomicBool = AtomicBool::new(false);
/// One change at a time.
static CHANGING: Mutex<()> = Mutex::new(());

pub fn checking() -> bool {
    CHECKING.load(Ordering::SeqCst)
}

#[derive(Debug, Serialize)]
pub struct ToolInfo {
    pub id: &'static str,
    /// Whether Yerminal can connect a server to this tool.
    pub connect: bool,
}

#[derive(Debug, Serialize)]
pub struct Status {
    #[serde(flatten)]
    pub list: Listing,
    pub tools: Vec<ToolInfo>,
}

fn status_of(checking: bool, env: impl FnOnce() -> Env) -> Status {
    let env = checking.then(env);
    let tools = Tool::ALL
        .into_iter()
        .map(|tool| ToolInfo {
            id: tool.id(),
            connect: env
                .as_ref()
                .is_some_and(|env| actions::supported(env, tool, Action::Connect)),
        })
        .collect();
    Status {
        list: listing(checking, || env.unwrap_or_else(Env::current)),
        tools,
    }
}

fn allowed() -> Result<(), String> {
    if checking() {
        Ok(())
    } else {
        Err("Checking is off".into())
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "Checking MCPs failed".to_owned())
}

#[tauri::command]
pub fn mcps_set_checking(enabled: bool) {
    CHECKING.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
pub async fn mcps_status() -> Result<Status, String> {
    blocking(|| status_of(checking(), Env::current)).await
}

#[tauri::command]
pub async fn mcps_plan(server: String, tool: String, action: Action) -> Result<Plan, String> {
    allowed()?;
    blocking(move || actions::plan(&Env::current(), &server, &tool, action)).await?
}

#[tauri::command]
pub async fn mcps_apply(
    server: String,
    tool: String,
    action: Action,
    fingerprint: Option<String>,
) -> Result<Option<String>, String> {
    allowed()?;
    blocking(move || {
        let _one = CHANGING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        actions::apply(
            &Env::current(),
            &server,
            &tool,
            action,
            fingerprint.as_deref(),
        )
    })
    .await?
}
