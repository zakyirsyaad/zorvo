# Agent Activity & Status UX (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every active agent phase (`starting`, `preparing`, `prompting`, `background-turn`, `background-tasks`, `idle`) accurate and unmistakable across all ACP agents in Zorvo's chat, composer, sidebar, and stall notice.

**Architecture:** Introduce a pure `SessionPhase` state machine in `src/lib/session-activity.ts` that cleanly separates active agent turns (`starting | preparing | prompting | background-turn`) from post-turn background tasks (`background-tasks`). Wire the active-turn lifecycle (including parallel launch checkpoints, immediate follow-up `preparing` state, and multi-signal two-tier `background-turn` settlement) in `useAcpEngine.ts`, extend `useAgentTasks.ts` to cache eligible live Qwen sessions for the sidebar, calm `AgentStallNotice`, and surface `Starting…`, `BackgroundTasksLine`, and sidebar `Running` / `Working` status without locking the composer on background processes.

**Tech Stack:** React 19, TypeScript (strict), Tailwind CSS 4 (design tokens in `src/styles/globals.css`), Vitest + React Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-01-agent-activity-and-status-ux-design.md`

## Global Constraints

- Scope is strictly `src/` (zero changes to `src-tauri/`).
- Never use raw Tailwind colors (`bg-neutral-800`, `text-white`, `bg-[#...]`); use semantic tokens from `src/styles/globals.css` (`design-tokens.test.ts` and `theme-contrast.test.ts` must pass).
- Follow `docs/design-system/README.md`: sentence case, short declarative copy, no exclamation marks or emoji, name the agent, `focus-ring` on every focusable control, Lucide icons at `size-icon`.
- `status-attention` is strictly for warnings/needs-you (`failures >= 2`, `isStopIgnored`, permission/elicitation); normal silence uses `fg-muted`.
- Never lock the composer or trigger `AgentStallNotice` for `background-tasks` alone; never hide `hasUnread` (`Needs you`) behind persistent `background-tasks`.
- Stage files by explicit path only (other sessions may share this checkout); run `pnpm lint` and touched Vitest files before committing.

## Review Focus

1. A post-`TurnEnded` `tool_call_update` targeting a tool inside an already-completed message (`isComplete: true`) must update the tool in place without activating `background-turn`, locking the composer, or firing a phantom unread mark (pinned in Task 3).
2. A 25-second silent reasoning pause between a completed tool call and the next tool call during an unsolicited `background-turn` must NOT prematurely settle or flicker the session to idle (pinned in Task 3).
3. Clicking `Stop` during a `background-turn` whose agent ignores `session/cancel` and keeps streaming past 10 seconds must keep the turn open and surface `End agent` instead of settling immediately (pinned in Task 3).
4. A session with `hasUnread: true` AND a persistent background dev server must still match `Needs you` and display `Finished, unread` on its sidebar row rather than being masked by `Running` (pinned in Task 6).
5. A running subagent actively updating `tool.steps` or `tool.thinking` while parent `tool.details` is unchanged must reset `AgentStallNotice`'s silence timer (pinned in Task 2).

---

### Task 1: Pure Session Activity State Machine

**Files:**
- Create: `src/lib/session-activity.ts`
- Test: `src/test/session-activity.test.ts`

**Interfaces:**
- Consumes: `ChatMessage` from `../types`, `runningTurnReplyIndexes` from `./acp-events`
- Produces:
  - `export type SessionPhase = 'starting' | 'preparing' | 'prompting' | 'background-turn' | 'background-tasks' | 'idle'`
  - `export interface SessionActivityInputs { isStarting: boolean; isRestarting?: boolean; isPreparing: boolean; isPrompting: boolean; isBackgroundTurn: boolean; hasBackgroundTasks: boolean }`
  - `export const USAGE_SETTLE_MS = 1_500`
  - `export const TEXT_IDLE_SETTLE_MS = 5_000`
  - `export const TOOL_IDLE_SETTLE_MS = 45_000`
  - `export const CANCEL_SETTLE_MS = 1_500`
  - `export function isTurnActivePhase(phase: SessionPhase): boolean`
  - `export function isWorkingInSidebar(phase: SessionPhase): boolean`
  - `export function sessionPhaseOf(inputs: SessionActivityInputs): SessionPhase`
  - `export function isBackgroundTurnStartUpdate(update: unknown): boolean`
  - `export function isLiveWorkUpdate(update: unknown): boolean`
  - `export function hasOpenRunningTool(messages: readonly ChatMessage[]): boolean`
  - `export function backgroundTurnSettleMs(messages: readonly ChatMessage[], update: unknown, isAwaiting: boolean): number | null`

- [ ] **Step 1: Write the failing unit tests in `src/test/session-activity.test.ts`**

Test:
- `sessionPhaseOf` enforces strict precedence: `starting` (`isStarting` or `isRestarting`) > `preparing` > `prompting` > `background-turn` > `background-tasks` > `idle`.
- `isTurnActivePhase` returns `true` for `starting | preparing | prompting | background-turn` and `false` for `background-tasks | idle`.
- `isWorkingInSidebar` returns `true` for all active phases plus `background-tasks`, `false` only for `idle`.
- `isBackgroundTurnStartUpdate` returns `true` for `tool_call`, `plan`, non-empty `agent_message_chunk`, non-empty `agent_thought_chunk`; returns `false` for `tool_call_update`, empty text chunks, `usage_update`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, and malformed/non-object values.
- `isLiveWorkUpdate` matches `isBackgroundTurnStartUpdate` plus `tool_call_update`.
- `hasOpenRunningTool` checks only replies returned by `runningTurnReplyIndexes(messages)` (ignores tools still marked `running` inside `isComplete: true` messages).
- `backgroundTurnSettleMs`:
  - returns `null` (hold) when `hasOpenRunningTool(messages)` is `true` or `isAwaiting` is `true` (even on `usage_update` or `agent_message_chunk`).
  - returns `USAGE_SETTLE_MS` (1500) on `usage_update` when not held.
  - returns `TEXT_IDLE_SETTLE_MS` (5000) on `agent_message_chunk` when the open reply has non-empty `content.trim()` and is not held.
  - returns `TOOL_IDLE_SETTLE_MS` (45000) on `tool_call_update` (completed) / `agent_thought_chunk` / `plan` when not held.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/test/session-activity.test.ts`
Expected: FAIL because `src/lib/session-activity.ts` does not exist.

- [ ] **Step 3: Implement `src/lib/session-activity.ts`**

Implement the exact exported types, constants, and pure functions in the Interfaces block. Keep all helpers pure, immutable, and defensive against untrusted ACP JSON shapes.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/test/session-activity.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/session-activity.ts src/test/session-activity.test.ts
git commit -m "feat: add typed SessionPhase activity state machine"
```

---

### Task 2: Calm `AgentStallNotice` & Subagent Activity Detection

**Files:**
- Modify: `src/lib/agent-stall.ts`
- Modify: `src/components/chat/AgentStallNotice.tsx`
- Modify: `src/test/agent-stall.test.ts`
- Modify: `src/test/agent-stall-notice.test.tsx`
- Modify: `src/test/chat-states.test.tsx`

**Interfaces:**
- Consumes: `ChatMessage`, `ChatMessagePart`, `ToolExecution` from `../types`
- Produces:
  - `export type StallNoticeTone = 'warning' | 'quiet'` in `src/lib/agent-stall.ts`
  - `export interface StallNoticeParts { title: string; body?: string; tone: StallNoticeTone }`
  - `AgentStallNoticeProps` gains optional `isStarting?: boolean`

- [ ] **Step 1: Write failing tests in `src/test/agent-stall.test.ts` and `src/test/agent-stall-notice.test.tsx`**

Update/add assertions verifying:
- `stallNoticeParts`:
  - `failures.count >= STALL_MIN_FAILURES` returns `tone: 'warning'` (unchanged title/body).
  - `stopIgnoredParts` returns `tone: 'warning'` (unchanged title/body).
  - `runningTool` at >= 5 min returns `tone: 'quiet'`, `title: "<Agent> has been running one tool for 5 minutes."`, `body: "<runningTool>."` (no `"It may be stuck."`).
  - General silence at >= 3 min returns `tone: 'quiet'`, `title: "No update from <Agent> for 3 minutes."`, `body: "Still working. You can wait or stop."` (no `"It may be stuck."`).
- `activityKeyOf`:
  - **Review Focus #5 test:** changes when a tool's `thinking` grows, when a tool's `steps` gains a new text/tool part or a step's text grows, or when a child tool's status/details change, even while the parent tool's own `details` stays undefined/unchanged.
- `AgentStallNotice`:
  - Quiet silence renders the Clock icon with `text-fg-muted` (NOT `text-status-attention`) and still offers the `Stop` button.
  - Real failures (`failures >= 2`) and `isStopIgnored` render the Clock icon with `text-status-attention`.
  - When `isStarting={true}`, quiet silence does NOT appear even after 3+ minutes, while real `failures` still appear if reported.
  - Active subagent `steps` / `thinking` updates reset the silence timer so the notice stays hidden.
- Update `src/test/chat-states.test.tsx` if it asserts the old `"It may be stuck."` copy or Clock icon color on quiet silence.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/test/agent-stall.test.ts src/test/agent-stall-notice.test.tsx src/test/chat-states.test.tsx`
Expected: FAIL on missing `tone`, old `"It may be stuck."` wording, `text-status-attention` on quiet notice, and unchanged `activityKeyOf` on subagent `steps`/`thinking`.

- [ ] **Step 3: Implement updates in `src/lib/agent-stall.ts` and `src/components/chat/AgentStallNotice.tsx`**

- In `src/lib/agent-stall.ts`:
  - Export `StallNoticeTone` and add `tone` to `StallNoticeParts`, `stallNoticeParts`, and `stopIgnoredParts`.
  - Replace the two quiet notice strings with the exact calm copy from the spec.
  - Extend `activityKeyOf` to encode each tool's `thinking?.length ?? 0` and a concise summary of `tool.steps` (part kinds, text lengths, tool-id counts) alongside existing `id:status:details.length`.
- In `src/components/chat/AgentStallNotice.tsx`:
  - Add `isStarting?: boolean` prop.
  - When `isStarting` is `true` and `!isStopIgnored` and !(failures && failures.count >= STALL_MIN_FAILURES), return `null`.
  - Use `parts.tone === 'warning' ? 'text-status-attention' : 'text-fg-muted'` on the `<Clock />` icon.

- [ ] **Step 4: Run tests and lint to verify they pass**

Run: `pnpm vitest run src/test/agent-stall.test.ts src/test/agent-stall-notice.test.tsx src/test/chat-states.test.tsx src/test/design-tokens.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/agent-stall.ts src/components/chat/AgentStallNotice.tsx src/test/agent-stall.test.ts src/test/agent-stall-notice.test.tsx src/test/chat-states.test.tsx
git commit -m "fix: use calm tone for normal silence in AgentStallNotice and track subagent progress"
```

---

### Task 3: Engine Activity Lifecycle (`preparing`, Parallel Launch Checkpoint, & Unsolicited `background-turn`)

**Files:**
- Modify: `src/hooks/session-engine/useAcpEngine.ts`
- Modify: `src/hooks/useDelegation.ts` (ignore `isBackgroundTurn` when writing `delegatedFrom.lastTurn`)
- Test: `src/test/use-acp-engine-activity.test.tsx`

**Interfaces:**
- Consumes: `isBackgroundTurnStartUpdate`, `isLiveWorkUpdate`, `backgroundTurnSettleMs`, `CANCEL_SETTLE_MS`, `USAGE_SETTLE_MS`, `TEXT_IDLE_SETTLE_MS`, `TOOL_IDLE_SETTLE_MS` from `../../lib/session-activity`, `isAwaitingUser` from `../../lib/session-helpers`
- Produces on `useAcpEngine(...)` return object:
  - `isBusy(sessionId: string): boolean` — now `starting.has(id) || preparing.has(id) || acp.isBusy(id) || backgroundTurns.has(id)`
  - `isStarting(sessionId: string): boolean` — unchanged (`starting.has(id) || startingRef.current.has(id)`)
  - `isPreparing(sessionId: string): boolean` — `preparing.has(id)`
  - `isBackgroundTurn(sessionId: string): boolean` — `backgroundTurns.has(id)`
  - `onTurnSettled?: (sessionId: string, end: { how: WorkerTurnEnd; reason?: string; isBackgroundTurn?: boolean }) => void`

- [ ] **Step 1: Write failing tests in `src/test/use-acp-engine-activity.test.tsx`**

Use `vi.useFakeTimers()` and mocked Tauri `invoke`/`listen` (following `src/test/use-acp-engine-stop.test.tsx` pattern) to test:
1. **Follow-up `preparing` state:** When `send()` runs in a git folder and `create_turn_checkpoint` is pending, `engine.isBusy(sessionId)` and `engine.isPreparing(sessionId)` are immediately `true` *before* `acp_prompt` is invoked; once `create_turn_checkpoint` resolves and `acp_prompt` runs, `isBusy` stays `true` seamlessly with no false gap.
2. **Parallel launch checkpoint:** When `start()` opens a session with a first message, `create_turn_checkpoint` is invoked *before* `acp_start_session` resolves (concurrently), and `prompt()` uses that resolved checkpoint without invoking `create_turn_checkpoint` a second time.
3. **Unsolicited `background-turn` activation & `usage_update` fast-settle:** After a primary turn ends (`turn-end`), receiving `tool_call` (running) activates `isBusy(id) === true` and `isBackgroundTurn(id) === true`; while tool is `running`, advancing timers 60s does NOT settle; after `tool_call_update` (`completed`) + `agent_message_chunk` + `usage_update`, advancing `USAGE_SETTLE_MS` (1500ms) settles: `isBusy` becomes `false`, reply gets `isComplete: true`, `onTurnSettled` receives `{ how: 'finished', isBackgroundTurn: true }`, and `onAttention` receives `'finished'`.
4. **Review Focus #1 — `tool_call_update` for completed turn does NOT activate `background-turn`:** When a previous reply is `isComplete: true` and has a tool `id: 'bg-1'` with `status: 'running'`, emitting `tool_call_update` (`toolCallId: 'bg-1'`, `content: [...]`) while idle updates the tool in place, keeps `isBusy(id) === false` and `isBackgroundTurn(id) === false`, and never fires `onTurnSettled` or `onAttention`.
5. **Review Focus #2 — Two-tier settle does NOT flicker during 25s reasoning pause:** During a `background-turn`, after `tool_call` finishes (`completed`) with no text yet, advancing 25,000ms keeps `isBusy(id) === true`; arriving next `tool_call` resets the timer; later after `agent_message_chunk` stops with no running tools, advancing `TEXT_IDLE_SETTLE_MS` (5000ms) settles cleanly.
6. **Review Focus #3 — `Stop` during `background-turn` & `End agent` fallback:**
   - Clicking `interrupt()` during `background-turn` sends `acp_cancel`, sets `stopAskedAt(id)`, and if no more updates arrive for `CANCEL_SETTLE_MS` (1500ms), settles with `how: 'cancelled'` (`isComplete: true`, `stopReason: 'cancelled'`, NO `onAttention`).
   - If the agent ignores `acp_cancel` and keeps emitting `agent_message_chunk` every 500ms past 10s, `isBusy(id)` stays `true` and `stopAskedAt(id)` stays set so `AgentStallNotice` offers `End agent` (and calling `endAgent(id)` adds to `endAgentAsked` and calls `acp_end_agent`).
7. **`session/load` replay never activates `background-turn`:** During `importSession`, streamed replay updates keep `isBackgroundTurn(id) === false`.
8. **Delegated worker guard (`useDelegation`):** `onTurnSettled(workerId, { how: 'finished', isBackgroundTurn: true })` still calls `reports.recheck` for coordinators, but does NOT overwrite an already-reported worker's `delegatedFrom.lastTurn`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/test/use-acp-engine-activity.test.tsx`
Expected: FAIL (missing `isPreparing`, `isBackgroundTurn`, parallel checkpoint, unsolicited activation).

- [ ] **Step 3: Implement engine changes in `src/hooks/session-engine/useAcpEngine.ts` and `src/hooks/useDelegation.ts`**

- In `src/hooks/session-engine/useAcpEngine.ts`:
  - Add `preparing` state (`Set<string>`) with `markPreparing(sessionId, bool)`; set `true` right before `await createTurnCheckpoint(cwd)` in `prompt()`, clear after `acp.prompt` (or on error/cancel).
  - Accept optional `pendingCheckpoint?: Promise<string | null>` in `prompt()`; in `launch()`, kick off `const checkpointPromise = message && !message.checkpoint && session.cwd ? createTurnCheckpoint(session.cwd) : undefined` right before `await open()` and pass it into `prompt()`.
  - Add `backgroundTurns` state + ref + per-session settle timer map + `backgroundTurnCancelRef` (sessions where Stop was pressed during `background-turn`). Clean up all timers on unmount and in `stop()` / `onExit`.
  - In `acp` `onUpdate`:
    - When `usage_update` arrives for a session in `backgroundTurns`: schedule settle via `backgroundTurnSettleMs` after inspecting latest open reply state.
    - When `!replayingRef.current.has(sessionId)` and `!isStopped(sessionId)` and `!isStarting(sessionId)` and `!acp.isBusy(sessionId)` and `!preparingRef.current.has(sessionId)`:
      - If already in `backgroundTurnsRef.current` and `isLiveWorkUpdate(update)`: schedule/clear settle timer based on the updated transcript (using `backgroundTurnSettleMs` on the post-update message list so `hasOpenRunningTool` reflects the just-arrived `tool_call` / `tool_call_update`).
      - Else if `isBackgroundTurnStartUpdate(update)`: enter `backgroundTurns`, add to `unsettledTurn`, and schedule/clear settle timer based on the post-update message list.
    - When `backgroundTurnCancelRef.current.has(sessionId)` and a live update arrives: keep resetting the `CANCEL_SETTLE_MS` timer (never clear `stopAskedAt` until settled so `End agent` becomes available at 10s).
  - In `interrupt(sessionId, messages)`:
    - If `backgroundTurnsRef.current.has(sessionId)`: record `stopAsked`, add to `backgroundTurnCancelRef`, cancel open permissions/elicitations, call `acp.cancel(sessionId)`, and arm `CANCEL_SETTLE_MS` timer to settle with `how: 'cancelled'`.
  - In `endAgent(sessionId)`:
    - Check `acp.isBusy(sessionId) || backgroundTurnsRef.current.has(sessionId)` for `endAgentAsked.current.add(sessionId)`.
  - In `prompt(sessionId, ...)`:
    - If `backgroundTurnsRef.current.has(sessionId)`: clear its timer and remove from `backgroundTurns` / `backgroundTurnCancelRef` immediately before entering `preparing` → `prompting`.
- In `src/hooks/useDelegation.ts`:
  - Update `onTurnSettled` parameter type to `{ how: WorkerTurnEnd; reason?: string; isBackgroundTurn?: boolean }`.
  - Keep `reports.recheck(sessionId)` running always; return early before `withTurnEnd` if `end.isBackgroundTurn === true`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/test/use-acp-engine-activity.test.tsx src/test/use-acp-engine-stop.test.tsx src/test/use-acp-engine-failed-turn.test.tsx src/test/use-acp-engine-sign-in.test.tsx src/test/useDelegation.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/hooks/session-engine/useAcpEngine.ts src/hooks/useDelegation.ts src/test/use-acp-engine-activity.test.tsx
git commit -m "feat: track preparing, parallel launch checkpoints, and unsolicited background turns"
```

---

### Task 4: Multi-Session Qwen `useAgentTasks` Polling & `useOverviewCollapse.expand`

**Files:**
- Modify: `src/hooks/useAgentTasks.ts`
- Modify: `src/hooks/useOverviewCollapse.ts`
- Modify: `src/test/use-agent-tasks.test.tsx`

**Interfaces:**
- Consumes: `canAskAgentTasks`, `isWorkingTask`, `launchedAgentCount`, `parseAgentTasks`, `AgentTasks` from `../lib/agent-tasks`
- Produces:
  - Keep existing `useAgentTasks(input: AgentTasksInput): AgentTasks | null` backward-compatible for existing tests.
  - Export `useAllAgentTasks(input: AllAgentTasksInput): Readonly<Record<string, AgentTasks>>` where `AllAgentTasksInput = { sessions: readonly Session[]; transcripts: Readonly<Record<string, readonly ChatMessage[] | undefined>>; turnKeys: Readonly<Record<string, number>> }`.
  - `useOverviewCollapse()` adds `expand: (sessionId: string) => void` alongside `isCollapsed` and `toggle`.

- [ ] **Step 1: Write failing tests in `src/test/use-agent-tasks.test.tsx`**

Add tests for `useAllAgentTasks`:
- Polls `acp_agent_tasks` for every running Qwen Code session with `launchedAgentCount > 0` (even when another session is active on screen) and caches each session's `AgentTasks` keyed by `sessionId`.
- Never polls non-Qwen sessions, terminated sessions, or Qwen sessions with `launchedAgentCount === 0`.
- Drops a session's cached entry when that session terminates or its `acpSessionId` changes or fails `MAX_FAILURES` (3) times in a row.
- Resumes polling when `turnKeys[sessionId]` advances or `launchedAgentCount` increases.
- Add test verifying `useOverviewCollapse().expand(sessionId)` uncollapses a collapsed session without toggling an already-expanded session.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/test/use-agent-tasks.test.tsx`
Expected: FAIL (`useAllAgentTasks` / `expand` not exported).

- [ ] **Step 3: Implement `useAllAgentTasks` in `src/hooks/useAgentTasks.ts` and `expand` in `src/hooks/useOverviewCollapse.ts`**

- Keep `useAgentTasks` working identically for existing tests.
- Implement `useAllAgentTasks` using per-session poll controllers stored in a `Map<string, PollEntry>` ref synced in a `useEffect` whenever the eligible session signatures (`id:acpSessionId:launched:turnKey`) change; clean up removed/terminated sessions and all timers on unmount.
- In `src/hooks/useOverviewCollapse.ts`, add `expand(sessionId)` removing `sessionId` from `collapsed` (no-op returning `current` if not present).

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/test/use-agent-tasks.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useAgentTasks.ts src/hooks/useOverviewCollapse.ts src/test/use-agent-tasks.test.tsx
git commit -m "feat: poll Qwen background tasks across all live sessions and add overview expand"
```

---

### Task 5: Chat UI — `Starting…` Indicator, `BackgroundTasksLine`, & `runningTurnStartsAt` Fix

**Files:**
- Modify: `src/components/chat/ReplyExtras.tsx`
- Modify: `src/components/ChatCanvas.tsx`
- Modify: `src/test/chat-canvas.test.tsx`
- Modify: `src/test/chat-states.test.tsx`

**Interfaces:**
- Consumes: `WorkingIndicator`, `BackgroundTasksLine` from `./chat/ReplyExtras`
- Produces:
  - `WorkingIndicator({ agentName, since, isStarting }: { agentName: string; since?: number; isStarting?: boolean })`
  - `BackgroundTasksLine({ count, onView }: { count: number; onView?: () => void })` in `src/components/chat/ReplyExtras.tsx`
  - `ChatCanvasProps` gains optional:
    - `isStarting?: boolean`
    - `backgroundTaskCount?: number`
    - `onOpenBackgroundTasks?: () => void`

- [ ] **Step 1: Write failing tests in `src/test/chat-states.test.tsx` and `src/test/chat-canvas.test.tsx`**

Test:
- `WorkingIndicator` with `isStarting={true}` renders `"Starting OpenCode…"` (with elapsed time and working `ZorvoSymbol`); without `isStarting` (default `false`) renders `"OpenCode is working"`.
- `BackgroundTasksLine` renders `"1 background task running"` (singular) and `"2 background tasks running"` (plural) with a `bg-status-running` dot and a `View` button (`focus-ring`) that calls `onView`; omits `View` when `onView` is undefined.
- `ChatCanvas`:
  - Renders `BackgroundTasksLine` when `!isWorking && !isAwaitingUser && backgroundTaskCount > 0`, and hides it while `isWorking` is `true` (so it never stacks under `WorkingIndicator`).
  - Passes `isStarting` to `WorkingIndicator` and `AgentStallNotice`.
  - **Unsolicited turn `runningTurnStartsAt` fix:** When `messages` has `[user, completedAgentReply(isComplete: true), openBackgroundReply(isComplete: undefined, tools: [runningTool])]` and `isWorking={true}`:
    - `completedAgentReply` STILL shows its action bar (`Copy`, etc.) and collapsed tools (`isTurnOver={true}`),
    - `openBackgroundReply` hides its action bar and shows `1 still running` (`isTurnOver={false}`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/test/chat-states.test.tsx src/test/chat-canvas.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement changes in `src/components/chat/ReplyExtras.tsx` and `src/components/ChatCanvas.tsx`**

- Load `antislop`, `antislop-ui`, `antislop-copywriting`, `antislop-human` before editing UI components (per global rules).
- In `src/components/chat/ReplyExtras.tsx`:
  - Update `WorkingIndicator` label: `isStarting ? \`Starting ${agentName}…\` : \`${agentName} is working\``.
  - Add `BackgroundTasksLine` using only semantic tokens (`bg-status-running`, `text-ui`, `text-fg-secondary`, `text-fg-muted`, `hover:text-fg`, `focus-ring`, `motion-safe:animate-pulse` on dot matching `docs/design-system/README.md`).
- In `src/components/ChatCanvas.tsx`:
  - Compute `runningTurnStartsAt`: when `isTurnOpen` is `true`, find the first index `> lastUserIndex` where `visibleMessages[i].role === 'agent' && !visibleMessages[i].isComplete`; if found, use that index, else use `visibleMessages.length` (so already-completed earlier replies remain closed while waiting for the first chunk of a new reply).
  - Pass `isStarting` to `WorkingIndicator` and `AgentStallNotice`.
  - Render `{!isTurnOpen && backgroundTaskCount > 0 && <BackgroundTasksLine count={backgroundTaskCount} onView={onOpenBackgroundTasks} />}` right above `BackgroundAgentsNotice`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/test/chat-states.test.tsx src/test/chat-canvas.test.tsx src/test/design-tokens.test.ts src/test/theme-contrast.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/chat/ReplyExtras.tsx src/components/ChatCanvas.tsx src/test/chat-states.test.tsx src/test/chat-canvas.test.tsx
git commit -m "feat: show Starting phase, BackgroundTasksLine, and isolate active unsolicited replies in chat"
```

---

### Task 6: Sidebar `Working` Tab & `Running` Status for Background Tasks

**Files:**
- Modify: `src/lib/sidebar-status.ts`
- Modify: `src/components/sidebar/SessionList.tsx`
- Modify: `src/components/sidebar/SessionRow.tsx`
- Modify: `src/components/sidebar/FolderGroup.tsx`
- Modify: `src/components/sidebar/RunGroupRow.tsx`
- Modify: `src/components/Sidebar.tsx`
- Modify: `src/test/sidebar-filter.test.tsx`
- Modify: `src/test/session-row.test.tsx`

**Interfaces:**
- Consumes: `IsTrue` in `src/lib/sidebar-status.ts`
- Produces:
  - `export interface StatusOptions { isStarting?: boolean; hasBackgroundTasks?: boolean }` in `src/lib/sidebar-status.ts`
  - `statusOf(isWaiting: boolean, isBusy: boolean, hasUnread: boolean, options?: StatusOptions): RowStatus | null`
  - `matchesFilter(session: Session, filter: SidebarFilter, isWaiting: IsTrue, isBusy: IsTrue, hasBackgroundTasks?: IsTrue): boolean`
  - `filterCounts(sessions: readonly Session[], isWaiting: IsTrue, isBusy: IsTrue, hasBackgroundTasks?: IsTrue): { needsYou: number; working: number }`
  - `folderSummary(sessions: readonly Session[], isWaiting: IsTrue, isBusy: IsTrue, hasBackgroundTasks?: IsTrue): FolderSummary`
  - `SidebarProps` & `SessionListContext` gain optional:
    - `isSessionStarting?: (sessionId: string) => boolean`
    - `hasBackgroundTasks?: (sessionId: string) => boolean`

- [ ] **Step 1: Write failing tests in `src/test/sidebar-filter.test.tsx` and `src/test/session-row.test.tsx`**

Test:
- `statusOf`:
  - `isBusy: true, { isStarting: true }` → `{ tone: 'running', label: 'Starting', pulse: true }`.
  - `isBusy: false, hasUnread: false, { hasBackgroundTasks: true }` → `{ tone: 'running', label: 'Running', pulse: true }`.
  - **Review Focus #4 test:** `isBusy: false, hasUnread: true, { hasBackgroundTasks: true }` → `{ tone: 'unread', label: 'Finished, unread', pulse: false }` (unread is never hidden behind a persistent dev server).
- `matchesFilter` & `filterCounts`:
  - A session with `hasBackgroundTasks(id) === true` (and `isBusy(id) === false`) matches `filter === 'working'` and increments `counts.working`.
  - **Review Focus #4 test:** A session with `hasUnread: true`, `isBusy: false`, `hasBackgroundTasks: true` matches BOTH `'needs-you'` AND `'working'`.
- `folderSummary`: counts sessions where `isBusy(id) || hasBackgroundTasks(id)` in the green `"N working"` summary when folded.
- `SessionRow`:
  - Renders `Running` with `bg-status-running` badge when `hasBackgroundTasks` is `true` and `isBusy` is `false`, and does **NOT** render the hover `Stop` button (which stays gated on `isBusy` only).
  - Renders `Starting` when `isBusy` and `isSessionStarting` are `true`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/test/sidebar-filter.test.tsx src/test/session-row.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement updates in `src/lib/sidebar-status.ts`, `SessionList.tsx`, `SessionRow.tsx`, `FolderGroup.tsx`, `RunGroupRow.tsx`, and `Sidebar.tsx`**

- Keep every new parameter optional with safe defaults (`() => false`), preserving 100% compatibility with existing callers and tests.
- In `Sidebar.tsx`, pass `isSessionStarting` and `hasBackgroundTasks` into `matchesFilter`, `filterCounts`, `SessionListContext`, and `FolderGroup`.
- Note: `hasBusySessions` on `FolderGroup` (which disables "Archive all" while an agent turn runs) continues to use `isSessionBusy`, not `hasBackgroundTasks`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/test/sidebar-filter.test.tsx src/test/session-row.test.tsx src/test/navigation.test.tsx src/test/sidebar-compare.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/sidebar-status.ts src/components/sidebar/SessionList.tsx src/components/sidebar/SessionRow.tsx src/components/sidebar/FolderGroup.tsx src/components/sidebar/RunGroupRow.tsx src/components/Sidebar.tsx src/test/sidebar-filter.test.tsx src/test/session-row.test.tsx
git commit -m "feat: include background tasks and Starting status in sidebar Working tab"
```

---

### Task 7: End-to-End Wiring in `src/App.tsx`, Changelog, and Full Verification

**Files:**
- Modify: `src/App.tsx`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes:
  - `acp.isStarting`, `acp.isPreparing`, `acp.isBackgroundTurn`, `acp.isBusy` from `useAcpEngine`
  - `useAllAgentTasks` from `./hooks/useAgentTasks`
  - `overviewCollapse.expand` from `./hooks/useOverviewCollapse`
  - `isWorkingTask` from `./lib/agent-tasks`
  - `ChatCanvas` (`isStarting`, `backgroundTaskCount`, `onOpenBackgroundTasks`), `Sidebar` (`isSessionStarting`, `hasBackgroundTasks`)
- Produces: Full end-to-end Phase 1 behavior across the app.

- [ ] **Step 1: Wire `src/App.tsx`**

- Replace single-session `useAgentTasks` call with `useAllAgentTasks({ sessions, transcripts, turnKeys })` (building `turnKeys` from `acp.info[s.id]?.turnsEnded ?? 0`) and derive `agentTasks = activeSessionId ? allAgentTasks[activeSessionId] ?? null : null`.
- Derive `hasBackgroundTasks(sessionId: string): boolean`:
  - `true` if `backgroundTasks.tasks.some((t) => t.kind === 'shell' && t.sessionId === sessionId)` OR `(allAgentTasks[sessionId]?.tasks.some(isWorkingTask) ?? false)`.
- Derive `isSessionStarting(sessionId: string): boolean`:
  - `acp.isStarting(sessionId) || isRestarting(sessionId)`.
- Compute `activeBackgroundTaskCount`:
  - `sessionShellTasks.length + (agentTasks ? agentTasks.tasks.filter(isWorkingTask).length : 0)`.
- Define `handleOpenBackgroundTasks()`:
  - If `sessionShellTasks.length > 0`: call `openTask(activeSessionId, { kind: 'shell', taskId: sessionShellTasks[0].id })` (opens Inspector `Tasks` tab directly on the live shell task).
  - Else (Qwen-only working `agentTasks`): call `overviewCollapse.expand(activeSessionId)` and if `isNarrowSheet` call `setOverviewFloating(true)`.
- Pass `isSessionStarting` and `hasBackgroundTasks` to `<Sidebar />`.
- Pass `isStarting={Boolean(activeSessionId) && isSessionStarting(activeSessionId)}`, `backgroundTaskCount={activeBackgroundTaskCount}`, and `onOpenBackgroundTasks={handleOpenBackgroundTasks}` to `<ChatCanvas />`.
- Verify `onTurnSettled` passes `{ how, reason, isBackgroundTurn }` cleanly to both `queueTurnSettledRef.current` and `delegationTurnSettledRef.current`.

- [ ] **Step 2: Update `CHANGELOG.md`**

Add a concise user-facing bullet under `## Unreleased` describing clearer agent activity states (`Starting…`, unsolicited background turn tracking, clickable background task status in chat and sidebar `Working` tab, and calm non-warning quiet notices).

- [ ] **Step 3: Run full verification (`pnpm lint` and `pnpm test`)**

Run:
```bash
pnpm lint
pnpm test
```
Expected: `tsc --noEmit` + `eslint --max-warnings=0` pass with 0 errors/warnings, and the entire Vitest suite (including `design-tokens.test.ts` and `theme-contrast.test.ts`) passes 100%.

- [ ] **Step 4: Commit**

```bash
git add src/App.tsx CHANGELOG.md
git commit -m "feat: wire agent activity phases and background task status end-to-end"
```
