//! What one of Qwen Code's background agents did, read from Qwen's own file.
//!
//! Over ACP, Qwen Code lists such an agent with its newest few steps only. It
//! records the whole run in `<base>/projects/<folder>/subagents/<session>/
//! agent-<id>.jsonl` and names that file in its task list. This reads it and
//! words each record as the ACP `session/update` it would have been, so the
//! chat's own reducers can draw it. It never logs what it reads.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Map, Value};

use super::qwen_log;
use crate::env_resolver;

/// How much of the file's end is read: a longer run shows its newest part.
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 20_000;
const MAX_ARGUMENT_CHARS: usize = 2_000;
/// The tool arguments the chat names a step by. Anything else, such as a whole file's text, stays here.
const SHOWN_ARGUMENTS: [&str; 9] = [
    "command",
    "file_path",
    "absolute_path",
    "path",
    "pattern",
    "query",
    "url",
    "skill",
    "name",
];

/// The run in Qwen's file `path`, which must be an agent file of the session `session_id`.
pub fn read(path: &str, session_id: &str) -> Option<Vec<Value>> {
    let env = env_resolver::cached_user_env().unwrap_or_default();
    read_in(&qwen_log::base_dir(&env)?, Path::new(path), session_id)
}

fn read_in(base: &Path, path: &Path, session_id: &str) -> Option<Vec<Value>> {
    Some(updates_of(&read_tail(&agent_file(
        base, path, session_id,
    )?)?))
}

/// The canonical path, when it is `projects/<folder>/subagents/<session_id>/agent-*.jsonl` under `base`.
fn agent_file(base: &Path, path: &Path, session_id: &str) -> Option<PathBuf> {
    let projects = fs::canonicalize(base.join("projects")).ok()?;
    let file = fs::canonicalize(path).ok()?;
    let parts: Vec<&str> = file
        .strip_prefix(&projects)
        .ok()?
        .components()
        .map(|part| match part {
            Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect::<Option<_>>()?;
    let [_, "subagents", session, name] = parts[..] else {
        return None;
    };
    (session == session_id && name.starts_with("agent-") && name.ends_with(".jsonl"))
        .then_some(file)
}

/// The last `TAIL_BYTES` of a regular file as text. A cut-off first line is dropped.
fn read_tail(path: &Path) -> Option<String> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }
    let start = metadata.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if start == 0 {
        return Some(text);
    }
    text.split_once('\n').map(|(_, rest)| rest.to_string())
}

/// A line being written, or one of a kind not shown, gives nothing.
fn updates_of(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .flat_map(|record| record_updates(&record))
        .collect()
}

fn record_updates(record: &Value) -> Vec<Value> {
    let kind = record["type"].as_str().unwrap_or_default();
    let id = record["uuid"].as_str().unwrap_or_default();
    let parts = record["message"]["parts"].as_array();
    parts
        .into_iter()
        .flatten()
        .filter_map(|part| match kind {
            "user" => chunk("user_message_chunk", id, part),
            "assistant" if part["functionCall"].is_object() => call(&part["functionCall"]),
            "assistant" if part["thought"] == true => chunk("agent_thought_chunk", id, part),
            "assistant" => chunk("agent_message_chunk", id, part),
            "tool_result" => result(&part["functionResponse"]),
            _ => None,
        })
        .collect()
}

fn chunk(kind: &str, id: &str, part: &Value) -> Option<Value> {
    let text = part["text"].as_str().filter(|text| !text.is_empty())?;
    Some(json!({
        "sessionUpdate": kind,
        "messageId": id,
        "content": { "type": "text", "text": cut(text, MAX_TEXT_CHARS) },
    }))
}

fn call(call: &Value) -> Option<Value> {
    let id = call["id"].as_str().filter(|id| !id.is_empty())?;
    let name = call["name"].as_str().filter(|name| !name.is_empty())?;
    let args = &call["args"];
    let input: Map<String, Value> = SHOWN_ARGUMENTS
        .iter()
        .filter_map(|key| {
            let value = args[*key].as_str()?;
            Some(((*key).to_string(), json!(cut(value, MAX_ARGUMENT_CHARS))))
        })
        .collect();
    let path = args["file_path"]
        .as_str()
        .or_else(|| args["absolute_path"].as_str());
    let mut update = json!({
        "sessionUpdate": "tool_call",
        "toolCallId": id,
        "title": cut(name, MAX_ARGUMENT_CHARS),
        "kind": kind_of(name),
        "status": "in_progress",
        "rawInput": input,
        "locations": path.map(|path| vec![json!({ "path": path })]).unwrap_or_default(),
        "_meta": { "toolName": name },
    });
    // An edit shows its lines, as it does in the chat.
    if let (Some(path), Some(old), Some(new)) = (
        path,
        args["old_string"].as_str(),
        args["new_string"].as_str(),
    ) {
        if old.len().max(new.len()) <= MAX_TEXT_CHARS {
            update["content"] =
                json!([{ "type": "diff", "path": path, "oldText": old, "newText": new }]);
        }
    }
    Some(update)
}

fn result(response: &Value) -> Option<Value> {
    let id = response["id"].as_str().filter(|id| !id.is_empty())?;
    let answer = &response["response"];
    let error = answer["error"].as_str();
    let mut update = json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": id,
        "status": if error.is_some() { "failed" } else { "completed" },
    });
    // An edit keeps the lines it showed: its answer only says that it worked.
    let is_edit = kind_of(response["name"].as_str().unwrap_or_default()) == "edit";
    let text = error.or_else(|| answer["output"].as_str().filter(|_| !is_edit));
    if let Some(text) = text.filter(|text| !text.is_empty()) {
        update["content"] = json!([{
            "type": "content",
            "content": { "type": "text", "text": cut(text, MAX_TEXT_CHARS) },
        }]);
    }
    Some(update)
}

fn kind_of(tool: &str) -> &'static str {
    match tool {
        "read_file" | "read_many_files" | "list_directory" => "read",
        "edit" | "write_file" | "replace" | "notebook_edit" => "edit",
        "run_shell_command" | "bash" => "execute",
        "grep_search" | "search_file_content" | "glob" | "web_search" => "search",
        "web_fetch" => "fetch",
        _ => "other",
    }
}

fn cut(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN: &str = concat!(
        r#"{"uuid":"u1","type":"user","message":{"role":"user","parts":[{"text":"Find the flaky test"}]}}"#,
        "\n",
        r#"{"uuid":"u2","type":"assistant","message":{"role":"model","parts":[{"text":"Look at the tests","thought":true}]}}"#,
        "\n",
        r#"{"uuid":"u3","type":"assistant","message":{"role":"model","parts":[{"functionCall":{"id":"c1","name":"read_file","args":{"file_path":"/w/a.ts","secret":"KEEP OUT"}}}]}}"#,
        "\n",
        r#"{"uuid":"u4","type":"system","subtype":"ui_telemetry","systemPayload":{"uiEvent":{"toolName":"read_file"}}}"#,
        "\n",
        r#"{"uuid":"u5","type":"tool_result","message":{"role":"user","parts":[{"functionResponse":{"id":"c1","name":"read_file","response":{"output":"let a = 1;"}}}]}}"#,
        "\n",
        r#"{"uuid":"u6","type":"assistant","message":{"role":"model","parts":[{"functionCall":{"id":"c2","name":"edit","args":{"file_path":"/w/a.ts","old_string":"1","new_string":"2"}}}]}}"#,
        "\n",
        r#"{"uuid":"u7","type":"tool_result","message":{"role":"user","parts":[{"functionResponse":{"id":"c2","name":"edit","response":{"error":"No match"}}}]}}"#,
        "\n",
        r#"{"uuid":"u8","type":"assistant","message":{"role":"model","parts":[{"text":"It is a.test.ts."}]}}"#,
        "\n",
        r#"{"uuid":"u9","type":"assis"#,
    );

    /// A Qwen folder of its own, removed when the test ends.
    struct Base(PathBuf);
    impl Base {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("zorvo-qwen-agent-{name}-{}", std::process::id()));
            fs::create_dir_all(dir.join("projects/p/subagents/s-1")).unwrap();
            fs::create_dir_all(dir.join("projects/p/chats")).unwrap();
            Self(dir)
        }
        fn write(&self, path: &str, text: &str) -> PathBuf {
            let file = self.0.join(path);
            fs::write(&file, text).unwrap();
            file
        }
    }
    impl Drop for Base {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    #[test]
    fn words_a_run_as_session_updates_in_order() {
        let updates = updates_of(RUN);
        let kinds: Vec<_> = updates
            .iter()
            .map(|update| update["sessionUpdate"].as_str().unwrap())
            .collect();
        assert_eq!(
            kinds,
            [
                "user_message_chunk",
                "agent_thought_chunk",
                "tool_call",
                "tool_call_update",
                "tool_call",
                "tool_call_update",
                "agent_message_chunk",
            ]
        );
        assert_eq!(updates[2]["kind"], "read");
        assert_eq!(updates[2]["locations"][0]["path"], "/w/a.ts");
        assert_eq!(updates[3]["content"][0]["content"]["text"], "let a = 1;");
        assert_eq!(updates[4]["content"][0]["newText"], "2");
        assert_eq!(updates[5]["status"], "failed");
        assert_eq!(updates[5]["content"][0]["content"]["text"], "No match");
        assert!(!json!(updates).to_string().contains("KEEP OUT"));
    }

    #[test]
    fn cuts_a_long_output() {
        let line = json!({ "type": "tool_result", "message": { "parts": [{ "functionResponse": {
            "id": "c", "name": "run_shell_command", "response": { "output": "é".repeat(MAX_TEXT_CHARS + 5) }
        } }] } });
        let text = updates_of(&line.to_string())[0]["content"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(text.chars().count(), MAX_TEXT_CHARS + 1);
    }

    #[test]
    fn reads_only_an_agent_file_of_qwens_own() {
        let base = Base::new("paths");
        let good = base.write("projects/p/subagents/s-1/agent-a.jsonl", RUN);
        assert_eq!(read_in(&base.0, &good, "s-1").unwrap().len(), 7);

        // Another session's agent is not this session's to read.
        assert!(read_in(&base.0, &good, "s-2").is_none());

        let chat = base.write("projects/p/chats/agent-a.jsonl", RUN);
        let other = base.write("projects/p/subagents/s-1/notes.jsonl", RUN);
        let outside = base.write("agent-a.jsonl", RUN);
        let link = base.0.join("projects/p/subagents/s-1/agent-link.jsonl");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        let climbing = base
            .0
            .join("projects/p/subagents/s-1/../../../../agent-a.jsonl");
        for path in [chat, other, outside, link, climbing] {
            assert!(
                read_in(&base.0, &path, "s-1").is_none(),
                "{}",
                path.display()
            );
        }
    }
}
