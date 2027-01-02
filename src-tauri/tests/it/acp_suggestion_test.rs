//! What an agent predicts the user will say next: asked for in `initialize`,
//! and the same update for the UI whichever way the agent sends it.

use serde_json::{json, Value};
use zorvo_lib::acp::manager::{AcpEvent, AcpLaunch};
use zorvo_lib::acp::protocol::AcpVersion;

use crate::common::{cwd, fake_agent, manager, WAIT};

fn suggesting(how: &str) -> AcpLaunch {
    let mut launch = fake_agent();
    launch
        .env
        .push(("FAKE_ACP_SUGGEST".to_string(), how.to_string()));
    launch
}

/// The suggestion updates of one turn, each with whether the turn had ended before it.
fn suggestions(how: &str) -> (Value, bool) {
    let (manager, rx) = manager();
    manager
        .start("s-1", &cwd(), &suggesting(how), json!([]))
        .unwrap();
    manager.prompt("s-1", "hello", &[]).unwrap();
    let mut has_ended = false;
    let found = loop {
        match rx
            .recv_timeout(WAIT)
            .expect("timed out waiting for the suggestion")
        {
            AcpEvent::TurnEnded { .. } => has_ended = true,
            AcpEvent::Update {
                session_id, update, ..
            } if update["sessionUpdate"] == "prompt_suggestions_update" => {
                assert_eq!(session_id, "s-1");
                break update;
            }
            _ => {}
        }
    };
    manager.stop("s-1");
    (found, has_ended)
}

fn one_suggestion(text: &str) -> Value {
    json!({
        "sessionUpdate": "prompt_suggestions_update",
        "suggestions": [{ "prompt": [{ "type": "text", "text": text }] }],
    })
}

#[test]
fn relays_an_agents_prompt_suggestions_update() {
    assert_eq!(suggestions("acp"), (one_suggestion("run the tests"), true));
}

#[test]
fn turns_qwen_codes_suggestion_into_the_same_update() {
    assert_eq!(suggestions("qwen"), (one_suggestion("run the tests"), true));
}

#[test]
fn takes_the_first_of_qwen_codes_list_when_it_sends_no_single_one() {
    assert_eq!(
        suggestions("qwen-list"),
        (one_suggestion("run the tests"), true)
    );
}

#[test]
fn asks_every_agent_for_prompt_suggestions() {
    for (protocol, version) in [("1", AcpVersion::V1), ("2", AcpVersion::V2)] {
        let log = std::env::temp_dir().join(format!(
            "zorvo-suggestion-cap-{protocol}-{}.json",
            std::process::id()
        ));
        let (manager, _rx) = manager();
        let mut launch = suggesting("acp");
        launch.protocol = version;
        launch
            .env
            .push(("FAKE_ACP_PROTOCOL".to_string(), protocol.to_string()));
        launch.env.push((
            "FAKE_ACP_INIT_LOG".to_string(),
            log.to_string_lossy().into_owned(),
        ));
        manager.start("s-1", &cwd(), &launch, json!([])).unwrap();
        manager.stop("s-1");
        let sent: Value =
            serde_json::from_str(&std::fs::read_to_string(&log).expect("init log")).unwrap();
        let _ = std::fs::remove_file(&log);
        assert_eq!(
            sent["session"]["promptSuggestions"],
            json!({}),
            "ACP v{protocol}"
        );
    }
}
