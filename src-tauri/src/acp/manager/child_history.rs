//! The whole run of a subagent whose agent sends the client none or little of
//! it: OpenCode when a new process continues a subagent of an earlier one, and
//! Qwen Code for every background agent.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::super::{agent_tasks, qwen_agent_log};
use super::{
    capabilities_of, session_request, AcpManager, AcpVersion, Routes, AGENT_TASKS_TIMEOUT,
};

/// A long run takes a while to replay.
const LOAD_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_ID_LEN: usize = 200;
/// Past this the oldest updates go: a run is read for what it does now.
const MAX_HISTORY_BYTES: usize = 4 * 1024 * 1024;
const UNREADABLE: &str = "The subagent's steps could not be read.";

/// The updates of one `session/load` that is read instead of shown.
#[derive(Default)]
pub(super) struct HistoryRead {
    updates: VecDeque<(usize, Value)>,
    bytes: usize,
}

impl HistoryRead {
    pub(super) fn push(&mut self, update: Value) {
        let size = update.to_string().len();
        self.bytes += size;
        self.updates.push_back((size, update));
        while self.bytes > MAX_HISTORY_BYTES {
            let Some((dropped, _)) = self.updates.pop_front() else {
                break;
            };
            self.bytes -= dropped;
        }
    }

    fn into_updates(self) -> Vec<Value> {
        self.updates.into_iter().map(|(_, update)| update).collect()
    }
}

fn is_child_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID_LEN && id.bytes().all(|byte| byte.is_ascii_graphic())
}

impl AcpManager {
    /// What the subagent `child_id` of the session did so far, as ACP v1
    /// `session/update` bodies. The UI names it by id only: the file Qwen Code
    /// keeps is found through Qwen's own task list.
    pub fn child_history(
        &self,
        app_session_id: &str,
        child_id: &str,
    ) -> Result<Vec<Value>, String> {
        if !is_child_id(child_id) {
            return Err(UNREADABLE.to_string());
        }
        let (loads_children, protocol) = self.with_entry(app_session_id, |entry| {
            let capabilities = &entry.init["agentCapabilities"];
            (
                capabilities["_meta"]["opencode/child-session-updates"] == true
                    && capabilities_of(&entry.init, entry.protocol).load_session,
                entry.protocol,
            )
        })?;
        if protocol != AcpVersion::V1 {
            return Err(UNREADABLE.to_string());
        }
        if loads_children {
            self.load_child(app_session_id, child_id)
        } else {
            self.read_agent_file(app_session_id, child_id)
        }
    }

    /// `session/load` replays the child's messages before it answers. They are
    /// kept apart from every chat, since the child is no session of Zorvo's.
    fn load_child(&self, app_session_id: &str, child_id: &str) -> Result<Vec<Value>, String> {
        let (connection, connection_key, cwd) = self.with_entry(app_session_id, |entry| {
            (
                Arc::clone(&entry.connection),
                entry.connection_key,
                entry.cwd.clone(),
            )
        })?;
        let key = (connection_key, child_id.to_string());
        {
            let mut routes = self.lock_routes();
            // A session Zorvo shows, or one being read already, is not read a second time.
            if routes.by_acp_id.contains_key(&key)
                || routes.replaying.contains_key(&key)
                || routes.histories.contains_key(&key)
            {
                return Err(UNREADABLE.to_string());
            }
            routes.histories.insert(key.clone(), HistoryRead::default());
        }
        let answer = session_request(
            &connection,
            "session/load",
            json!({ "sessionId": child_id, "cwd": cwd, "mcpServers": [] }),
            LOAD_TIMEOUT,
        );
        let history = self.lock_routes().histories.remove(&key);
        answer?;
        Ok(history.unwrap_or_default().into_updates())
    }

    fn read_agent_file(&self, app_session_id: &str, child_id: &str) -> Result<Vec<Value>, String> {
        let (connection, acp_id) = self.connection_for(app_session_id)?;
        let answer = session_request(
            &connection,
            agent_tasks::TASKS_METHOD,
            json!({ "sessionId": acp_id }),
            AGENT_TASKS_TIMEOUT,
        )?;
        agent_tasks::output_file(&answer, child_id)
            .and_then(|path| qwen_agent_log::read(path, &acp_id))
            .ok_or_else(|| UNREADABLE.to_string())
    }

    fn lock_routes(&self) -> std::sync::MutexGuard<'_, Routes> {
        self.routes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_updates_within_the_cap() {
        let mut read = HistoryRead::default();
        let text = "x".repeat(MAX_HISTORY_BYTES / 3);
        for index in 0..5 {
            read.push(json!({ "index": index, "text": text }));
        }
        let kept: Vec<_> = read
            .into_updates()
            .iter()
            .map(|update| update["index"].as_u64().unwrap())
            .collect();
        assert_eq!(kept, [3, 4]);
    }

    #[test]
    fn refuses_an_id_no_agent_gives() {
        for id in ["", "a b", "a\n", "é", &"i".repeat(201)] {
            assert!(!is_child_id(id), "{id:?}");
        }
        assert!(is_child_id("ses_d287aa79cffelKjO3j5aC6JLLn"));
    }
}
