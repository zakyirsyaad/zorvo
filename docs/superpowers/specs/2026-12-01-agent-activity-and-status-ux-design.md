# Agent Activity & Status UX (Phase 1)

Date: 2026-12-01
Status: Ready for user approval (builder check completed)
Scope: Phase 1 of 3 (Agent Activity & Status UX). Streaming/rendering performance (Phase 2) and Rust ACP process pre-warming / connection pooling (Phase 3) are separate specs that follow in sequence.

## Intent & Why

Across every ACP agent in Zorvo (OpenCode, Qwen Code, Claude Code, Codex, Google Antigravity), users currently cannot reliably tell what an agent is doing:

1. **Invisible background / unsolicited turns.** When an agent starts a background shell command or subagent, ends its `session/prompt` turn (`TurnEnded`), and later wakes up autonomously to stream `session/update` notifications (running tools and writing a follow-up reply with no new user message), Zorvo keeps `isBusy = false`. The chat shows no working indicator, the sidebar `Working` tab is empty, the composer shows Send instead of Stop, `ToolsPart` receives `isTurnOver = true` and collapses live `running` tools as if finished, the reply is left with `isComplete: undefined`, and `useUnreadMarks` never fires when the work finishes.
2. **Opaque startup & checkpoint delay.** During a new or resumed session's cold start (`spawn` → `initialize` → `session/new` → `applyChanges`, typically 1.5–7.4s), the chat only displays `<Agent> is working` — indistinguishable from waiting on the model. On follow-up messages inside a git repository, `createTurnCheckpoint` (up to 4s budget) runs *before* `acp.prompt()` sets `isBusy = true`, leaving a silent UI gap; on new sessions it runs sequentially *after* `acp.start()` and `applyChanges()` instead of in parallel.
3. **Hidden background tasks after `end_turn`.** Once a turn ends while a background shell process or background subagent is still running (e.g. a long `cargo test` or dev server), there is no live status line in the chat and no visibility in the sidebar `Working` tab — users only notice if they open the Inspector's `Tasks` tab or `Environment > Running`.
4. **False-alarm warning tone in `AgentStallNotice`.** After 3 minutes of silence (common for reasoning models at high context usage or during compaction), Zorvo renders the yellow `status-attention` warning icon with *"It may be stuck."*, visually identical to repeated API failures. In addition, `activityKeyOf` in `src/lib/agent-stall.ts` ignores subagent progress (`tool.steps` and `tool.thinking`), causing silence timers to fire even while a subagent is actively streaming steps.

## Goals, Non-Goals, and Anti-Goals

### Goals
- Work identically across **all** ACP agents (no agent-specific hacks required for core turn tracking).
- Make every active phase visually unmistakable: starting the agent, preparing/working on a prompt, working autonomously on a background turn, or idle with background tasks running.
- Include sessions with active background tasks (including dev servers with listening ports, as explicitly chosen by the user) in both a quiet clickable chat status line and the sidebar `Working` tab.
- Keep `AgentStallNotice` calm and informational for normal silence, reserving warning styling (`status-attention`) strictly for real errors (`failures >= 2`) or ignored `Stop` requests (`isStopIgnored`).
- Fix `createTurnCheckpoint` latency & UI gap (parallel with `acp.start()` on launch; immediate working status on follow-up turns).

### Non-Goals
- Streaming / rendering optimizations (`flushSync`, `useAgentWork`, `useBackgroundTasks`, incremental Markdown, `content-visibility`, `AppStore` cache) — covered in Phase 2.
- Rust ACP process pre-warming / connection pooling — covered in Phase 3.
- Capturing raw stdout from agent-spawned OS child processes in `ShellTaskPanel` (ACP boundary; agents report command output through `tool_call_update`).
- Changes to `src-tauri/` (Phase 1 is entirely in `src/`).

### Anti-Goals
- **Never lock the composer or queue messages** when a session only has `background-tasks` running (e.g. a dev server or background `cargo test` after `end_turn`). The user must still be able to send normal messages.
- **Never trigger `AgentStallNotice`** during `background-tasks`, `starting`, or `preparing`.
- **Never hide an unread finished turn** behind a persistent `background-tasks` status (`Needs you` and unread badge must still work when a turn finishes while a dev server stays running).
- **Never flicker `background-turn` to idle** during a 20–40s silent reasoning pause between tool calls.
- **Never use raw Tailwind colors** or violate `docs/design-system/README.md` (`design-tokens.test.ts` and `theme-contrast.test.ts` must pass).

## Constraints

- **ACP protocol:** Unsolicited background turns emit `session/update` notifications (`tool_call`, `tool_call_update`, `agent_thought_chunk`, `agent_message_chunk`, `plan`, `usage_update`) without a surrounding `session/prompt` request/response, so no `TurnEnded` event arrives when they finish.
- **Design system (`docs/design-system/README.md`):**
  - Status colors (`status-running`, `status-attention`, `status-unread`) only for state, never decoration. `status-attention` means the agent needs the user (or a real failure/stuck stop); quiet silence uses `fg-muted`.
  - Sentence case, short declarative copy, no exclamation marks or emoji, name the agent.
  - Reuse existing primitives (`Button`, `ZorvoSymbol`, `Lucide` icons at `size-icon`, tokens from `src/styles/globals.css`).
- **Existing behavior to preserve:**
  - `session/load` replay updates (`replayingRef.current.has(sessionId)`) must NEVER activate `background-turn`.
  - Stopped/deleted sessions (`stoppedRef`) must ignore late updates.
  - Popout windows (`usePopoutHost`) read `isBusy` from `App.tsx` and should remain consistent with active turns (never locked by `background-tasks`).
  - Delegated workers and queued messages (`useQueuedMessages`, `useDelegation`) must continue to operate on active turns (`isTurnActive`), not `background-tasks`.

## Approaches Considered

### Approach 1: Overload `isBusy` + short (8–10s) idle timer in `useAcpEngine`
Put `starting`, `prompting`, `backgroundWorking`, and `backgroundTasks` into the existing `isSessionBusy` boolean, ending `backgroundWorking` after 8–10s of silence.
- **Rejected because:**
  1. Overloading `isSessionBusy` with `background-tasks` locks `ComposerDock` into Stop/Queue mode, fires `AgentStallNotice`, and suppresses `useUnreadMarks` whenever a dev server or background test runs.
  2. An 8–10s idle timer flickers on reasoning models (which routinely pause 20–40s silently between tool calls), causing premature `closeTurn` and false unread notifications.

### Approach 2: Passive UI-only derivation in `ChatCanvas` and `Sidebar`
Leave `useAcpSessions` and `useAcpEngine` unchanged; inspect `!lastMessage.isComplete`, running tools, and `background_processes` directly in UI components.
- **Rejected because:** Out of sync with composer `Stop`, `useQueuedMessages`, and `useUnreadMarks`; unsolicited messages with `isComplete: undefined` would stay stuck looking active forever after finishing.

### Approach 3: Typed `SessionPhase` State Machine (`src/lib/session-activity.ts`) — **Selected**
Model explicit per-session phases in a pure, deterministic module (`src/lib/session-activity.ts`), cleanly separating **active turns** (`starting | preparing | prompting | background-turn`) from **post-turn background tasks** (`background-tasks`) and **idle** (`idle`), with a multi-signal two-tier settle policy for `background-turn`.
- **Why selected:** Zero conflict between `Working` sidebar visibility for background tasks and normal composer/unread/stall behavior; no 8s flicker on slow reasoning models; cleanly unit-testable with fake timers; uniform across all ACP agents.

## Detailed Design

### 1. Pure Session Activity Model (`src/lib/session-activity.ts`)

Define the explicit session phase union and pure derivation helpers:

```ts
export type SessionPhase =
  | 'starting'
  | 'preparing'
  | 'prompting'
  | 'background-turn'
  | 'background-tasks'
  | 'idle';
```

- **`isTurnActivePhase(phase)`**: `true` for `'starting' | 'preparing' | 'prompting' | 'background-turn'`.
  - Drives `isSessionBusy` across `App.tsx` (Composer Stop/Queue, `ChatCanvas` `isWorking`/`isTurnOpen`, `useUnreadMarks`, `useQueuedMessages`, `useDelegation`, `usePopoutHost`).
- **`isWorkingInSidebar(phase)`**: `true` for `isTurnActivePhase(phase) || phase === 'background-tasks'`.
  - Drives sidebar `Working` filter tab, `filterCounts.working`, `folderSummary`, and `SessionRow` running indicator.
- **`sessionPhaseOf(inputs)`** (strict precedence):
  1. `isStarting || isRestarting` → `'starting'`
  2. `isPreparing` → `'preparing'`
  3. `isPrompting` → `'prompting'`
  4. `isBackgroundTurn` → `'background-turn'`
  5. `hasBackgroundTasks` → `'background-tasks'`
  6. else → `'idle'`
- **`isBackgroundTurnStartUpdate(update)`**: returns `true` for `session/update` payloads that can **start** a new `background-turn` when a session is not already in a turn:
  - `tool_call`, `plan`
  - `agent_message_chunk` or `agent_thought_chunk` with non-empty text (`content.type === 'text' && content.text.length > 0`)
  - Returns `false` for `tool_call_update` (handled separately below), metadata-only updates (`available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`), and empty text chunks.
- **`isLiveWorkUpdate(update)`**: `isBackgroundTurnStartUpdate(update)` or `update.sessionUpdate === 'tool_call_update'`. Used to refresh/hold an *already active* `background-turn`.

### 2. Startup Phase & Parallel / Immediate Checkpoints (`useAcpEngine.ts`, `ReplyExtras.tsx`)

- **Startup label:**
  - `useAcpEngine` already exposes `isStarting(sessionId)`.
  - Pass `isStarting` (or `phase`) to `ChatCanvas` → `WorkingIndicator`.
  - While `phase === 'starting'`, `WorkingIndicator` renders **`Starting ${agentName}…`** (with the same `ZorvoSymbol` working animation and elapsed timer) instead of `${agentName} is working`.
  - Once `acp.start` and `applyChanges` finish and `prompt()` dispatches, `starting` clears and `WorkingIndicator` transitions smoothly to **`${agentName} is working`**.
- **Follow-up `preparing` state (fixing the up-to-4s silent gap):**
  - Track `preparing: ReadonlySet<string>` in React state (not just the `awaitingCheckpoint` ref) in `useAcpEngine`.
  - Set `preparing` immediately before `await createTurnCheckpoint(cwd)` and clear it in `finally` (after `acp.prompt` has synchronously called `setBusy(sessionId, true)`, so there is never a frame where both are false).
  - Because `'preparing'` is an active turn phase, `WorkingIndicator` (`${agentName} is working`) and the composer `Stop` button appear on frame 0 — even on large git repositories.
- **Parallel checkpoint on new/resumed session launch:**
  - In `useAcpEngine.ts::launch()`, when `message && !message.checkpoint && session.cwd`, kick off `const checkpointPromise = createTurnCheckpoint(session.cwd)` **concurrently** with `open()` (`acp.start` / `acp.reopen`) and `applyChanges()`.
  - Pass the pre-started `checkpointPromise` into `prompt()` so `prompt()` awaits the already-running (usually already-resolved) promise instead of starting a fresh sequential `createTurnCheckpoint` after boot finishes.
  - If `launch` fails, is stopped, or is superseded before `prompt()`, discard the resolved checkpoint cleanly.

### 3. Unsolicited / Background Turns (`useAcpEngine.ts`, `ChatCanvas.tsx`)

- **Activation & `tool_call_update` guard (builder call, protects Anti-Goal #1):**
  - Inside `useAcpEngine`'s `onUpdate(sessionId, update)` handler:
    - Ignore if `replayingRef.current.has(sessionId)` or `isStopped(sessionId)` or `isStarting(sessionId)` or `acp.isBusy(sessionId)` (already in a normal `prompting` turn).
    - **Starting a new `background-turn`:** Only `isBackgroundTurnStartUpdate(update)` (`tool_call`, non-empty `agent_message_chunk` / `agent_thought_chunk`, `plan`) starts a new `background-turn`. A `tool_call_update` targeting a tool inside an already-completed message (`isComplete: true`, e.g., periodic stdout from a background shell launched in an earlier finished turn) updates that tool in place **without** activating `background-turn` — so background shell output never locks the composer or fires phantom unread notifications.
    - **Refreshing an already-active `background-turn`:** When `sessionId` is already in `background-turn`, any `isLiveWorkUpdate(update)` (including `tool_call_update` for tools in open replies) resets/re-evaluates the settle timer.
    - When activated, record `sessionId` in `backgroundTurns` (React state + ref + `backgroundTurnSince` timestamp) and add to `unsettledTurn` so `isTurnUnderWay` stays accurate.
- **Completion (Multi-Signal Two-Tier Settle — no 8s flicker):**
  - Maintain one settle timer per `sessionId` in `backgroundTurns`:
  - **Hold (never settle while true):**
    - Any tool in an open reply (`runningTurnReplyIndexes`) has `status === 'running'`, OR
    - `isAwaitingUser(messages)` is `true` (pending permission or elicitation card).
    - Whenever an update arrives and Hold is true, clear any pending settle timer.
  - **Fast settle (`USAGE_SETTLE_MS = 1_500` ms):**
    - When `usage_update` arrives for a session in `background-turn` and Hold is false → schedule settle in 1.5s (reset if another live work update arrives).
  - **Two-tier idle settle (for agents that do not emit `usage_update`):**
    - When a live update arrives and Hold is false:
      - If the open reply already has streamed assistant text (`reply.content.trim().length > 0`) and the latest update is `agent_message_chunk` → schedule settle in **`TEXT_IDLE_SETTLE_MS = 5_000` ms**.
      - Otherwise (e.g. a tool just completed and the model may be thinking silently before the next tool call or final answer) → schedule settle in **`TOOL_IDLE_SETTLE_MS = 45_000` ms**.
- **Composer, `Stop`, and termination behavior (builder calls):**
  - **Composer during `background-turn`:** Because `background-turn` is an active turn phase (`isTurnActivePhase`), the composer stays in Queue mode (`Queue message` + `Send now` / `Stop`), preventing concurrent `session/prompt` interleaving while the agent is actively running tools. Clicking `Send now` (or any direct `prompt()` call) cancels/clears `background-turn` before entering `preparing` → `prompting`.
  - **Clicking `Stop` during `background-turn`:** Sends `session/cancel` to the agent, records `stopAskedAt` (so if the agent ignores `session/cancel` and keeps streaming past `STOP_IGNORED_MS` = 10s, `AgentStallNotice` offers `End agent` just like a normal turn), and arms a short post-cancel settle (`CANCEL_SETTLE_MS = 1_500` ms, reset if live updates continue arriving). Once quiet for 1.5s, settles with `how: 'cancelled'`.
  - **Agent exits (`onExit`) or user triggers `End agent`:** Clears `background-turn` immediately without firing `'finished'`.
- **Settle action (`settleBackgroundTurn(sessionId, how: 'finished' | 'cancelled')`):**
  - Clears timer, removes from `backgroundTurns` and `unsettledTurn`, calls `forgetStopAsked(sessionId)`.
  - Calls `updateNow(sessionId, (prev) => closeTurn(prev, Date.now(), how === 'cancelled' ? 'cancelled' : 'end_turn'))` and `saveSoon?.(sessionId)`.
  - Only calls `onAttention?.(sessionId, 'finished')` when `how === 'finished'` (never on `'cancelled'`).
  - Fires `onTurnSettled?.(sessionId, { how, isBackgroundTurn: true })`:
    - `useQueuedMessages` reacts normally (auto-sends queued messages on `'finished'`, holds on `'cancelled'` / honors `Send now`).
    - `useDelegation` drains owed coordinator reports via `reports.recheck(sessionId)` but **does not** overwrite an already-reported worker's `delegatedFrom.lastTurn` on `isBackgroundTurn: true` (preventing duplicate unsolicited worker reports).
  - Because `isSessionBusy` transitions `true → false`, `useUnreadMarks` automatically marks the session unread when another session is open.
- **`ChatCanvas` `runningTurnStartsAt` fix for unsolicited turns:**
  - Previously `runningTurnStartsAt = isTurnOpen ? lastUserIndex + 1 : visibleMessages.length`, which would wrongly treat an *earlier* completed agent reply (`isComplete: true`) as still open if a second unsolicited reply appeared after it with no user message in between.
  - Update `runningTurnStartsAt` when `isTurnOpen` to start at the first agent message after `lastUserIndex` whose `isComplete !== true` (falling back to `visibleMessages.length` if all existing agent messages are already `isComplete: true` while waiting for the first chunk of a new reply). Completed replies keep their action bar and collapsed tools; only the live open reply stays active and shows `still running`.

### 4. Background Tasks Status in Chat & Sidebar (`ChatCanvas.tsx`, `Sidebar.tsx`, `sidebar-status.ts`, `useAgentTasks.ts`)

- **What counts as a session's active background tasks (`hasBackgroundTasks`):**
  - Any live `shell` task in `backgroundTasks.tasks` for `sessionId` (which already excludes startup MCP helpers and `opencode-pty daemon` via `src-tauri/src/background_processes.rs`), **OR**
  - Any working background subagent reported by `useAgentTasks` for `sessionId` (`isWorkingTask(task)`).
  - Per user's explicit choice, shell processes with listening ports (such as dev servers) **are included**.
- **Multi-session Qwen `useAgentTasks` polling (builder call):**
  - Extend `useAgentTasks` so it tracks live eligible Qwen Code sessions (`canAskAgentTasks`: `agentId === 'qwen-code' && isRunning && launched > 0`) in a `Record<sessionId, AgentTasks>` map rather than dropping data when switching away from the active session. Only sessions that actually launched an agent are polled (using the existing `POLL_MS` / `QUIET_POLL_MS` / `MAX_FAILURES` backoff), keeping the sidebar `Working` tab accurate for Qwen background subagents even when another session is open.
- **In Chat (`BackgroundTasksLine` in `src/components/chat/ReplyExtras.tsx` or `BackgroundTasksLine.tsx`):**
  - Rendered inside `ChatCanvas` under messages **only when `!isTurnOpen && backgroundTaskCount > 0`** (when an active turn is running, `WorkingIndicator` owns that slot so the chat never double-stacks indicators).
  - Calm, quiet monochrome design matching `WorkingIndicator` and Zorvo tokens:
    - Pulsing `status-running` dot (`size-2 rounded-full bg-status-running`), concise count text (`"1 background task running"` / `"2 background tasks running"`), and a quiet ghost/text button **`View`** (`focus-ring`).
  - **`View` button target (builder call):**
    - When the session has live `shell` task(s) in `sessionShellTasks`: calls `openTask(sessionId, { kind: 'shell', taskId: newestShellTask.id })`, which populates `taskTabs` and calls `inspector.show('tasks')` (so the `Tasks` tab is guaranteed to exist and display the live task immediately).
    - When the session only has working Qwen `agentTasks` (which have no `TaskTab` representation and live in `OverviewCard`'s `Running` section): uncollapses/opens `OverviewCard` (`overviewCollapse.expand(sessionId)` / `setOverviewFloating(true)` on narrow sheets) so the user immediately sees the live background agent rows.
  - Keep `BackgroundAgentsNotice` (the existing Qwen 5-minute quiet subagent warning) working below it when triggered.
- **In Sidebar (`src/lib/sidebar-status.ts`, `SessionRow.tsx`, `Sidebar.tsx`, `FolderGroup.tsx`):**
  - Extend `statusOf(isWaiting, isBusy, hasUnread, options?: { isStarting?: boolean; hasBackgroundTasks?: boolean })`:
    - Priority order:
      1. `isWaiting` → `{ tone: "attention", label: "Waiting for you", pulse: false }`
      2. `isBusy` → `{ tone: "running", label: options?.isStarting ? "Starting" : "Working", pulse: true }`
      3. `hasUnread` → `{ tone: "unread", label: "Finished, unread", pulse: false }`
      4. `options?.hasBackgroundTasks` → `{ tone: "running", label: "Running", pulse: true }`
      5. else → `null`
    - Rationale: an unread finished turn is never masked by a long-running dev server; once read, the row clearly shows the green pulsing dot + `Running`.
  - Extend `matchesFilter`, `filterCounts`, and `folderSummary` with optional `hasBackgroundTasks?: IsTrue` (default `() => false` so all existing callers/tests stay backward-compatible):
    - `Working` tab filter and count include `isBusy(id) || hasBackgroundTasks(id)`.
    - `Needs you` filter remains `isWaiting(id) || (Boolean(session.hasUnread) && !isBusy(id))` (unaffected by `background-tasks`).
    - `SessionRow` hover Stop button continues to appear only when `isBusy` (active agent turn), not for `background-tasks` (which have per-process Stop in the `Tasks` tab, avoiding accidental kill of the whole agent process).

### 5. Calm `AgentStallNotice` & Subagent Activity Detection (`src/lib/agent-stall.ts`, `AgentStallNotice.tsx`)

- **Distinguish warning vs quiet notice (`StallNoticeTone = 'warning' | 'quiet'`):**
  - `StallNoticeParts` gains `tone: 'warning' | 'quiet'`:
    - `failures && failures.count >= STALL_MIN_FAILURES` → `tone: 'warning'` (unchanged wording, `text-status-attention` Clock icon).
    - `isStopIgnored` → `tone: 'warning'` (unchanged wording, `text-status-attention` Clock icon).
    - `runningTool !== undefined && silentForMs >= STALL_TOOL_SILENCE_MS` (5 min) → `tone: 'quiet'`:
      - `title`: `` `${agentName} has been running one tool for ${minutesText(silentForMs)}.` ``
      - `body`: `` `${runningTool}.` `` (drops `"It may be stuck."`)
    - `silentForMs >= STALL_SILENCE_MS` (3 min) → `tone: 'quiet'`:
      - `title`: `` `No update from ${agentName} for ${minutesText(silentForMs)}.` ``
      - `body`: `'Still working. You can wait or stop.'` (drops `"It may be stuck."`)
  - In `AgentStallNotice.tsx`:
    - Icon color: `tone === 'warning' ? 'text-status-attention' : 'text-fg-muted'`.
    - Suppress quiet silence notices while `isStarting` is `true` (still allow `failures` and `isStopIgnored` if applicable).
    - `Stop` button remains available on both `warning` and `quiet` notices so users can always cancel if they want.
- **Fix `activityKeyOf(messages)` blindspot (`src/lib/agent-stall.ts`):**
  - Include subagent step activity for every tool in `lastAgentMessage(messages)`:
    - `tool.thinking?.length ?? 0`
    - `tool.steps?.length ?? 0` plus text lengths / tool ids inside `tool.steps`
    - Status and detail counts of child tools (`parentId !== undefined`)
  - Do not suppress quiet silence based on unrelated dev-server PIDs; only reset on actual message/tool/subagent updates.

## What Is Left to the Builder

- Exact file split (whether `BackgroundTasksLine` lives in `ReplyExtras.tsx` or its own `src/components/chat/BackgroundTasksLine.tsx`).
- Exact Tailwind spacing/layout classes within `docs/design-system/tokens.json` and `src/styles/globals.css` (ensuring `design-tokens.test.ts` and `theme-contrast.test.ts` pass).
- Updating existing `AgentStallNotice` / `agent-stall` tests to match the new calm wording and `tone` field, and adding comprehensive unit + integration tests for `session-activity.ts`, parallel checkpointing, unsolicited `background-turn` activation/two-tier settle, `ChatCanvas` `runningTurnStartsAt`, `BackgroundTasksLine`, and `sidebar-status.ts`.
