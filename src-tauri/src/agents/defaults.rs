//! The user's defaults for agents started by another agent (Settings > Terminal > Sub-agents).
//! The page stores them with the app settings and hands them over; no bridge method reads or
//! changes them. A value that is missing or not understood is the shipped one, never a higher
//! permission.

use std::sync::{Mutex, PoisonError};

use serde_json::{json, Value};

use super::permission::Level;

/// Tool used when neither the agent nor the user names a usable one.
pub const SHIPPED_TOOL: &str = "claude";

/// Who answers a sub-agent's menus.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Answers {
    #[default]
    You,
    Main,
    Nobody,
}

/// Something a sub-agent always asks the user about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Point {
    Delete,
    Push,
    Outside,
    Secrets,
    Paid,
}

impl Point {
    pub const ALL: [Point; 5] = [
        Point::Delete,
        Point::Push,
        Point::Outside,
        Point::Secrets,
        Point::Paid,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Point::Delete => "delete",
            Point::Push => "push",
            Point::Outside => "outside",
            Point::Secrets => "secrets",
            Point::Paid => "paid",
        }
    }

    /// As said in the task note, after "before you".
    fn act(self) -> &'static str {
        match self {
            Point::Delete => "delete anything",
            Point::Push => "push",
            Point::Outside => "work outside the project folder",
            Point::Secrets => "touch secrets",
            Point::Paid => "use anything paid",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubAgentDefaults {
    pub permission: Level,
    pub answers: Answers,
    pub asks: Vec<Point>,
    /// Agent profile id.
    pub tool: String,
    /// A model of `tool`; `None` is the tool's own default.
    pub model: Option<String>,
}

impl Default for SubAgentDefaults {
    fn default() -> Self {
        Self {
            permission: Level::Ask,
            answers: Answers::You,
            asks: Point::ALL.to_vec(),
            tool: SHIPPED_TOOL.to_owned(),
            model: None,
        }
    }
}

fn name(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let well_formed = (1..=64).contains(&text.len())
        && !text.starts_with('-')
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._:/@-".contains(c));
    well_formed.then(|| text.to_owned())
}

/// The checked points; a list that holds anything unknown counts as all checked.
fn points(value: &Value) -> Option<Vec<Point>> {
    let listed = value.as_array()?;
    let known = |item: &Value| {
        Point::ALL
            .into_iter()
            .find(|p| item.as_str() == Some(p.id()))
    };
    let found: Vec<Point> = listed.iter().map(known).collect::<Option<_>>()?;
    Some(
        Point::ALL
            .into_iter()
            .filter(|p| found.contains(p))
            .collect(),
    )
}

impl SubAgentDefaults {
    /// Reads the stored settings field by field.
    pub fn from_value(value: &Value) -> Self {
        let shipped = Self::default();
        Self {
            permission: serde_json::from_value(value["permission"].clone())
                .unwrap_or(shipped.permission),
            answers: match value["answers"].as_str() {
                Some("main") => Answers::Main,
                Some("nobody") => Answers::Nobody,
                _ => shipped.answers,
            },
            asks: points(&value["asks"]).unwrap_or(shipped.asks),
            tool: name(&value["tool"]).unwrap_or(shipped.tool),
            model: name(&value["model"]),
        }
    }

    /// The defaults as `agent_list` shows them. `tool` and `model` are the ones `agent_spawn` uses
    /// when it is given none (see `service::defaults_view`); the rest is as stored. `answers` is
    /// `user`, `main` or `nobody`; `model` is `null` for the tool's own model.
    pub fn view(&self, tool: &str, model: Option<&str>) -> Value {
        let answers = match self.answers {
            Answers::You => "user",
            Answers::Main => "main",
            Answers::Nobody => "nobody",
        };
        json!({
            "permission": self.permission.as_str(),
            "answers": answers,
            "always_ask": self.asks.iter().map(|p| p.id()).collect::<Vec<_>>(),
            "tool": tool,
            "model": model,
        })
    }

    /// [`Self::note`] in as few words as say it, for a task near the command-line limit.
    pub fn short_note(&self) -> String {
        let points: Vec<&str> = self.asks.iter().map(|p| p.id()).collect();
        match self.answers {
            Answers::Nobody => "(No questions; report blocked.)".to_owned(),
            _ if points.is_empty() => String::new(),
            _ => format!("(Ask first: {}.)", points.join(", ")),
        }
    }

    /// The sentence every sub-agent task carries: the checked points and the question rule.
    pub fn note(&self) -> String {
        let acts: Vec<&str> = self.asks.iter().map(|p| p.act()).collect();
        let list = match acts.split_last() {
            None => String::new(),
            Some((only, [])) => (*only).to_owned(),
            Some((last, rest)) => format!("{} or {last}", rest.join(", ")),
        };
        let none = list.is_empty();
        match (self.answers, none) {
            (Answers::You, true) => "(The user answers your questions.)".to_owned(),
            (Answers::You, false) => {
                format!("(Before you {list}, stop and ask; the user answers your questions.)")
            }
            (Answers::Main, true) => "(The agent that started you answers your questions.)".to_owned(),
            (Answers::Main, false) => format!(
                "(Before you {list}, stop and ask the user; the agent that started you answers your other questions.)"
            ),
            (Answers::Nobody, true) => "(Do not ask questions: decide within the task or report blocked.)".to_owned(),
            (Answers::Nobody, false) => format!(
                "(Do not ask questions: decide within the task or report blocked, and report blocked instead of going on to {list}.)"
            ),
        }
    }
}

/// The defaults the page last handed over; the shipped ones until then.
#[derive(Default)]
pub struct DefaultsState(Mutex<SubAgentDefaults>);

impl DefaultsState {
    pub fn get(&self) -> SubAgentDefaults {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, value: &Value) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) =
            SubAgentDefaults::from_value(value);
    }
}
