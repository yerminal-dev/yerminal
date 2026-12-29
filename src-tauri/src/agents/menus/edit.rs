//! Reads the change a file edit prompt shows, line by line. Each row above the choices must belong
//! to a known part of the prompt of that tool; anything else means it cannot be read completely.

use std::path::Path;

use super::{points::touched, Menu, CUT, HEADERS};
use crate::agents::defaults::Point;
use crate::terminal::is_rule;

const UNREADABLE: &str = "the change cannot be read completely";
/// Folders and files that hold the settings of agents, tools they start, or git.
const SETTINGS: [&str; 7] = [
    ".git",
    ".claude",
    ".codex",
    ".gemini",
    ".agents",
    ".mcp.json",
    "agents.toml",
];

/// One changed file: its path as shown, and whether it may end up removed or empty.
struct Change {
    path: String,
    may_empty: bool,
}

fn indent(row: &str) -> usize {
    row.len() - row.trim_start_matches(' ').len()
}

/// A line drawn across the screen from its left edge; `mark` is the character it is made of.
fn across(row: &str, mark: char) -> bool {
    indent(row) <= 1 && row.trim().chars().take_while(|&c| c == mark).count() >= 10
}

/// `(column the number ends in, text after it)` of a numbered diff line.
fn numbered(row: &str) -> Option<(usize, &str)> {
    let spaces = indent(row);
    let rest = &row[spaces..];
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let after = &rest[digits..];
    (spaces > 0 && digits > 0 && (after.is_empty() || after.starts_with(' ')))
        .then_some((spaces + digits, after))
}

/// Whether a diff line leaves text in the file. `diff`: lines carry `+`, `-` or a space.
fn survives(after: &str, diff: bool) -> bool {
    let text = after.strip_prefix(' ').unwrap_or(after);
    if !diff {
        return !text.trim().is_empty();
    }
    !text.starts_with('-')
        && !text
            .strip_prefix(['+', ' '])
            .unwrap_or(text)
            .trim()
            .is_empty()
}

/// A row of shown content that could pass for a part of a prompt.
fn imitates(row: &str) -> bool {
    let row = row.to_lowercase();
    is_rule(row.trim_start()) && indent(&row) <= 1
        || HEADERS.iter().any(|header| row.contains(header))
        || row.contains("do you want to ")
}

/// Claude Code: a rule, the title, the path, a dashed line, the numbered lines, a dashed line and
/// the question that names the file.
fn claude(menu: &Menu) -> Option<Vec<Change>> {
    let mut rows = menu
        .above
        .iter()
        .map(String::as_str)
        .rev()
        .filter(|row| !row.trim().is_empty());
    let question = rows.next()?.trim();
    if !across(rows.next()?, '╌') {
        return None;
    }
    let mut lines = Vec::new();
    loop {
        let row = rows.next()?;
        if across(row, '╌') {
            break;
        }
        lines.push(row);
    }
    let path = rows.next().filter(|row| indent(row) <= 1)?.trim();
    let title = rows.next().filter(|row| indent(row) <= 1)?.trim();
    if !across(rows.next()?, '─') {
        return None;
    }
    let (asked, diff) = match title {
        "Edit file" => ("Do you want to make this edit to ", true),
        "Create file" => ("Do you want to create ", false),
        "Overwrite file" => ("Do you want to overwrite ", false),
        _ => return None,
    };
    let name = path.rsplit(['/', '\\']).next()?;
    if question.strip_prefix(asked)?.strip_suffix('?')? != name {
        return None;
    }
    lines.reverse();
    let column = numbered(lines.first()?)?.0;
    let mut kept = false;
    for row in lines {
        if imitates(row) {
            return None;
        }
        match numbered(row) {
            Some((at, after)) if at == column => kept |= survives(after, diff),
            // A wrapped line.
            _ if indent(row) > column => {}
            _ => return None,
        }
    }
    let may_empty = !kept && title != "Create file";
    Some(vec![Change {
        path: path.to_owned(),
        may_empty,
    }])
}

/// `path (+2 -1)`, as Codex heads the lines of one file, with what it did to it.
fn codex_file(row: &str) -> Option<Change> {
    let row = row.trim().trim_start_matches('•').trim_start();
    let (did, row) = ["Added ", "Edited ", "Deleted "]
        .iter()
        .find_map(|word| Some((*word, row.strip_prefix(word)?)))
        .unwrap_or(("", row));
    let (path, counts) = row.strip_suffix(')')?.rsplit_once(" (+")?;
    let (added, removed) = counts.split_once(" -")?;
    let (added, _): (u32, u32) = (added.parse().ok()?, removed.parse().ok()?);
    (!path.contains(' ')).then(|| Change {
        path: path.to_owned(),
        may_empty: did == "Deleted " || added == 0,
    })
}

/// Codex: the header, perhaps a reason, then each file with its numbered lines.
fn codex(menu: &Menu) -> Option<Vec<Change>> {
    let header = |row: &String| {
        let row = row.to_lowercase();
        HEADERS.iter().any(|header| row.contains(header))
    };
    let mut headers = menu.above.iter().enumerate().filter(|(_, row)| header(row));
    let (Some((start, title)), None) = (headers.next(), headers.next()) else {
        return None;
    };
    if title.trim() != "Would you like to make the following edits?" {
        return None;
    }
    let (mut files, mut reason, mut column) = (Vec::new(), false, None);
    for row in &menu.above[start + 1..] {
        if row.trim().is_empty() {
            reason = false;
        } else if let Some(file) = codex_file(row) {
            files.push(file);
            (reason, column) = (false, None);
        } else if files.is_empty() {
            reason |= row.trim().starts_with("Reason:");
            if !reason {
                return None;
            }
        } else if imitates(row) {
            return None;
        } else {
            match numbered(row) {
                Some((at, _)) if *column.get_or_insert(at) == at => {}
                _ if column.is_some_and(|column| indent(row) > column) => {}
                _ => return None,
            }
        }
    }
    (!files.is_empty()).then_some(files)
}

/// Whether `shown` names a place inside `folder`, also after the links on the way are followed.
fn inside(folder: &str, shown: &str) -> bool {
    let shown = shown.replace('\\', "/");
    let folder_text = folder.replace('\\', "/");
    let folder_text = folder_text.trim_end_matches('/');
    let odd = shown.is_empty()
        || shown.starts_with('~')
        || shown.contains(['…', '$', '%', '*'])
        || shown.split('/').any(|part| part == "..");
    let absolute = shown.starts_with('/') || shown.get(1..3) == Some(":/");
    let relative = match shown
        .strip_prefix(folder_text)
        .and_then(|rest| rest.strip_prefix('/'))
    {
        Some(rest) if absolute => rest,
        None if !absolute => &shown,
        _ => return false,
    };
    if odd || relative.is_empty() || relative.starts_with('/') {
        return false;
    }
    let Ok(root) = Path::new(folder).canonicalize() else {
        return true;
    };
    let full = root.join(relative);
    full.ancestors()
        .find(|path| path.symlink_metadata().is_ok())
        .and_then(|path| path.canonicalize().ok())
        .is_some_and(|real| real.starts_with(&root))
}

/// Whether the parent may answer this file edit.
pub(super) fn check(
    menu: &Menu,
    tool: &str,
    asks: &[Point],
    folder: &str,
) -> Result<(), &'static str> {
    if CUT.iter().any(|cut| menu.body.contains(cut)) {
        return Err(UNREADABLE);
    }
    let files = match tool {
        "claude" => claude(menu),
        "codex" => codex(menu),
        _ => None,
    }
    .ok_or(UNREADABLE)?;
    for file in &files {
        if !inside(folder, &file.path) {
            return Err(
                "it changes a file outside the sub-agent's folder, or one that cannot be told",
            );
        }
        let path = file.path.to_lowercase().replace('\\', "/");
        if path.split('/').any(|part| SETTINGS.contains(&part)) {
            return Err("it changes the settings of an agent or of git");
        }
        if file.may_empty && asks.contains(&Point::Delete) {
            return Err("it may remove or empty a file, and deleting is for the user");
        }
    }
    let secrets = asks
        .iter()
        .copied()
        .filter(|point| *point == Point::Secrets)
        .collect::<Vec<_>>();
    match touched(&menu.body, &secrets, folder) {
        Some(_) => Err("it touches something the user always wants to be asked about"),
        None => Ok(()),
    }
}
