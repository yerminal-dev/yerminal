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
