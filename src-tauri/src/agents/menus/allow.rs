//! The one thing the agent that started a sub-agent may answer: the question menu of Claude Code's
//! own question to the user. Everything else (commands and file edits above all) stays with the
//! user.

use super::{indent, points::touched, Choice, Kind, Menu, HEADERS};
use crate::agents::defaults::Point;
use crate::terminal::is_rule;

/// The one tool whose question menu is known.
const TOOL: &str = "claude";
/// Its key hint, as a whole line (compared in lower case).
const HINTS: [&str; 3] = [
    "enter to select · ↑/↓ to navigate · esc to cancel",
    "enter to select · tab/arrow keys to navigate · esc to cancel",
    "↑/↓ to navigate · enter to select · esc to cancel",
];
/// The choice that takes text: the last one, but for [`CHAT_CHOICE`].
const TEXT_CHOICES: [&str; 2] = ["Type something.", "Type something"];
const CHAT_CHOICE: &str = "Chat about this";
/// Starts the line under the top one: the title of the question, or the tabs of several.
const TITLES: [&str; 3] = ["☐ ", "☒ ", "← "];
/// Words of a choice that grants more than this one time, besides the word `all`.
const LASTING: [&str; 10] = [
    "don't ask",
    "don’t ask",
    "always",
    "this session",
    "this project",
    "bypass",
    "shift+tab",
    "auto-approve",
    "auto-accept",
    "remember",
];
/// A choice like these makes the whole menu one about permissions.
const PERMISSION: [&str; 7] = [
    "don't ask",
    "don’t ask",
    "bypass",
    "shift+tab",
    "auto-approve",
    "auto-accept",
    "permission",
];
/// Text of a permission prompt; no question of the tool holds it.
const PROMPTS: [&str; 4] = [
    "do you want to proceed?",
    "do you want to make this edit",
    "do you want to create ",
    "do you want to overwrite ",
];
const NOT_KNOWN: &str = "this is not the question menu of Claude Code as it is known";

fn is_lasting(label: &str) -> bool {
    let label = label.to_lowercase();
    LASTING.iter().any(|words| label.contains(words))
        || label
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| word == "all")
}

/// Whether the choices are those of the menu: the text choice stands at its end.
fn has_its_choices(choices: &[Choice]) -> bool {
    let chat = choices.last().is_some_and(|c| c.label == CHAT_CHOICE);
    let text = choices.len().checked_sub(1 + usize::from(chat));
    text.and_then(|at| choices.get(at))
        .is_some_and(|c| TEXT_CHOICES.contains(&c.label.as_str()))
}

/// The rows of the menu below its top line, when each of them has its place in it: the title, the
/// question, the choices with their indented descriptions, and the key hint as the last line of
/// the screen.
fn parts(menu: &Menu) -> Option<Vec<&str>> {
    // One line across the screen starts the menu; with a second one, what is above the lower one
    // could be hidden from the check. The bottom of a box, as around the welcome text, is not one.
    let across = |row: &str| is_rule(row) && row.trim_start().starts_with('─');
    let mut lines = menu.above.iter().enumerate().filter(|(_, row)| across(row));
    let (Some((top, line)), None) = (lines.next(), lines.next()) else {
        return None;
    };
    let filled = |rows: &'_ [String]| -> Vec<String> {
        rows.iter()
            .filter(|r| !r.trim().is_empty())
            .cloned()
            .collect()
    };
    let head = filled(&menu.above[top + 1..]);
    let title = head.first()?;
    let titled = indent(title) <= 1 && TITLES.iter().any(|t| title.trim_start().starts_with(t));
    // The title and at least one line of the question.
    if indent(line) > 0 || !titled || head.len() < 2 {
        return None;
    }
    let (hint, choices) = menu
        .rest
        .iter()
        .map(String::as_str)
        .filter(|row| !row.trim().is_empty())
        .collect::<Vec<_>>()
        .split_last()
        .map(|(hint, rows)| (*hint, rows.to_vec()))?;
    if !HINTS.contains(&hint.trim().to_lowercase().as_str()) {
        return None;
    }
    let mut number = 0;
    for row in &choices {
        match super::option(row) {
            Some((marked, n, _))
                if n == number + 1 && indent(row) <= if marked { 2 } else { 4 } =>
            {
                number = n;
            }
            // A description of the choice above.
            _ if number > 0 && indent(row) >= 4 => {}
            _ => return None,
        }
    }
    let rows = menu.above[top + 1..].iter().chain(&menu.rest);
    Some(
        rows.map(String::as_str)
            .filter(|row| *row != hint)
            .collect(),
    )
}

/// The tool's own question to the user, whole on the screen, about nothing that is checked.
fn question(menu: &Menu, tool: &str, asks: &[Point], folder: &str) -> Result<(), &'static str> {
    if tool != TOOL || !has_its_choices(&menu.choices) {
        return Err(NOT_KNOWN);
    }
    let text = parts(menu).ok_or(NOT_KNOWN)?.join("\n");
    let lower = text.to_lowercase();
    if HEADERS
        .iter()
        .chain(PROMPTS.iter())
        .any(|prompt| lower.contains(prompt))
    {
        return Err("it looks like a permission prompt");
    }
    // Also with the wrapped lines of a choice joined.
    let mut joined = String::new();
    for choice in &menu.choices {
        let label = choice.full.to_lowercase();
        if PERMISSION.iter().any(|words| label.contains(words)) {
            return Err("it is about permissions");
        }
        if choice.label.starts_with('[') {
            return Err("it takes several choices");
        }
        joined.push('\n');
        joined.push_str(&choice.full);
    }
    match touched(&(text + &joined), asks, folder) {
        Some(_) => Err("it touches something the user always wants to be asked about"),
        None => Ok(()),
    }
}

/// Why `menu` of a sub-agent running `tool` in `folder` is left to the user; `None` when the agent
/// that started it may answer.
pub fn refusal(menu: &Menu, tool: &str, asks: &[Point], folder: &str) -> Option<&'static str> {
    match menu.kind {
        Kind::Trust => Some("it asks to trust a folder or repository"),
        Kind::SignIn => Some("it is about signing in"),
        Kind::PermissionMode => Some("it is about permissions"),
        Kind::Unknown => Some("this kind of menu is not recognised"),
        Kind::Command => Some("commands are answered by the user only"),
        Kind::Edit => Some("file edits are answered by the user only"),
        Kind::Question => question(menu, tool, asks, folder).err(),
    }
}

/// Why `choice` of an answerable menu is left to the user all the same.
pub fn choice_refusal(choice: &Choice) -> Option<&'static str> {
    is_lasting(&choice.full).then_some("that choice grants more than this one time")
}
