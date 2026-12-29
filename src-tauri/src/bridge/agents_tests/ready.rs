//! `agent_ready` over the bridge.

use super::*;

/// An old package never says hello; a new one does, and takes no news with it.
#[test]
fn agent_ready_or_any_call_shows_that_a_sub_agent_has_the_report_tool() {
    block_on(async {
        let mut rig = Rig::new().await;
        let new = rig.spawn(300).await;
        let old = rig.spawn(301).await;
        let silent = rig.spawn(302).await;
        let nested = spawn_from(&mut rig, 301, 303).await;
        let outside = rig.call_from(Some(999), "agent_ready", json!({})).await;
        assert_eq!(code(&outside), "not_in_terminal");
        let reply = rig.call("agent_ready", Value::Null).await;
        assert_eq!(
            reply["result"],
            json!({ "accepted": true }),
            "no news is taken"
        );
        let reply = rig.call_from(Some(300), "agent_ready", Value::Null).await;
        assert_eq!(reply["result"], json!({ "accepted": true }));
        rig.host.advance(60);
        crate::agents::watcher::tick(&rig.host);
        let reply = rig.call("agent_list", json!({ "recursive": false })).await;
        let can: Vec<_> = reply["result"]["agents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a.get("can_report"))
            .collect();
        assert_eq!(can, [None, None, Some(&json!(false))], "{reply}");
        assert_eq!(
            reply["result"]["no_report_tool"][0]["id"], silent,
            "{reply}"
        );
        assert_eq!(
            reply["result"]["new_descendants"][0]["id"], nested,
            "{reply}"
        );
        assert!(new != old);
    })
}
