use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;
use zorvo_lib::acp::manager::AcpManager;
use zorvo_lib::acp::pool::{TOOLS_SCOPE_AGENT_TOOLS, TOOLS_SCOPE_NONE};

use crate::common::fake_agent_with;

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new() -> Self {
        let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("zorvo-acp-pool-test-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("scratch dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call_log_lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

fn new_manager() -> AcpManager {
    AcpManager::new(Box::new(|_| {}))
}

#[test]
fn two_poolable_sessions_share_one_live_connection_and_park_on_stop() {
    let dir = ScratchDir::new();
    let cwd = dir.path().to_str().unwrap();
    let log = dir.path().join("calls.log");
    let launch = fake_agent_with(&[("FAKE_ACP_CALL_LOG", log.to_str().unwrap())]);

    let manager = new_manager();
    let pids: Arc<Mutex<Vec<(String, u32)>>> = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&pids);
    manager.set_process_listener(Arc::new(move |id, pid| {
        recorded.lock().unwrap().push((id.to_string(), pid));
    }));

    manager
        .start_with_pool(
            "s-1",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-1");
    manager
        .start_with_pool(
            "s-2",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-2");

    // Both sessions ran on the exact same live process: 1 initialize, 2 session/new.
    let calls = call_log_lines(&log);
    assert_eq!(
        calls.iter().filter(|m| m.as_str() == "initialize").count(),
        1
    );
    assert_eq!(
        calls.iter().filter(|m| m.as_str() == "session/new").count(),
        2
    );
    let seen = pids.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].1, seen[1].1);

    // Stopping both parks the connection in the warm idle pool instead of killing it.
    manager.stop("s-1");
    manager.stop("s-2");

    // Starting a third session claims the parked warm connection with zero extra initialize.
    manager
        .start_with_pool(
            "s-3",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-3");
    let calls_after = call_log_lines(&log);
    assert_eq!(
        calls_after
            .iter()
            .filter(|m| m.as_str() == "initialize")
            .count(),
        1
    );
    assert_eq!(
        calls_after
            .iter()
            .filter(|m| m.as_str() == "session/new")
            .count(),
        3
    );

    manager.stop_all();
}

#[test]
fn different_tools_scope_or_non_poolable_sessions_never_share_a_process() {
    let dir = ScratchDir::new();
    let cwd = dir.path().to_str().unwrap();
    let log = dir.path().join("calls.log");
    let launch = fake_agent_with(&[("FAKE_ACP_CALL_LOG", log.to_str().unwrap())]);

    let manager = new_manager();
    manager
        .start_with_pool(
            "s-tools",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-tools");
    manager
        .start_with_pool("s-none", cwd, &launch, json!([]), Some(TOOLS_SCOPE_NONE))
        .expect("start s-none");
    manager
        .start_with_pool("s-worker", cwd, &launch, json!([]), None)
        .expect("start s-worker");

    let calls = call_log_lines(&log);
    assert_eq!(
        calls.iter().filter(|m| m.as_str() == "initialize").count(),
        3
    );

    manager.stop_all();
}

#[test]
fn prewarm_runs_initialize_only_and_is_claimed_by_first_start() {
    let dir = ScratchDir::new();
    let cwd = dir.path().to_str().unwrap();
    let log = dir.path().join("calls.log");
    let launch = fake_agent_with(&[("FAKE_ACP_CALL_LOG", log.to_str().unwrap())]);

    let manager = new_manager();
    manager
        .prewarm(cwd, &launch, TOOLS_SCOPE_AGENT_TOOLS)
        .expect("prewarm");

    // Pre-warm MUST run initialize only and NEVER open a throwaway session/new.
    let before = call_log_lines(&log);
    assert_eq!(before, vec!["initialize"]);

    // Subsequent start claims the pre-warmed process without another initialize.
    manager
        .start_with_pool(
            "s-1",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-1");
    let after = call_log_lines(&log);
    assert_eq!(
        after.iter().filter(|m| m.as_str() == "initialize").count(),
        1
    );
    assert_eq!(
        after.iter().filter(|m| m.as_str() == "session/new").count(),
        1
    );

    manager.stop_all();
}

#[test]
fn evict_program_and_is_running_under_clear_idle_pooled_connections() {
    let dir = ScratchDir::new();
    let cwd = dir.path().to_str().unwrap();
    let log = dir.path().join("calls.log");
    let launch = fake_agent_with(&[("FAKE_ACP_CALL_LOG", log.to_str().unwrap())]);

    let manager = new_manager();
    manager
        .prewarm(cwd, &launch, TOOLS_SCOPE_AGENT_TOOLS)
        .expect("prewarm");

    // Evicting by program forces the next start to spawn a fresh process.
    manager.evict_program(&launch.program);
    manager
        .start_with_pool(
            "s-1",
            cwd,
            &launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
        .expect("start s-1");
    let calls = call_log_lines(&log);
    assert_eq!(
        calls.iter().filter(|m| m.as_str() == "initialize").count(),
        2
    );

    // Park s-1, then verify is_running_under evicts the parked connection and reports false.
    manager.stop("s-1");
    let program_dir = Path::new(&launch.program)
        .parent()
        .unwrap_or(Path::new("/"));
    assert!(!manager.is_running_under(program_dir));

    manager.stop_all();
}
