//! `agent_answer`: when the user set "Main agent", the terminal that started a sub-agent may answer
//! its menu, after it has read the menu now shown (a token from `agent_read` or the notice).
//! [`menus`] says which menus stay with the user.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use serde_json::{json, Value};

use super::defaults::Answers;
use super::host::{AgentHost, AnswerStep};
use super::menus::{self, Menu};
use super::permission::Level;
use super::registry::AgentRecord;
use super::screen::visible_rows;
use super::AgentError;
use crate::terminal::{one_line, shows_menu, LineError, ScreenSource};

/// Most characters of a text answer.
const MAX_TEXT_CHARS: usize = 500;
/// The choice that takes text.
const TEXT_CHOICES: [&str; 2] = ["type something", "type your answer"];

/// The menu `source` shows.
pub fn menu_of(source: &ScreenSource) -> Option<Menu> {
    if !shows_menu(source.data.as_bytes(), source.cols, source.rows) {
        return None;
    }
    menus::read_menu(&visible_rows(
        source.data.as_bytes(),
        source.cols,
        source.rows,
    ))
}

fn shown<H: AgentHost>(host: &H, id: &str) -> Option<Menu> {
    menu_of(&host.screen(id)?)
}

/// Why the menu of `record` stays with the user; `None` when its parent may answer it. A parent
/// that is itself a sub-agent below `edits` may answer questions only.
pub(super) fn kept<H: AgentHost>(
    host: &H,
    record: &AgentRecord,
    menu: &Menu,
) -> Option<&'static str> {
    let asks = host.defaults().asks;
    if let Some(reason) = menus::refusal(menu, &record.tool, &asks, &record.cwd) {
        return Some(reason);
    }
    let parent = host.registry().find(&record.parent);
    let below = parent.is_some_and(|parent| parent.permission < Level::Edits);
    (below && menu.kind == menus::Kind::Edit)
        .then_some("the agent that started it may not change files without asking itself")
}

/// What `caller` learns of the menu `record` shows: a token and the choices, or why it is left to
/// the user. `None` when `caller` does not answer for it or no menu is there. Counts as read.
pub fn offer<H: AgentHost>(host: &H, caller: &str, record: &AgentRecord) -> Option<Value> {
    let defaults = host.defaults();
    if defaults.answers != Answers::Main || record.parent != caller {
        return None;
    }
    let menu = shown(host, &record.id)?;
    if let Some(reason) = kept(host, record, &menu) {
        return Some(json!({ "left_to_user": reason }));
    }
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let fingerprint = menu.fingerprint();
    let token = format!("{fingerprint:x}-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    host.registry().notices.read().insert(
        record.id.clone(),
        (token.clone(), fingerprint, typed_at(host, &record.id)),
    );
    let edit = menu.kind == menus::Kind::Edit;
    let choices: Vec<&str> = menu
        .choices
        .iter()
        .map(|c| {
            if edit {
                c.full.as_str()
            } else {
                c.label.as_str()
            }
        })
        .collect();
    Some(json!({ "token": token, "question": menu.question, "choices": choices }))
}

#[derive(Debug, Clone)]
pub enum Reply {
    /// A choice as shown, or its number.
    Choice(String),
    Text(String),
}

/// When the user last typed into `id`: a token read before that is for an earlier menu, even when
/// the one shown now looks the same.
fn typed_at<H: AgentHost>(host: &H, id: &str) -> Option<Instant> {
    host.activity(id).last_input
}

fn left(reason: &str) -> AgentError {
    AgentError::LeftToUser(format!("Only the user can answer this: {reason}"))
}

fn changed() -> AgentError {
    AgentError::MenuChanged(
        "The sub-agent no longer shows the menu you read; read it again with agent_read".to_owned(),
    )
}

/// Answers the menu of the sub-agent `id` that `caller` read under `token`.
pub fn answer<H: AgentHost>(
    host: &H,
    caller: &str,
    id: &str,
    token: &str,
    reply: Reply,
) -> Result<Value, AgentError> {
    let registry = host.registry();
    let record = registry.owned(caller, id)?;
    if record.parent != caller {
        return Err(left("only the agent that started this one may answer it"));
    }
    let defaults = host.defaults();
    if defaults.answers != Answers::Main {
        return Err(left(
            "the user set who answers in Settings, and only the user can change it",
        ));
    }
    let menu = shown(host, id).ok_or_else(changed)?;
    if let Some(reason) = kept(host, &record, &menu) {
        return Err(left(reason));
    }
    let read = registry.notices.read().get(id).cloned();
    let fingerprint = menu.fingerprint();
    if read != Some((token.to_owned(), fingerprint, typed_at(host, id))) {
        return Err(changed());
    }
    let (choice, text) = match reply {
        Reply::Choice(wanted) => {
            let wanted = wanted.trim();
            let found = menu
                .choices
                .iter()
                .find(|c| c.label == wanted || c.full == wanted || c.number.to_string() == wanted);
            let choice = found
                .ok_or_else(|| AgentError::BadRequest("The menu has no such choice".to_owned()))?;
            if let Some(reason) = menus::choice_refusal(&menu, choice) {
                return Err(left(reason));
            }
            (choice, None)
        }
        Reply::Text(text) => {
            let text = one_line(&text);
            if text.is_empty() || text.chars().count() > MAX_TEXT_CHARS {
                return Err(AgentError::BadRequest(format!(
                    "`text` must hold 1 to {MAX_TEXT_CHARS} characters"
                )));
            }
            if menus::touched(&text, &defaults.asks, &record.cwd).is_some() {
                return Err(left(
                    "the text touches something the user always wants to be asked about",
                ));
            }
            let takes_text = |label: &str| {
                TEXT_CHOICES
                    .iter()
                    .any(|t| label.to_lowercase().starts_with(t))
            };
            let choice = menu
                .choices
                .iter()
                .find(|c| takes_text(&c.label))
                .ok_or_else(|| {
                    AgentError::BadRequest("This menu takes only one of its choices".to_owned())
                })?;
            (choice, Some(text))
        }
    };
    let label = choice.label.clone();
    let body = menu.body_fingerprint();
    let number = choice.number;
    let same = move |source: &ScreenSource, step: AnswerStep| {
        menu_of(source).is_some_and(|now| match step {
            AnswerStep::Key => now.fingerprint() == fingerprint,
            // Enter only while the marker is on the choice that takes the text.
            AnswerStep::Text => now.body_fingerprint() == body && now.marked == number,
        })
    };
    registry.notices.read().remove(id);
    host.answer_menu(id, &choice.number.to_string(), text.as_deref(), same)
        .map_err(|error| match error {
            LineError::NotRunning => AgentError::AgentEnded,
            LineError::Confirming | LineError::MenuChanged => changed(),
            LineError::Failed(message) => AgentError::Internal(message),
        })?;
    registry.notices.answered(id);
    Ok(json!({ "answered": label }))
}
