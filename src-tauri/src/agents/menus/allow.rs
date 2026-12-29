//! The short list of what the agent that started a sub-agent may answer: a one-time yes or no to a
//! file edit that can be read completely, and the tool's own question to the user. Everything else
//! (commands above all) stays with the user.

use super::{edit, points::touched, Choice, Kind, Menu, HEADERS};
use crate::agents::defaults::Point;
use crate::terminal::is_rule;

/// The one-time choices of a file edit, per tool, exactly as it labels them.
const ONE_TIME: [(&str, &[&str]); 2] = [
    ("claude", &["Yes", "No"]),
    (
        "codex",
        &[
            "Yes, proceed (y)",
            "No, and tell Codex what to do differently (esc)",
        ],
    ),
];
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
/// The tools whose own question menu is known, by the choice that takes text.
const ASKING: [(&str, &str); 1] = [("claude", "type something")];

fn is_lasting(label: &str) -> bool {
    let label = label.to_lowercase();
    LASTING.iter().any(|words| label.contains(words))
        || label
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| word == "all")
}

/// The tool's own question to the user, whole on the screen.
fn question(menu: &Menu, tool: &str, asks: &[Point], folder: &str) -> Result<(), &'static str> {
    const NOT_KNOWN: &str = "this is not a question menu known for this tool";
    let text_choice = ASKING
        .iter()
        .find(|(name, _)| *name == tool)
        .ok_or(NOT_KNOWN)?
        .1;
    let starts = |c: &Choice| c.label.to_lowercase().starts_with(text_choice);
    if !menu.hint.to_lowercase().contains("enter to select") || !menu.choices.iter().any(starts) {
        return Err(NOT_KNOWN);
    }
    // One line across the screen starts the menu. With a second one, the text above the lower one
    // could be hidden from the check.
    // The bottom of a box, as around the welcome text, is not such a line.
    let across = |row: &str| is_rule(row) && row.trim_start().starts_with('─');
    let mut rules = menu.above.iter().enumerate().filter(|(_, row)| across(row));
    let (Some((top, _)), None) = (rules.next(), rules.next()) else {
        return Err("its start cannot be told");
    };
    let mut text = menu.above[top + 1..].join("\n");
    let lower = text.to_lowercase();
    if HEADERS
        .iter()
        .chain(PROMPTS.iter())
        .any(|prompt| lower.contains(prompt))
    {
        return Err("it looks like a permission prompt");
    }
    for choice in &menu.choices {
        let label = choice.full.to_lowercase();
        if PERMISSION.iter().any(|words| label.contains(words)) {
            return Err("it is about permissions");
        }
        if choice.label.starts_with('[') {
            return Err("it takes several choices");
        }
        text.push('\n');
        text.push_str(&choice.full);
    }
    match touched(&text, asks, folder) {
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
        Kind::Edit => edit::check(menu, tool, asks, folder).err(),
        Kind::Question => question(menu, tool, asks, folder).err(),
    }
}

/// Why `choice` of an answerable `menu` is left to the user all the same.
pub fn choice_refusal(menu: &Menu, choice: &Choice) -> Option<&'static str> {
    let one_time = match menu.kind {
        Kind::Edit => ONE_TIME
            .iter()
            .any(|(_, labels)| labels.contains(&choice.full.as_str())),
        _ => !is_lasting(&choice.full),
    };
    (!one_time).then_some("that choice grants more than this one time, or is not known")
}
