//! The user's sub-agent settings through the bridge: agents use them, none can change them.

use serde_json::json;

use super::{block_on, code, Rig};

#[test]
fn no_method_reads_or_changes_the_settings() {
    block_on(async {
        let mut rig = Rig::new().await;
        for name in rig.shared.registry.names() {
            assert!(
                !name.contains("default") && !name.contains("setting"),
                "{name}"
            );
        }
        let reply = rig
            .call("agent_spawn", json!({ "task": "t", "answers": "main" }))
            .await;
        assert_eq!(code(&reply), "bad_request");
        assert!(
            reply["error"]["message"]
                .as_str()
                .unwrap()
                .contains("Only the user can"),
            "{reply}"
        );
    })
}

#[test]
fn an_answer_takes_a_choice_or_a_text_and_is_refused_while_the_user_answers() {
    block_on(async {
        let mut rig = Rig::new().await;
        let id = rig.spawn(200).await;
        for params in [
            json!({ "id": id, "token": "t" }),
            json!({ "id": id, "token": "t", "choice": "1", "text": "x" }),
        ] {
            assert_eq!(code(&rig.call("agent_answer", params).await), "bad_request");
        }
        let reply = rig
            .call(
                "agent_answer",
                json!({ "id": id, "token": "t", "choice": "1" }),
            )
            .await;
        assert_eq!(code(&reply), "left_to_user", "{reply}");
    })
}

#[test]
fn agent_list_shows_the_defaults_agent_spawn_uses_with_no_sub_agent_open() {
    use crate::agents::defaults::SubAgentDefaults;
    block_on(async {
        let mut rig = Rig::new().await;
        let reply = rig.call("agent_list", json!({})).await;
        assert_eq!(reply["result"]["agents"], json!([]));
        assert_eq!(
            reply["result"]["defaults"],
            json!({
                "permission": "ask",
                "answers": "user",
                "always_ask": ["delete", "push", "outside", "secrets", "paid"],
                "tool": "claude",
                "model": null,
            }),
            "{reply}"
        );
        rig.host.state().defaults = SubAgentDefaults::from_value(&json!({
            "permission": "full",
            "answers": "main",
            "asks": ["push"],
            "tool": "cmdtool",
            "model": "gpt-5",
        }));
        rig.host.set_permissions("cmdtool", &["--edit"], &["--full"], crate::agents::permission::Level::Full);
        // The model is shown only when the tool takes one: without a model flag a spawn uses none.
        let reply = rig.call("agent_list", json!({ "recursive": false })).await;
        assert_eq!(reply["result"]["defaults"]["model"], json!(null), "{reply}");
        rig.host.state().profiles.iter_mut().find(|p| p.id == "cmdtool").unwrap().model_flag = Some("--model".into());
        let reply = rig.call("agent_list", json!({ "recursive": false })).await;
        assert_eq!(
            reply["result"]["defaults"],
            json!({
                "permission": "full",
                "answers": "main",
                "always_ask": ["push"],
                "tool": "cmdtool",
                "model": "gpt-5",
            }),
            "{reply}"
        );
        let spawned = rig.call("agent_spawn", json!({ "task": "t" })).await;
        assert_eq!(spawned["result"]["permission"], "full", "{spawned}");
        assert_eq!(spawned["result"]["tool"], "cmdtool", "{spawned}");
    })
}

#[test]
fn agent_list_defaults_are_refused_for_an_unregistered_caller_as_before() {
    block_on(async {
        let mut rig = Rig::new().await;
        let reply = rig.call_from(None, "agent_list", json!({})).await;
        assert_eq!(code(&reply), "not_in_terminal");
        assert!(reply["result"].is_null(), "{reply}");
    })
}
