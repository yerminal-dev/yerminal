//! The user's sub-agent defaults: what an `agent_spawn` without a choice gets.

use serde_json::json;

use super::{host, task, PARENT};
use crate::agents::defaults::{Answers, Point, SubAgentDefaults};
use crate::agents::host::AgentHost;
use crate::agents::permission::{Level, NotAllowed};
use crate::agents::service::{self, SpawnRequest};
use crate::agents::AgentError;

fn stored(value: serde_json::Value) -> SubAgentDefaults {
    SubAgentDefaults::from_value(&value)
}

#[test]
fn the_shipped_values_are_todays_behaviour() {
    let shipped = SubAgentDefaults::default();
    assert_eq!(shipped.permission, Level::Ask);
    assert_eq!(shipped.answers, Answers::You);
    assert_eq!(shipped.asks, Point::ALL.to_vec());
    assert_eq!((shipped.tool.as_str(), shipped.model), ("claude", None));
}

#[test]
fn broken_stored_values_fall_back_to_the_shipped_ones() {
    for broken in [json!(null), json!("full"), json!([1]), json!({})] {
        assert_eq!(stored(broken), SubAgentDefaults::default());
    }
    let got = stored(json!({
        "permission": "root", "answers": "everyone", "asks": ["delete", "nope"], "tool": "a b", "model": "-x"
    }));
    assert_eq!(got, SubAgentDefaults::default());
    assert_eq!(stored(json!({ "asks": "none" })).asks, Point::ALL.to_vec());
    let got = stored(json!({
        "permission": "full", "answers": "main", "asks": ["push"], "tool": "codex", "model": "gpt-6-luna"
    }));
    assert_eq!((got.permission, got.answers), (Level::Full, Answers::Main));
    assert_eq!(got.asks, vec![Point::Push]);
    assert_eq!(
        (got.tool.as_str(), got.model.as_deref()),
        ("codex", Some("gpt-6-luna"))
    );
    assert!(stored(json!({ "asks": [] })).asks.is_empty());
}

fn with_defaults(value: serde_json::Value) -> crate::agents::fake::FakeHost {
    let host = host();
    host.add_profile("codex", "codex");
    for id in ["claude", "codex", "cmdtool"] {
        host.set_permissions(id, &["--edits"], &["--full"], Level::Full);
        host.state()
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .unwrap()
            .model_flag = Some("--model".into());
    }
    host.state().defaults = stored(value);
    host
}

#[test]
fn a_spawn_without_permission_tool_or_model_takes_the_users() {
    let host = with_defaults(json!({ "permission": "edits", "tool": "codex", "model": "luna" }));
    let record = service::spawn(&host, PARENT, task("t")).unwrap();
    assert_eq!(
        (
            record.tool.as_str(),
            record.permission,
            record.model.as_deref()
        ),
        ("codex", Level::Edits, Some("luna"))
    );
    let args = host.state().starts[0].args.clone();
    assert!(
        args.windows(2).any(|w| w == ["--model", "luna"]) && args.contains(&"--edits".to_owned()),
        "{args:?}"
    );
}

#[test]
fn a_given_value_wins_and_the_model_stays_with_its_tool() {
    let host = with_defaults(json!({ "permission": "full", "tool": "codex", "model": "luna" }));
    let request = SpawnRequest {
        tool: Some("claude".into()),
        permission: Some(Level::Ask),
        ..task("t")
    };
    let record = service::spawn(&host, PARENT, request).unwrap();
    assert_eq!(
        (record.tool.as_str(), record.permission, record.model),
        ("claude", Level::Ask, None)
    );
    let request = SpawnRequest {
        model: Some("mine".into()),
        ..task("t")
    };
    let record = service::spawn(&host, PARENT, request).unwrap();
    assert_eq!(
        (record.tool.as_str(), record.model.as_deref()),
        ("codex", Some("mine"))
    );
}

#[test]
fn a_default_tool_that_is_gone_or_a_model_it_cannot_take_is_not_used() {
    let host = with_defaults(json!({ "tool": "removed", "model": "luna" }));
    let record = service::spawn(&host, PARENT, task("t")).unwrap();
    assert_eq!((record.tool.as_str(), record.model), ("claude", None));
    let host = with_defaults(json!({ "tool": "codex", "model": "luna" }));
    host.state()
        .profiles
        .iter_mut()
        .find(|p| p.id == "codex")
        .unwrap()
        .model_flag = None;
    assert_eq!(
        service::spawn(&host, PARENT, task("t")).unwrap().model,
        None
    );
}

#[test]
fn the_defaults_view_shows_the_tool_and_model_a_spawn_without_them_uses() {
    let shown = |defaults: serde_json::Value| {
        let view = service::defaults_view(&with_defaults(defaults));
        (view["tool"].clone(), view["model"].clone())
    };
    // The stored tool and model, when the tool takes the model.
    assert_eq!(shown(json!({ "tool": "codex", "model": "luna" })), (json!("codex"), json!("luna")));
    // A removed tool: the shipped one, and the stored model is not shown for it.
    assert_eq!(shown(json!({ "tool": "removed", "model": "luna" })), (json!("claude"), json!(null)));
    // A model the tool cannot take (no model flag) is not shown.
    let host = with_defaults(json!({ "tool": "codex", "model": "luna" }));
    host.state().profiles.iter_mut().find(|p| p.id == "codex").unwrap().model_flag = None;
    assert_eq!(service::defaults_view(&host)["model"], json!(null));
    // The view is exactly what the spawn picks.
    let host = with_defaults(json!({ "tool": "removed", "model": "luna" }));
    let spawned = service::spawn(&host, PARENT, task("t")).unwrap();
    let shown_tool = service::defaults_view(&host)["tool"].clone();
    assert_eq!(json!(spawned.tool), shown_tool);
}

#[test]
fn a_nested_agent_never_gets_more_than_its_parent() {
    let host = with_defaults(json!({ "permission": "full" }));
    let parent = service::spawn(
        &host,
        PARENT,
        SpawnRequest {
            permission: Some(Level::Edits),
            ..task("p")
        },
    )
    .unwrap();
    // The default is lowered to the parent's level; a given level above it is refused.
    let child = service::spawn(&host, &parent.id, task("c")).unwrap();
    assert_eq!(child.permission, Level::Edits);
    let asked = SpawnRequest {
        permission: Some(Level::Full),
        ..task("c")
    };
    assert!(matches!(
        service::spawn(&host, &parent.id, asked),
        Err(AgentError::PermissionNotAllowed(NotAllowed::AboveParent, _))
    ));
}

#[test]
fn a_default_above_the_profile_or_unsupported_by_it_is_lowered() {
    let host = with_defaults(json!({ "permission": "full" }));
    host.set_permissions("claude", &["--edits"], &["--full"], Level::Edits);
    assert_eq!(
        service::spawn(&host, PARENT, task("t")).unwrap().permission,
        Level::Edits
    );
    host.set_permissions("claude", &[], &[], Level::Full);
    assert_eq!(
        service::spawn(&host, PARENT, task("t")).unwrap().permission,
        Level::Ask
    );
    assert!(host.registry().children(PARENT).len() == 2);
}

fn note(defaults: serde_json::Value) -> String {
    let host = with_defaults(defaults);
    service::spawn(&host, PARENT, task("Do it")).unwrap();
    let args = host.state().starts[0].args.clone();
    args.last().unwrap().clone()
}

#[test]
fn the_task_note_names_the_checked_points_and_the_question_rule() {
    let shipped = note(json!({}));
    for word in [
        "delete",
        "push",
        "outside the project folder",
        "secrets",
        "paid",
        "the user answers",
    ] {
        assert!(shipped.contains(word), "{word}: {shipped}");
    }
    let main = note(json!({ "answers": "main", "asks": ["push"] }));
    assert!(
        main.contains("push") && main.contains("agent that started you"),
        "{main}"
    );
    assert!(
        !main.contains("delete") && !main.contains("secrets"),
        "{main}"
    );
    let nobody = note(json!({ "answers": "nobody" }));
    assert!(
        nobody.contains("Do not ask questions") && nobody.contains("report blocked"),
        "{nobody}"
    );
    let free = note(json!({ "asks": [] }));
    assert!(!free.contains("push"), "{free}");
    for text in [shipped, main, nobody, free] {
        assert!(!text.contains(['"', '%', '\n']), "{text}");
    }
}

#[test]
fn the_note_gives_way_to_a_task_near_the_command_line_limit() {
    let host = with_defaults(json!({}));
    let request = |length: usize| SpawnRequest {
        tool: Some("cmdtool".into()),
        ..task(&"a".repeat(length))
    };
    // Room for the short note, then for none.
    for length in [7_700, 7_820] {
        service::spawn(&host, PARENT, request(length)).unwrap();
    }
    assert!(matches!(
        service::spawn(&host, PARENT, request(7_990)),
        Err(AgentError::TaskTooLong(_))
    ));
    assert!(matches!(
        service::spawn(&host, PARENT, task("  ")),
        Err(AgentError::BadRequest(_))
    ));
}
