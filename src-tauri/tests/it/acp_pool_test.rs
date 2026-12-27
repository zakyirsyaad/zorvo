use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};

use serde_json::json;
use zorvo_lib::acp::manager::{AcpEvent, AcpLaunch, AcpManager, StartedSession};
use zorvo_lib::acp::pool::{TOOLS_SCOPE_AGENT_TOOLS, TOOLS_SCOPE_NONE};

use crate::common::{eventually, fake_agent_with, is_alive, manager, wait_for, WAIT};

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

/// An agent that keeps `session/new` and `session/fork` waiting while a file exists.
struct HeldAgent {
    dir: ScratchDir,
    launch: AcpLaunch,
}

impl HeldAgent {
    fn new() -> Self {
        let dir = ScratchDir::new();
        let launch = fake_agent_with(&[
            (
                "FAKE_ACP_CALL_LOG",
                dir.path().join("calls.log").to_str().unwrap(),
            ),
            (
                "FAKE_ACP_HOLD_OPEN",
                dir.path().join("hold").to_str().unwrap(),
            ),
        ]);
        Self { dir, launch }
    }

    fn cwd(&self) -> &str {
        self.dir.path().to_str().unwrap()
    }

    fn start(&self, manager: &AcpManager, id: &str) -> Result<StartedSession, String> {
        manager.start_with_pool(
            id,
            self.cwd(),
            &self.launch,
            json!([]),
            Some(TOOLS_SCOPE_AGENT_TOOLS),
        )
    }

    /// How many times the agent was asked for `method`.
    fn calls(&self, method: &str) -> usize {
        call_log_lines(&self.dir.path().join("calls.log"))
            .iter()
            .filter(|called| *called == method)
            .count()
    }

    /// Runs `open` and stops `stopped` while the agent still holds `method`. The agent then
    /// answers, or refuses when `refusal` is not empty.
    fn stop_while_opening<T: Send>(
        &self,
        manager: &AcpManager,
        stopped: &str,
        method: &str,
        refusal: &str,
        open: impl FnOnce() -> T + Send,
    ) -> T {
        let hold = self.dir.path().join("hold");
        let before = self.calls(method);
        fs::write(&hold, refusal).unwrap();
        std::thread::scope(|scope| {
            let opening = scope.spawn(open);
            assert!(eventually(WAIT, || self.calls(method) > before));
            manager.stop(stopped);
            fs::remove_file(&hold).unwrap();
            opening.join().unwrap()
        })
    }
}

/// The turn a prompt to `id` runs ends as usual.
fn answers_a_prompt(manager: &AcpManager, events: &Receiver<AcpEvent>, id: &str) {
    manager.prompt(id, "hi", &[]).expect("prompt");
    let ended = wait_for(events, |event| {
        matches!(event, AcpEvent::TurnEnded { .. } | AcpEvent::Exited { .. })
    });
    assert!(
        matches!(&ended, AcpEvent::TurnEnded { session_id, stop_reason: Ok(_) } if session_id == id),
        "{ended:?}"
    );
}

#[test]
fn stopping_a_session_does_not_park_the_process_another_session_opens_on() {
    let agent = HeldAgent::new();
    let (manager, events) = manager();
    agent.start(&manager, "s-1").expect("start s-1");

    agent
        .stop_while_opening(&manager, "s-1", "session/new", "", || {
            agent.start(&manager, "s-2")
        })
        .expect("start s-2");

    // Whatever empties the pool must leave the process s-2 works in alone.
    manager.evict_program(&agent.launch.program);
    answers_a_prompt(&manager, &events, "s-2");
    manager.stop_all();
}

#[test]
fn a_process_whose_last_open_is_refused_after_its_session_stopped_is_ended() {
    let agent = HeldAgent::new();
    let manager = new_manager();
    agent.start(&manager, "s-1").expect("start s-1");
    let first = manager.root_pids()[0].1;

    // The refused session gets a process of its own.
    agent
        .stop_while_opening(&manager, "s-1", "session/new", "refuse", || {
            agent.start(&manager, "s-2")
        })
        .expect("start s-2");

    assert_ne!(manager.root_pids()[0].1, first);
    manager.evict_program(&agent.launch.program);
    assert!(eventually(WAIT, || !is_alive(first)));
    manager.stop_all();
}

#[test]
fn stopping_the_source_of_a_fork_keeps_the_process_until_the_fork_has_opened() {
    let agent = HeldAgent::new();
    let (manager, events) = manager();
    let start = |id: &str| {
        manager
            .start(id, agent.cwd(), &agent.launch, json!([]))
            .expect("start")
    };
    start("s-1");

    agent
        .stop_while_opening(&manager, "s-1", "session/fork", "", || {
            manager.fork("s-1", "s-fork", agent.cwd(), json!([]))
        })
        .expect("fork");
    answers_a_prompt(&manager, &events, "s-fork");
    manager.stop("s-fork");

    // A refused fork leaves nobody in the process.
    start("s-2");
    let pid = manager.root_pids()[0].1;
    agent
        .stop_while_opening(&manager, "s-2", "session/fork", "refuse", || {
            manager.fork("s-2", "s-refused", agent.cwd(), json!([]))
        })
        .expect_err("the agent refuses the fork");
    assert!(eventually(WAIT, || !is_alive(pid)));
    manager.stop_all();
}
