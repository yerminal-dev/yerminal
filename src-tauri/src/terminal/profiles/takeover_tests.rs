//! The start-up replacement of an earlier bundled `agents.toml` (see `takeover.rs`).

use std::fs;

use tempfile::tempdir;

use super::takeover::{released, take_over_from, text_hash, Outcome, LAST_RELEASE};
use crate::settings_guard::{check, guarded_write, CheckResult};

const FILE: &str = "agents.toml";
const CURRENT: &str = include_str!("../../../agents.toml");
/// The bundled text of v0.7.2 and earlier (the same bytes in every one of them).
const EARLIER: &str = "[[agents]]
id = \"claude\"
name = \"Claude Code\"
command = \"claude\"
args = []

[[agents]]
id = \"codex\"
name = \"Codex CLI\"
command = \"codex\"
args = []
";

/// The copies a takeover keeps (`agents.toml.replaced-*`) in `dir`.
fn copies(dir: &std::path::Path) -> Vec<String> {
    fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("agents.toml.replaced-"))
        .collect()
}

fn listed(text: &str) -> Option<&'static str> {
    let hash = text_hash(text.as_bytes());
    released().into_iter().find(|(known, _)| *known == hash).map(|(_, label)| label)
}

#[test]
fn the_last_release_is_listed() {
    assert!(released().iter().any(|(_, label)| *label == LAST_RELEASE), "{LAST_RELEASE} is not in agents-released.sha256");
}

#[test]
fn the_earlier_fixture_is_listed_under_the_release_that_last_carried_it() {
    assert_eq!(listed(EARLIER), Some("v0.7.2-build.12"));
    assert_ne!(listed(CURRENT), listed(EARLIER), "the current text is not the earlier one");
}

#[test]
fn line_endings_do_not_change_the_text() {
    assert_eq!(text_hash(EARLIER.as_bytes()), text_hash(EARLIER.replace('\n', "\r\n").as_bytes()));
    assert_ne!(text_hash(b"a\rb"), text_hash(b"a\nb"), "a lone CR is kept");
}

#[test]
fn the_current_text_is_left_alone() {
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), CURRENT).unwrap();
    assert_eq!(take_over_from(d.path(), CURRENT, &released()).unwrap(), Outcome::Untouched);
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), CURRENT.as_bytes());
}

#[test]
fn a_missing_file_is_left_alone() {
    let d = tempdir().unwrap();
    assert_eq!(take_over_from(d.path(), CURRENT, &released()).unwrap(), Outcome::Untouched);
    assert!(!d.path().join(FILE).exists());
}

#[test]
fn an_earlier_text_is_replaced_and_its_copy_kept_beside_it() {
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), EARLIER).unwrap();
    let outcome = take_over_from(d.path(), CURRENT, &released()).unwrap();
    let kept = d.path().join("agents.toml.replaced-v0.7.2-build.12");
    assert_eq!(outcome, Outcome::Replaced { label: "v0.7.2-build.12".into(), kept: kept.clone() });
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), CURRENT.as_bytes());
    assert_eq!(fs::read(&kept).unwrap(), EARLIER.as_bytes());
    // Our own write: the guard sees no external change, so no warning is raised.
    assert_eq!(check(d.path(), FILE), CheckResult::Match);
}

#[test]
fn an_earlier_text_with_crlf_line_endings_is_replaced_too() {
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), EARLIER.replace('\n', "\r\n")).unwrap();
    assert!(matches!(take_over_from(d.path(), CURRENT, &released()).unwrap(), Outcome::Replaced { .. }));
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), CURRENT.as_bytes());
}

#[test]
fn a_file_changed_by_one_character_is_left_alone() {
    let d = tempdir().unwrap();
    let edited = EARLIER.replacen("Codex CLI", "Codex CLJ", 1);
    fs::write(d.path().join(FILE), &edited).unwrap();
    assert_eq!(take_over_from(d.path(), CURRENT, &released()).unwrap(), Outcome::Untouched);
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), edited.as_bytes());
    assert!(copies(d.path()).is_empty(), "no copy is made");
}

#[test]
fn a_change_not_yet_answered_stays_a_question() {
    let d = tempdir().unwrap();
    guarded_write(d.path(), FILE, b"a = 1").unwrap();
    fs::write(d.path().join(FILE), EARLIER).unwrap();
    assert_eq!(take_over_from(d.path(), CURRENT, &released()).unwrap(), Outcome::Untouched);
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), EARLIER.as_bytes());
}

#[test]
fn an_older_copy_is_never_overwritten() {
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), EARLIER).unwrap();
    let older = d.path().join("agents.toml.replaced-v0.7.2-build.12");
    fs::write(&older, b"older copy").unwrap();
    let outcome = take_over_from(d.path(), CURRENT, &released()).unwrap();
    assert_eq!(fs::read(&older).unwrap(), b"older copy");
    let Outcome::Replaced { kept, .. } = outcome else { panic!("not replaced") };
    assert_eq!(kept.file_name().unwrap(), "agents.toml.replaced-v0.7.2-build.12-2");
    assert_eq!(fs::read(kept).unwrap(), EARLIER.as_bytes());
}

#[test]
fn an_earlier_text_whose_current_version_grants_more_is_kept() {
    // The earlier text lacks one pre-approved tool of the current text: the current one grants more.
    let earlier = CURRENT.replacen("\"mcp(yerminal-agents/agent_answer)\",", "", 1);
    assert_ne!(earlier, CURRENT);
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), &earlier).unwrap();
    let hash = text_hash(earlier.as_bytes());
    let list = [(hash.as_str(), "v0.0.1-test")];
    let outcome = take_over_from(d.path(), CURRENT, &list).unwrap();
    assert_eq!(outcome, Outcome::Kept { label: "v0.0.1-test".into(), profiles: vec!["antigravity".into()] });
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), earlier.as_bytes());
    assert!(copies(d.path()).is_empty(), "no copy is made");
}

#[test]
fn a_text_like_v0_8_9_is_kept_because_the_current_text_grants_more() {
    // v0.8.9 has no `ask` flags or report pre-approval for OpenCode and no agent_answer pre-approval
    // for Antigravity; the current text has them, so such a file is not replaced.
    let v089 = CURRENT
        .replacen("permission_args = { ask = [\"--standalone\"], edits", "permission_args = { edits", 1)
        .replacen("permission_env = { ask = { OPENCODE_CONFIG_CONTENT = '{\"permission\":{\"yerminal-agents_agent_report\":\"allow\"}}' }, edits = { OPENCODE_CONFIG_CONTENT = '{\"permission\":{\"edit\":\"allow\",\"yerminal-agents_agent_report\":\"allow\"}}' }", "permission_env = { edits = { OPENCODE_CONFIG_CONTENT = '{\"permission\":{\"edit\":\"allow\"}}' }", 1)
        .replacen("\"mcp(yerminal-agents/agent_answer)\",", "", 1);
    assert_eq!(v089.matches("--standalone").count(), 2, "OpenCode ask flags removed");
    assert!(!v089.contains("agent_answer") && !v089.contains("\"ask\""), "{v089}");
    let d = tempdir().unwrap();
    fs::write(d.path().join(FILE), &v089).unwrap();
    let hash = text_hash(v089.as_bytes());
    let list = [(hash.as_str(), "v0.8.9-test")];
    let outcome = take_over_from(d.path(), CURRENT, &list).unwrap();
    assert_eq!(
        outcome,
        Outcome::Kept { label: "v0.8.9-test".into(), profiles: vec!["antigravity".into(), "opencode".into()] }
    );
    assert_eq!(fs::read(d.path().join(FILE)).unwrap(), v089.as_bytes());
}
