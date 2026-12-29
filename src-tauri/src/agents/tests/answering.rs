//! `agent_answer`: the agent that started a sub-agent answers the menu it has read.

use serde_json::{json, Value};

use super::{host, spawn, spawn_under, PARENT};
use crate::agents::answer::{self, Reply};
use crate::agents::defaults::SubAgentDefaults;
use crate::agents::fake::FakeHost;
use crate::agents::{notices, service, AgentError};

const RULE: &str = "────────────────────────────────────────";
const DASHES: &str = "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌";

fn command_menu(command: &str) -> String {
    format!(
        "{RULE}\n Bash command\n\n   {command}\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for this command\n   3. No\n\n Esc to cancel · Tab to amend"
    )
}

/// A file edit of Claude Code that adds `line` to `src/a.rs`.
fn edit_menu(line: &str) -> String {
    format!(
        "{RULE}\n Edit file\n src/a.rs\n{DASHES}\n  1 +{line}\n{DASHES}\n Do you want to make this edit to a.rs?\n ❯ 1. Yes\n   2. Yes, allow all edits during this session (shift+tab)\n   3. No\n\n Esc to cancel · Tab to amend"
    )
}

fn question_menu() -> String {
    format!(
        "{RULE}\n  Tea or coffee?\n\n  ❯ 1. Tea\n       Go with tea.\n    2. Coffee\n       Go with coffee.\n    3. Type something.\n\n  ↑/↓ to navigate · enter to select · esc to cancel"
    )
}

fn main_answers() -> FakeHost {
    let host = host();
    host.state().defaults = SubAgentDefaults::from_value(&json!({ "answers": "main" }));
    host
}

fn show(host: &FakeHost, id: &str, screen: &str) {
    host.set_screen(id, &screen.replace('\n', "\r\n"), 120, 40);
    host.set_confirming(id, true);
}

/// The token `agent_read` hands out, if the menu may be answered.
fn read(host: &FakeHost, caller: &str, id: &str) -> Value {
    service::read(host, caller, id, None).unwrap()["menu"].clone()
}

fn token(host: &FakeHost, id: &str) -> String {
    let menu = read(host, PARENT, id);
    menu["token"]
        .as_str()
        .unwrap_or_else(|| panic!("{menu}"))
        .to_owned()
}

fn choose(
    host: &FakeHost,
    caller: &str,
    id: &str,
    token: &str,
    choice: &str,
) -> Result<Value, AgentError> {
    answer::answer(host, caller, id, token, Reply::Choice(choice.into()))
}

#[test]
fn the_parent_answers_the_menu_it_has_read() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    let menu = read(&host, PARENT, &id);
    assert_eq!(
        menu["question"],
        json!("Do you want to make this edit to a.rs?")
    );
    assert_eq!(menu["choices"][2], json!("No"));
    let reply = choose(&host, PARENT, &id, menu["token"].as_str().unwrap(), "Yes").unwrap();
    assert_eq!(reply, json!({ "answered": "Yes" }));
    assert_eq!(
        host.state().answers,
        vec![(id.clone(), "1".to_owned(), None)]
    );
    // The token is used up.
    let again = choose(&host, PARENT, &id, menu["token"].as_str().unwrap(), "Yes");
    assert!(
        matches!(again, Err(AgentError::MenuChanged(_))),
        "{again:?}"
    );
}

#[test]
fn an_answer_needs_the_menu_to_be_read_first() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    assert!(matches!(
        choose(&host, PARENT, &id, "made-up", "Yes"),
        Err(AgentError::MenuChanged(_))
    ));
    assert!(host.state().answers.is_empty());
}

#[test]
fn a_menu_that_changed_since_it_was_read_is_refused() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    let old = token(&host, &id);
    show(&host, &id, &edit_menu("fn b() {}"));
    assert!(matches!(
        choose(&host, PARENT, &id, &old, "Yes"),
        Err(AgentError::MenuChanged(_))
    ));
    // It changes between the check and the keys: the terminal refuses.
    let fresh = token(&host, &id);
    host.state().screen_on_answer =
        Some((id.clone(), edit_menu("fn c() {}").replace('\n', "\r\n")));
    assert!(matches!(
        choose(&host, PARENT, &id, &fresh, "Yes"),
        Err(AgentError::MenuChanged(_))
    ));
    assert!(host.state().answers.is_empty());
}

#[test]
fn only_the_agent_that_started_it_answers_and_only_when_the_user_set_main() {
    let host = main_answers();
    let child = spawn_under(&host, PARENT, "child");
    let grandchild = spawn_under(&host, &child, "grandchild");
    show(&host, &grandchild, &question_menu());
    assert!(read(&host, PARENT, &grandchild).is_null());
    let menu = read(&host, &child, &grandchild);
    let token = menu["token"].as_str().unwrap().to_owned();
    assert!(matches!(
        choose(&host, PARENT, &grandchild, &token, "Tea"),
        Err(AgentError::LeftToUser(_))
    ));
    assert!(matches!(
        choose(&host, "other", &grandchild, &token, "Tea"),
        Err(AgentError::NotFound)
    ));
    for who in ["you", "nobody"] {
        host.state().defaults = SubAgentDefaults::from_value(&json!({ "answers": who }));
        assert!(read(&host, &child, &grandchild).is_null());
        assert!(matches!(
            choose(&host, &child, &grandchild, &token, "Tea"),
            Err(AgentError::LeftToUser(_))
        ));
    }
    assert!(host.state().answers.is_empty());
}

#[test]
fn some_menus_are_always_left_to_the_user() {
    let host = main_answers();
    let id = spawn(&host, "t");
    let trust = format!("{RULE}\n Do you trust this folder?\n ❯ 1. Yes, I trust this folder\n   2. No\n\n enter to confirm · esc to cancel");
    let screens = [
        trust,
        command_menu("rm -rf build"),
        command_menu("git push origin main"),
        command_menu("cat .env"),
        command_menu("npm test"),
    ];
    for screen in screens {
        show(&host, &id, &screen);
        let menu = read(&host, PARENT, &id);
        assert!(
            menu["token"].is_null() && menu["left_to_user"].is_string(),
            "{menu}"
        );
        assert!(
            matches!(
                choose(&host, PARENT, &id, "x", "Yes"),
                Err(AgentError::LeftToUser(_))
            ),
            "{screen}"
        );
    }
    assert!(host.state().answers.is_empty());
}

#[test]
fn an_unchecked_point_may_be_answered() {
    let host = main_answers();
    host.state().defaults =
        SubAgentDefaults::from_value(&json!({ "answers": "main", "asks": ["delete"] }));
    let id = spawn(&host, "t");
    show(
        &host,
        &id,
        &question_menu().replace("Tea or coffee?", "Push it now?"),
    );
    let token = token(&host, &id);
    assert!(choose(&host, PARENT, &id, &token, "1").is_ok());
}

#[test]
fn a_choice_that_changes_permissions_is_left_to_the_user() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    let token = token(&host, &id);
    let always = "Yes, allow all edits during this session (shift+tab)";
    assert!(matches!(
        choose(&host, PARENT, &id, &token, always),
        Err(AgentError::LeftToUser(_))
    ));
    assert!(matches!(
        choose(&host, PARENT, &id, &token, "2"),
        Err(AgentError::LeftToUser(_))
    ));
    assert!(matches!(
        choose(&host, PARENT, &id, &token, "Maybe"),
        Err(AgentError::BadRequest(_))
    ));
    assert!(host.state().answers.is_empty());
}

#[test]
fn text_goes_only_into_a_menu_with_a_text_choice_and_touches_no_point() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    let menu_token = token(&host, &id);
    let text = |t: &str| Reply::Text(t.into());
    let refused = answer::answer(&host, PARENT, &id, &menu_token, text("hello"));
    assert!(
        matches!(refused, Err(AgentError::BadRequest(_))),
        "{refused:?}"
    );
    show(&host, &id, &question_menu());
    let menu_token = token(&host, &id);
    let refused = answer::answer(&host, PARENT, &id, &menu_token, text("delete the old one"));
    assert!(
        matches!(refused, Err(AgentError::LeftToUser(_))),
        "{refused:?}"
    );
    answer::answer(&host, PARENT, &id, &menu_token, text("water\nplease")).unwrap();
    assert_eq!(
        host.state().answers,
        vec![(id, "3".to_owned(), Some("water please".to_owned()))]
    );
}

#[test]
fn the_notice_carries_the_menu_and_a_new_menu_is_told_again() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    notices::confirm(&host, &id, true);
    assert!(
        host.queued_for(PARENT)[0].contains("agent_answer"),
        "{:?}",
        host.queued_for(PARENT)
    );
    let news = notices::attach(&host, PARENT, json!({}));
    let menu = news["needs_confirmation"][0]["menu"].clone();
    assert!(menu["token"].is_string(), "{news}");
    notices::confirm(&host, &id, true);
    assert_eq!(notices::attach(&host, PARENT, json!({})), json!({}));
    show(&host, &id, &edit_menu("fn b() {}"));
    notices::confirm(&host, &id, true);
    let news = notices::attach(&host, PARENT, json!({}));
    assert_ne!(
        news["needs_confirmation"][0]["menu"]["token"], menu["token"],
        "{news}"
    );
}

#[test]
fn a_menu_the_user_keeps_is_announced_as_before() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &command_menu("rm -rf build"));
    notices::confirm(&host, &id, true);
    assert!(host.queued_for(PARENT)[0].contains("only the user can give"));
}

#[test]
fn the_next_menu_after_an_answer_is_told_even_when_it_looks_the_same() {
    let host = main_answers();
    let id = spawn(&host, "t");
    show(&host, &id, &edit_menu("fn a() {}"));
    notices::confirm(&host, &id, true);
    let news = notices::attach(&host, PARENT, json!({}));
    let token = news["needs_confirmation"][0]["menu"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    choose(&host, PARENT, &id, &token, "Yes").unwrap();
    // The screen is being redrawn: nothing is said about it.
    host.set_screen(&id, "working", 120, 40);
    notices::confirm(&host, &id, true);
    assert_eq!(notices::attach(&host, PARENT, json!({})), json!({}));
    show(&host, &id, &edit_menu("fn a() {}"));
    notices::confirm(&host, &id, true);
    let news = notices::attach(&host, PARENT, json!({}));
    assert!(
        news["needs_confirmation"][0]["menu"]["token"].is_string(),
        "{news}"
    );
    // Then one only the user can give.
    show(&host, &id, &command_menu("rm -rf build"));
    notices::confirm(&host, &id, true);
    assert!(host.queued_for(PARENT)[0].contains("only the user can give"));
}

#[test]
fn a_list_above_an_input_box_is_no_menu_to_answer() {
    let host = main_answers();
    let id = spawn(&host, "t");
    let screen = format!(
        "{RULE}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n{RULE}\n> \n{RULE}\n esc to cancel"
    );
    show(&host, &id, &screen);
    assert!(read(&host, PARENT, &id).is_null());
}
