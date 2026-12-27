//! Which ACP sessions ran in Private mode, which Zorvo no longer has.
//!
//! Such a session lives in the same `~/.qwen` store as the user's plain ones.
//! Opening it with an ordinary launch would bring its conversation back and
//! send it, with the next prompt, to the user's own provider. So the backend
//! never reopens, imports, forks or lists one, whatever the webview asks. Two
//! places name them: the ids an older version recorded in
//! `<data dir>/private/state.json`, which is only read here, and the saved
//! sessions marked `was_private`.

use std::collections::HashSet;
use std::path::Path;

use super::session_list::ListedSessions;
use crate::store::AppStore;

/// The error code of an old private session, which the UI knows.
const PRIVATE_SESSION: &str = "private_session";

/// The error code of a session id Zorvo does not open.
const BAD_REQUEST: &str = "bad_request";

/// Longest agent session id Zorvo opens.
const MAX_SESSION_ID_LEN: usize = 128;

/// Whether `id` can be opened at all. Agents name sessions as they like
/// (OpenCode's `ses_…` holds `_`, others `.` or `:`), so only an id that could
/// reach a recorded session by another spelling is refused: empty, over
/// `MAX_SESSION_ID_LEN`, anything but printable ASCII (whitespace, control
/// characters, NUL, non-ASCII), a path separator or `..`. Letter case is
/// handled by the lower-cased comparison with the record.
fn is_openable_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_SESSION_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_graphic() && b != b'/' && b != b'\\')
        && !id.contains("..")
}

/// The ids, lower-cased, an older version recorded under `data_dir`. A missing
/// or malformed file, list or entry records nothing.
fn recorded_ids(data_dir: &Path) -> HashSet<String> {
    let Ok(raw) = std::fs::read(data_dir.join("private").join("state.json")) else {
        return HashSet::new();
    };
    let Ok(state) = serde_json::from_slice::<serde_json::Value>(&raw) else {
        return HashSet::new();
    };
    state["privateSessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_str)
        .map(str::to_ascii_lowercase)
        .collect()
}

/// Every known private ACP session id, lower-cased.
fn private_ids(store: &AppStore) -> Result<HashSet<String>, String> {
    let saved = store
        .load_state()?
        .sessions
        .into_iter()
        .filter(|session| session.was_private)
        .filter_map(|session| session.acp_session_id)
        .map(|id| id.to_ascii_lowercase());
    Ok(recorded_ids(store.root())
        .into_iter()
        .chain(saved)
        .collect())
}

/// Refuses the saved session `session_id` when it ran in Private mode.
pub fn refuse_private_session(store: &AppStore, session_id: &str) -> Result<(), String> {
    let was_private = store
        .load_state()?
        .sessions
        .iter()
        .any(|session| session.id == session_id && session.was_private);
    if was_private {
        return Err(PRIVATE_SESSION.into());
    }
    Ok(())
}

/// Checks that the agent's session `acp_session_id` may be opened as app
/// session `session_id`, before anything is launched. The id comes from the
/// webview and the agent may build file paths from it, so one that could
/// defeat the record is refused with `bad_request`; an old private session, in
/// any letter case, with `private_session`.
pub fn ensure_not_private(
    store: &AppStore,
    session_id: &str,
    acp_session_id: &str,
) -> Result<(), String> {
    if !is_openable_session_id(acp_session_id) {
        return Err(BAD_REQUEST.into());
    }
    refuse_private_session(store, session_id)?;
    if private_ids(store)?.contains(&acp_session_id.to_ascii_lowercase()) {
        return Err(PRIVATE_SESSION.into());
    }
    Ok(())
}

/// `listed` without the old private sessions, which the draft must not offer
/// for import.
pub fn without_private(listed: ListedSessions, store: &AppStore) -> Result<ListedSessions, String> {
    let private = private_ids(store)?;
    Ok(ListedSessions {
        sessions: listed
            .sessions
            .into_iter()
            .filter(|session| !private.contains(&session.acp_session_id.to_ascii_lowercase()))
            .collect(),
        ..listed
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::acp::session_list::ListedSession;
    use crate::store::{PersistedState, SessionRecord};

    /// A data dir of its own, removed on drop.
    struct DataDir(PathBuf);

    impl DataDir {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "zorvo-private-sessions-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("private")).expect("data dir");
            Self(dir)
        }

        /// A data dir whose record file holds `raw`.
        fn recording(raw: &str) -> Self {
            let dir = Self::new();
            std::fs::write(dir.record(), raw).expect("record");
            dir
        }

        fn record(&self) -> PathBuf {
            self.0.join("private").join("state.json")
        }

        fn store(&self) -> AppStore {
            AppStore::new(self.0.clone())
        }
    }

    impl Drop for DataDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A store with the once-private session `old`, whose agent session is `acp-old`.
    fn store_with_old_session(dir: &DataDir) -> AppStore {
        let store = dir.store();
        store
            .save_state(&PersistedState {
                sessions: vec![SessionRecord {
                    id: "old".to_string(),
                    acp_session_id: Some("acp-old".to_string()),
                    was_private: true,
                    ..SessionRecord::default()
                }],
                ..PersistedState::default()
            })
            .expect("save state");
        store
    }

    fn listed(ids: &[&str]) -> ListedSessions {
        ListedSessions {
            sessions: ids
                .iter()
                .map(|id| ListedSession {
                    acp_session_id: id.to_string(),
                    title: Some(format!("title {id}")),
                    updated_at: None,
                })
                .collect(),
            truncated: true,
            incomplete: true,
        }
    }

    fn refusal(store: &AppStore, session_id: &str, acp_session_id: &str) -> Option<String> {
        ensure_not_private(store, session_id, acp_session_id).err()
    }

    #[test]
    fn a_recorded_session_is_refused_in_any_letter_case() {
        let dir = DataDir::recording(r#"{"privateSessions":["acp-1","Ses_abc.def:1"]}"#);
        let store = dir.store();

        for id in ["acp-1", "ACP-1", "ses_abc.def:1", "SES_ABC.DEF:1"] {
            let refused = refusal(&store, "new", id);
            assert_eq!(refused.as_deref(), Some("private_session"), "{id}");
        }
    }

    #[test]
    fn an_unrecorded_session_opens() {
        let dir = DataDir::recording(r#"{"privateSessions":["other"]}"#);
        let store = dir.store();
        let at_limit = "a".repeat(MAX_SESSION_ID_LEN);

        for id in ["ses_abc.def:1", "a.b", at_limit.as_str()] {
            assert_eq!(refusal(&store, "new", id), None, "{id}");
        }
    }

    #[test]
    fn an_id_that_could_defeat_the_record_is_refused() {
        let dir = DataDir::new();
        let store = dir.store();
        let too_long = "a".repeat(MAX_SESSION_ID_LEN + 1);

        for id in [
            "./acp-1",
            "../x",
            "..",
            "a..b",
            "acp-1 ",
            " acp-1",
            "acp/1",
            "acp\\1",
            "acp\u{0}1",
            "acp-1\n",
            "acp\u{7f}1",
            "\u{e9}",
            "",
            too_long.as_str(),
        ] {
            let refused = refusal(&store, "new", id);
            assert_eq!(refused.as_deref(), Some("bad_request"), "{id:?}");
        }
    }

    #[test]
    fn a_saved_once_private_session_is_refused_without_any_record() {
        let dir = DataDir::new();
        let store = store_with_old_session(&dir);

        let reopened = refusal(&store, "old", "acp-other");
        let imported = refusal(&store, "new", "ACP-old");

        assert_eq!(reopened.as_deref(), Some("private_session"));
        assert_eq!(imported.as_deref(), Some("private_session"));
        assert!(refuse_private_session(&store, "old").is_err());
        assert!(refuse_private_session(&store, "new").is_ok());
    }

    #[test]
    fn a_missing_or_malformed_record_names_no_session() {
        assert!(recorded_ids(&DataDir::new().0).is_empty());
        for raw in ["", "not json", "[]", "5", r#"{"privateSessions":"acp-1"}"#] {
            assert!(
                recorded_ids(&DataDir::recording(raw).0).is_empty(),
                "{raw:?}"
            );
        }
        let mixed = DataDir::recording(r#"{"privateSessions":[5,null,"ACP-1"],"topup":{}}"#);
        assert_eq!(recorded_ids(&mixed.0), HashSet::from(["acp-1".to_string()]));
    }

    #[test]
    fn the_record_is_only_read() {
        let raw = r#"{"privateSessions":["acp-1"],"deviceSeen":true}"#;
        let dir = DataDir::recording(raw);
        let store = dir.store();

        let _ = refusal(&store, "new", "acp-1");
        without_private(listed(&["acp-1"]), &store).expect("listed");

        assert_eq!(std::fs::read_to_string(dir.record()).expect("read"), raw);
    }

    #[test]
    fn a_listing_leaves_out_the_private_sessions_and_keeps_the_rest() {
        let dir = DataDir::recording(r#"{"privateSessions":["acp-1"]}"#);
        let store = store_with_old_session(&dir);

        let shown =
            without_private(listed(&["a", "ACP-1", "acp-old", "b"]), &store).expect("listed");

        assert_eq!(shown, listed(&["a", "b"]));
    }
}
