# ACP Connection Pooling & Draft Pre-warming (Phase 3)

Date: 2026-12-02
Status: Ready for user approval (builder check completed)
Scope: Phase 3 of 3 (Rust ACP backend in `src-tauri/src/acp/`, plus minimal draft pre-warm trigger in `src/`).

## Intent & Why

In Zorvo today, every new session (`acp_start_session`) and every resumed session (`acp_reopen_session`) spawns a brand-new ACP agent process, runs `initialize`, and runs `session/new` #1 before sending the first prompt. Direct benchmarks on this machine show:

| Agent | Cold start (`spawn + init + session/new #1`) | `session/new #2` on a warm process |
|---|---:|---:|
| OpenCode 2.4.3 | 1,800–7,400 ms | **35 ms** |
| Google Antigravity (`agy acp`) | 4,252 ms | **14 ms** |
| Qwen Code 0.29.1 | 1,633 ms | **502 ms** |

Because 80% of cold-start latency in OpenCode and Antigravity happens during `session/new #1` (plugin loading, skill scanning, MCP server startup), while `session/new #2` on an already-warm process takes 14–35 ms, reusing warm ACP connections cuts new-session startup by 50×–300× without ever opening a throwaway session or triggering unwanted session hooks.

## Goals, Non-Goals, and Anti-Goals

### Goals
- Reuse an existing warm `AcpConnection` (either a live shared connection or an idle pooled connection) for any new or reopened non-private, MCP-path session matching `(cwd, program, args, env_hash)`.
- Keep recently closed warm connections alive in a bounded **Warm Idle Pool** (TTL 5 minutes, max 3 idle connections) so reopening or starting a new session after closing one is near-instant.
- Pre-warm the active new-session draft with `spawn + initialize` only (no `session/new`) when no live or idle connection already exists for `(profile_id, cwd)`, saving 0.5–1.4s on the very first session in a folder.
- Automatically fall back once to spawning a fresh process if a reused/pooled connection fails with a transport error (`OpenError::Transport`).
- Never block agent uninstall/update (`is_running_under`) or leave orphan processes on `stop_all` / app exit.

### Non-Goals
- Pooling or sharing `Zorvo Private` sessions (they carry a per-session NEAR AI loopback proxy token in `env` and must remain strictly isolated).
- Pooling or sharing `ToolsPath::Command` agents (`pi-acp`, which carries a per-session `ZORVO_MCP_TOKEN` in `env`).
- Pre-opening throwaway `session/new` calls before the user sends a message (explicitly forbidden: triggers user session hooks and creates empty history entries).
- Changing how `fork` works (it already shares its source's connection via `by_acp_id`).

### Anti-Goals
- **Zero empty sessions / zero unwanted session hooks:** Pre-warming runs `initialize` ONLY, never `session/new`.
- **Zero stale-credential / stale-version reuse:** Any change to `program`, `args`, `cwd`, or `env` (including `refresh_login_env` or agent version updates) produces a different `PoolKey` and spawns a fresh process.
- **Zero secret leaks in `PoolKey`:** `env` is hashed with a keyed/non-reversible hash (`u64` / SHA-256) and never logged or serialized.
- **Zero uninstall/update deadlocks:** Idle/prewarmed connections under a target directory are evicted and killed when `is_running_under(dir)` checks that directory (only live sessions block removal/cleanup).

## Approaches Considered

### Option 1: Isolated Only (Draft `initialize` Pre-warm + Warm Idle Pool, no live sharing)
- Keeps 1-to-1 process isolation between live sessions, but opening a second session in the same folder while the first session is still running still pays the full 1.4–6s `session/new #1` cold start.

### Option 2: Shared Warm Connection + Warm Idle Pool + Draft `initialize` Pre-warm — **Selected**
- Builds directly on `AcpManager`'s existing multi-session routing (`by_acp_id: HashMap<(u64, String), String>`, already used by `fork`):
  1. **Live shared connection lookup:** If a live, `poolable` session already runs on a connection with the exact same `PoolKey`, reuse that connection directly (`session/new` in 14–35 ms).
  2. **Warm Idle Pool lookup:** Otherwise, if an idle or pre-warmed connection with the same `PoolKey` exists in the pool, claim it.
  3. **Cold spawn fallback:** Otherwise spawn a new `AcpConnection` and run `initialize`.
- **Accepted trade-offs (confirmed with user):**
  - Emergency `End agent` (after `Stop` is ignored for 10s) kills the shared process and ends every session on it, matching existing `fork` behavior (each session can be resumed normally).
  - `background_processes.rs` maps OS child processes by agent PID, so shared sessions share PID attribution, matching existing `fork` behavior.

## Detailed Design

### 1. `PoolKey` & `AcpLaunch::poolable` (`src-tauri/src/acp/manager.rs`, `src-tauri/src/acp/pool.rs`)

- Add `pub poolable: bool` and `pub pool_tools_scope: u8` (or `PoolToolsScope`) to `AcpLaunch` (default `poolable: false`).
  - **Worker & tools-scope isolation (builder call):**
    - Delegated worker sessions (`worker_tools == Some(true)`) are **never** pooled or shared (`poolable = false`), keeping worker PIDs strictly isolated from coordinator/computer-use capabilities.
    - On `acp_start_session`, `acp_reopen_session`, and `acp_import_session`: set `poolable = !launch.private && !worker_tools.unwrap_or(false) && session_tools.path != Some(ToolsPath::Command)`.
    - Encode the tools scope (`has_mcp_tools: session_tools.path == Some(ToolsPath::Mcp)`, `agent_tools: session_tools.agent_tools`) into `PoolKey` so a session with tools enabled and one with tools disabled never share a process.
- Define `PoolKey` in a focused new module `src-tauri/src/acp/pool.rs`:
  ```rust
  #[derive(Debug, Clone, PartialEq, Eq, Hash)]
  pub struct PoolKey {
      pub cwd: PathBuf,
      pub program: String,
      pub args: Vec<String>,
      pub env_hash: [u8; 32], // SHA-256 of sorted (key, value) env pairs
      pub tools_scope: u8,    // distinguishes no-tools vs MCP tools vs agent_tools
  }
  ```
  - Canonicalize `cwd` (falling back to `PathBuf::from(cwd)` if canonicalization fails) so symlinks match consistently.
  - Hash sorted `(k, v)` pairs of `launch.env` using `sha2::Sha256` (already a crate dependency) with length-prefixed framing so two distinct env maps never collide.

### 2. Connection Metadata & Shared Live Reuse (`src-tauri/src/acp/manager.rs`)

- Store `init: Value` (the `initialize` JSON answer, containing `agentCapabilities` and `authMethods`) and `pool_key: Option<PoolKey>` on `SessionEntry`.
- Add `pool: IdlePool` inside `Routes` (same lock as `sessions`, avoiding lock-order deadlocks):
  - Holds up to `MAX_IDLE_CONNECTIONS = 3` idle warm connections (`IDLE_TTL = 300s`) and up to `MAX_PREWARM_CONNECTIONS = 1` draft pre-warmed connection (`PREWARM_TTL = 90s`).
  - Each `PooledConnection` holds `{ connection: Arc<AcpConnection>, connection_key: u64, key: PoolKey, init: Value, kind: PooledKind::WarmIdle | PooledKind::Prewarmed, parked_at: Instant }`.
- **Opening a session (`AcpManager::open`):**
  1. Validate `cwd` and compute `pool_key = launch.poolable.then(|| PoolKey::from_launch(cwd, launch))`.
  2. Look up a reusable `(connection, connection_key, init)` in order:
     - (a) **Live shared connection:** any existing `SessionEntry` in `routes.sessions` with `entry.pool_key == pool_key`.
     - (b) **Warm Idle / Pre-warmed pool:** remove matching entry from `routes.pool` (preferring `WarmIdle` over `Prewarmed`, skipping expired entries and killing them off-lock).
  3. If found:
     - Register `opening` route (`self.set_opening(connection_key, Some(app_session_id))`) and call `self.tell_process(app_session_id, connection.pid())` (required for `AgentTools` peer-PID verification).
     - Run `open_session(&connection, &init, connection_key)` directly (skipping `spawn` and `initialize`).
     - **Failure handling on reused connection (builder call):**
       - On `OpenError::Agent(msg)` carrying `AUTH_REQUIRED_PREFIX`: clean up `opening`/`replaying`/`elicitations`, **evict & kill** a claimed idle/prewarmed connection (never re-park a pre-sign-in process; leave a live shared connection untouched), and return `Err(msg)` without retrying.
       - On `OpenError::Transport(_)` **OR** any non-auth `OpenError::Agent(_)` (e.g. an agent that rejects a 2nd concurrent session or refuses `session/resume`/`session/load` for an `acp_session_id` already hosted on a `WarmIdle` process): clean up `opening`/`replaying`/`elicitations`, kill the connection only if it was from the pool (not a live shared connection) and failed with `Transport`, and **fall back once to cold spawn** transparently!
  4. If not found (or after fallback): run today's cold `spawn` + `initialize` + `open_session` path unchanged.
- **Concurrent `open()` calls on one shared connection (`routes.opening` & `elicitation_routes` — builder call):**
  - Change `routes.opening` from `HashMap<u64, String>` to `HashMap<u64, HashSet<String>>` so concurrent `open()` calls on a shared connection never clobber each other's `opening` guard.
  - In `elicitation_routes::session_for`, fall back to `routes.opening` for an unrouted `elicitation/create` **only when `opening` has exactly one session** for `connection_key`; cancel as ambiguous when `> 1`.

### 3. Parking on `detach()` & Cleanup (`src-tauri/src/acp/manager.rs`, `pool.rs`, `routing.rs`)

- **When the last session detaches (`AcpManager::detach`):**
  - If `entry.pool_key` is `Some(key)` AND the connection was **not** ended by `end_agent` / crash (process still alive: `connection.is_alive()`):
    - Park `(connection, connection_key, key, init, PooledKind::WarmIdle)` in `routes.pool` instead of returning it in `DetachedSession.connection` to be killed.
    - If `routes.pool` exceeds `MAX_IDLE_CONNECTIONS` (3), evict the oldest `WarmIdle` entry and return it in `DetachedSession.connection` so it is killed off-lock.
  - Otherwise (private, `pi-acp`, worker, dead connection, or explicit kill): return in `DetachedSession.connection` to be killed immediately as today.
- **Sign-in / account-switch invalidation (builder call):**
  - Add `AcpManager::evict_program(&self, program: &str)` which drains & kills all pooled/prewarmed connections matching `program` (off-lock).
  - Call `manager.evict_program(&launch.program)` in `acp_authenticate`, `acp_start_terminal_sign_in`, and `acp_start_agent_setup` so a newly signed-in retry never claims a stale pre-sign-in pooled process.
- **Process exit (`ConnectionEvent::Exited` in `routing.rs`):**
  - Also `routes.pool.remove_by_key(connection_key)` so a crashed/exited pooled process is purged immediately.
- **TTL expiration:**
  - Evict expired entries lazily on every `open`, `detach`, `prewarm`, and `is_running_under` call, PLUS spawn a single lightweight background reaper tick (every 30s, or on-demand while `routes.pool` is non-empty) that removes expired entries and kills them off-lock so idle processes never linger past 5 minutes when the app sits unused.
- **`stop_all()`:**
  - Drains and kills every live session AND every connection in `routes.pool`.
- **`is_running_under(dir)`:**
  - First drains & kills any `routes.pool` connections running under `dir` (off-lock), then checks only `routes.sessions` — so idle/prewarmed connections never block `remove_agent_install` or `installer::cleanup`.

### 4. Draft `initialize` Pre-warm (`acp_prewarm_agent` command + `src/hooks/useDraftPrewarm.ts`)

- Backend command: `#[tauri::command(async)] pub fn acp_prewarm_agent(manager, store, profile_id: String, cwd: String) -> Result<(), String>`:
  - Validates `cwd` via `launch_in_workspace` and checks `path_for(&profile_id) != ToolsPath::Command`.
  - Computes `PoolKey`; if `routes.sessions` or `routes.pool` already has an entry for `key`, returns `Ok(())` immediately (no-op).
  - Also skips if a prewarm for the same `key` is already in flight (`prewarming: HashSet<PoolKey>`).
  - Spawns `AcpConnection` + runs `initialize(&connection)` ONLY (**never** `session/new`).
  - Parks as `PooledKind::Prewarmed` (replacing & killing any previous `Prewarmed` entry so at most 1 draft pre-warm process exists at a time).
- Frontend hook: `src/hooks/useDraftPrewarm.ts` (called from `App.tsx`):
  - Active only on a single-agent, non-private, ready new-session draft (`!activeSession && !compare.isCompare && !isPrivateLaunch && draftAgent?.detected && !draftNeedsSignIn && shownFolderPath`).
  - Debounced `500ms` on `(draftAgent.id, shownFolderPath)` so rapid switching in the dropdown does not spawn wasted processes.
  - Best-effort fire-and-forget (`invoke('acp_prewarm_agent', ...).catch(() => {})`) — never surfaces errors or blocks Send.

### 5. Testing & Verification

- Rust unit & integration tests (using `fake_acp_agent.mjs`):
  - Two non-private sessions in the same `(profile, cwd)` reuse one `AcpConnection` (verified via `FAKE_ACP_CALL_LOG`: `initialize` called once, `session/new` called twice; `pid` identical).
  - Stopping the last session parks the connection in the idle pool; starting a new session reuses it (`initialize` still called once).
  - Private sessions and `poolable: false` (`pi-acp`) NEVER share or pool connections (`initialize` called per session, killed on stop).
  - Changing `env` or `cwd` produces a distinct `PoolKey` and spawns a fresh process.
  - Killing/crashing a pooled connection triggers transparent 1-time fallback to a fresh spawn on `start()`.
  - `is_running_under(dir)` evicts & kills idle/prewarmed connections under `dir` and returns `false` when no live session runs there.
  - `stop_all()` kills pooled & prewarmed connections.
  - `prewarm()` runs `initialize` ONLY (asserts zero `session/new` in `FAKE_ACP_CALL_LOG`), and subsequent `start()` claims it without a second `initialize`.
  - Concurrent `open()` calls on one shared connection do not clobber each other's `routes.opening` guard.
- Frontend unit test for `useDraftPrewarm` (500ms debounce, skips private/compare/unready drafts).
- Full Rust checks: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` + `pnpm lint` + touched Vitest tests.

## What Is Left to the Builder

- Exact reaper thread vs timer implementation for `IDLE_TTL` / `PREWARM_TTL` cleanup (must stop cleanly when `AcpManager` drops).
- Exact placement of `acp_prewarm_agent` in `src-tauri/src/lib.rs`'s `generate_handler!`.
- Updating `CHANGELOG.md` under `Unreleased`.
