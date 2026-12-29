//! What a sub-agent's menu is about, to decide whether the agent that started it may answer. A
//! table ([`KINDS`]) names the kind; [`allow`] holds the short list of what may be answered and
//! everything else stays with the user.

use std::hash::{DefaultHasher, Hash, Hasher};

use crate::terminal::{is_key_hint, is_rule};

mod allow;
mod points;
pub use allow::{choice_refusal, refusal};
pub use points::touched;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Permission to run a command.
    Command,
    /// Permission to change a file.
    Edit,
    /// A question of the agent to the user.
    Question,
    Trust,
    SignIn,
    PermissionMode,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub number: u8,
    /// The first line of the choice.
    pub label: String,
    /// The label with the lines it wraps onto (or its description) joined.
    pub full: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Menu {
    pub kind: Kind,
    pub question: String,
    pub choices: Vec<Choice>,
    /// Everything the menu shows apart from the choices.
    pub body: String,
    /// The number of the choice the marker is on.
    pub marked: u8,
    /// The rows of the screen above the first choice, and from it to the end.
    above: Vec<String>,
    rest: Vec<String>,
}

/// Where a row of the table looks.
#[derive(Clone, Copy)]
enum Look {
    /// The body and the choices.
    Anywhere,
    /// The body only: a choice may offer to change the mode, which [`is_lasting`] refuses.
    Body,
    Question,
    Hint,
}

/// In order: the first row whose words are all there (`all`) or one of them (not `all`) names the
/// kind. The kinds that are always left to the user come first.
const KINDS: &[(Kind, Look, bool, &[&str])] = &[
    (Kind::Trust, Look::Anywhere, false, &["trust"]),
    (
        Kind::SignIn,
        Look::Anywhere,
        false,
        &[
            "sign in",
            "sign-in",
            "log in",
            "login",
            "logged in",
            "authenticat",
            "api key",
            "oauth",
            "account",
            "subscription",
        ],
    ),
    (
        Kind::PermissionMode,
        Look::Body,
        false,
        &[
            "permission mode",
            "permissions",
            "bypass",
            "auto mode",
            "accept edits",
            "sandbox",
            "approval mode",
            "approval policy",
            "full access",
            "dangerously",
        ],
    ),
    (
        Kind::Command,
        Look::Question,
        false,
        &[
            "do you want to proceed?",
            "would you like to run the following command?",
        ],
    ),
    (
        Kind::Edit,
        Look::Question,
        false,
        &[
            "do you want to make this edit",
            "do you want to create ",
            "do you want to overwrite ",
            "would you like to make the following edits?",
        ],
    ),
    (
        Kind::Question,
        Look::Hint,
        true,
        &["enter to select", "to navigate"],
    ),
];

/// A header the command follows, so it also starts the menu where no rule does.
const HEADERS: [&str; 2] = [
    "would you like to run the following command?",
    "would you like to make the following edits?",
];
/// The menu shows only a part of what it asks about.
const CUT: [&str; 3] = ["to expand", "… +", "more lines"];

fn indent(row: &str) -> usize {
    row.len() - row.trim_start_matches(' ').len()
}

fn unframe(row: &str) -> &str {
    let row = row.trim();
    let row = row.strip_prefix('│').unwrap_or(row);
    row.strip_suffix('│').unwrap_or(row).trim()
}

/// `(marked, number, label)` of a numbered choice line.
fn option(row: &str) -> Option<(bool, u8, &str)> {
    let row = unframe(row);
    let rest = row.strip_prefix(['❯', '›', '>']);
    let text = rest.unwrap_or(row).trim_start();
    let mut chars = text.chars();
    let number = chars.next()?.to_digit(10).filter(|n| *n > 0)?;
    let label = chars
        .as_str()
        .strip_prefix(['.', ')'])?
        .strip_prefix(' ')?
        .trim();
    (!label.is_empty()).then_some((rest.is_some(), number as u8, label))
}

/// A line that starts a part of the screen. The tools draw it from the left edge; an indented one
/// belongs to what a command or file holds.
fn border(row: &str) -> bool {
    !row.starts_with("  ") && (is_rule(row) || row.trim_start().starts_with(['╭', '┌']))
}

/// The choices `1..n` that end last above the hint, with exactly one marked, and their rows.
fn choices(rows: &[String]) -> Option<(Vec<Choice>, Vec<usize>, u8)> {
    let first = rows
        .iter()
        .rposition(|row| option(row).is_some_and(|(_, n, _)| n == 1))?;
    let (mut found, mut at, mut marked, mut on) = (Vec::new(), Vec::new(), 0, 0);
    for (index, row) in rows.iter().enumerate().skip(first) {
        let Some((mark, number, label)) = option(row) else {
            continue;
        };
        if usize::from(number) != found.len() + 1 {
            return None;
        }
        if mark {
            (marked, on) = (marked + 1, number);
        }
        let mut full = label.to_owned();
        for row in &rows[index + 1..] {
            if unframe(row).is_empty() || option(row).is_some() || is_rule(row) {
                break;
            }
            full.push(' ');
            full.push_str(unframe(row));
        }
        found.push(Choice {
            number,
            label: label.to_owned(),
            full,
        });
        at.push(index);
    }
    (found.len() > 1 && marked == 1).then_some((found, at, on))
}

/// The menu at the end of the screen `rows`; `None` when no key hint ends it.
pub fn read_menu(rows: &[String]) -> Option<Menu> {
    let mut filled = (0..rows.len())
        .rev()
        .filter(|&row| !rows[row].trim().is_empty());
    let hint = filled
        .by_ref()
        .take(3)
        .find(|&row| is_key_hint(&rows[row]))?;
    let above = &rows[..hint];
    let (choices, chosen, marked) = choices(above).unwrap_or_default();
    let first = chosen.first().copied().unwrap_or(hint);
    let header = above[..first].iter().rposition(|row| {
        let row = unframe(row).to_lowercase();
        HEADERS.iter().any(|header| row.contains(header))
    });
    let rule = above[..first].iter().rposition(|row| border(row));
    // The higher of the two, so neither one inside what is shown hides the text above it.
    let start = header.into_iter().chain(rule.map(|at| at + 1)).min();
    let body: Vec<&str> = (start.unwrap_or(0)..hint)
        .filter(|row| !chosen.contains(row))
        .map(|row| unframe(&rows[row]))
        .filter(|row| !row.is_empty())
        .collect();
    let before: Vec<&str> = (start.unwrap_or(0)..first)
        .map(|row| unframe(&rows[row]))
        .collect();
    let question = header
        .map(|at| unframe(&rows[at]))
        .or_else(|| before.iter().rev().find(|row| row.ends_with('?')).copied())
        .or_else(|| before.iter().rev().find(|row| !row.is_empty()).copied())
        .unwrap_or_default()
        .to_owned();
    let mut menu = Menu {
        kind: Kind::Unknown,
        question,
        choices,
        body: body.join("\n"),
        marked,
        above: above[..first].to_vec(),
        rest: rows[first..].to_vec(),
    };
    // A permission prompt shows what it asks about besides its question.
    let subject = header.is_some()
        || before
            .iter()
            .any(|row| !row.is_empty() && *row != menu.question);
    menu.kind = kind_of(&menu, &rows[hint], start.is_some());
    if !subject && matches!(menu.kind, Kind::Command | Kind::Edit) {
        menu.kind = Kind::Unknown;
    }
    Some(menu)
}

fn kind_of(menu: &Menu, hint: &str, bounded: bool) -> Kind {
    let body = menu.body.to_lowercase();
    let anywhere = format!(
        "{body}\n{}",
        menu.choices
            .iter()
            .map(|c| c.label.to_lowercase())
            .collect::<Vec<_>>()
            .join("\n")
    );
    let (question, hint) = (menu.question.to_lowercase(), hint.to_lowercase());
    let complete = bounded && !menu.choices.is_empty() && !CUT.iter().any(|cut| body.contains(cut));
    for (kind, look, all, words) in KINDS {
        let text = match look {
            Look::Anywhere => &anywhere,
            Look::Body => &body,
            Look::Question => &question,
            Look::Hint => &hint,
        };
        let has = |word: &&str| text.contains(word);
        let left = matches!(kind, Kind::Trust | Kind::SignIn | Kind::PermissionMode);
        if (left || complete)
            && if *all {
                words.iter().all(has)
            } else {
                words.iter().any(has)
            }
        {
            return *kind;
        }
    }
    Kind::Unknown
}

impl Menu {
    /// Changes when the text of the menu does, not when its marker moves.
    pub fn fingerprint(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        self.body_fingerprint().hash(&mut hasher);
        for choice in &self.choices {
            choice.label.hash(&mut hasher);
        }
        hasher.finish()
    }

    /// [`Self::fingerprint`] without the choices: typing into a text choice changes its label.
    pub fn body_fingerprint(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        // The marker of a choice is not part of the body; a description line is.
        self.body.hash(&mut hasher);
        hasher.finish()
    }
}

#[cfg(test)]
mod tests;
