# Chat Run-in-Terminal (`▷` / `>_`) and Agent `read_terminal` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users click `▷` on shell code blocks in chat to run (1-line) or safely paste (multi-line) commands into Zorvo's Inspector Terminal with a `>_` jump-back button, and give coordinator agents a frictionless, secret-redacted `read_terminal` tool scoped to the session's own folder.

**Architecture:** Rust adds one read-only PTY foreground-process check (`workspace_terminal_is_busy`) and registers `read_terminal` in `agent_tools/tools.rs` (15 coordinator tools). The main webview owns the event bus (`zorvo:terminal-run`, `zorvo:terminal-focus`), active-tab and bracketed-paste tracking in `useWorkspaceTerminals`, a focused `useTerminalRunHandler` hook, and ANSI-stripped, secret-redacted terminal reads in `useAgentTools`.

**Tech Stack:** Rust / Tauri 2 / `portable-pty`, React 19 / TypeScript strict / Tailwind 4 / Lucide icons / Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-29-chat-run-in-terminal-and-read-terminal-design.md`

## Global Constraints

- **Trust boundary:** `workspace_terminal_open` takes only a known workspace folder; `send_input` is triggered only by explicit user clicks (`▷`). Agents never get write/exec access to workspace terminals.
- **Worktree isolation:** Both `▷` and `read_terminal` key on `session.cwd` (matching `TerminalDrawer`), never `workspacePathOf(session)`.
- **Privacy & secrets:** `read_terminal` never reads `signin-*` / `github-*` or other folders; all returned output is ANSI-stripped, tail-capped (`200` lines default, `16_000` chars max), and secret-redacted without modifying `secret-guard.ts`'s Private composer warning behavior.
- **Popout separation:** Main window only; popouts never render `▷`/`>_` or handle terminal-run events.
- **Design system v2:** Semantic tokens only (`bg-surface-2`, `border-border`, `text-fg`, `text-fg-muted`, `focus-ring`), `IconButton` primitives, no raw colors or disallowed animations; `tauri-contract.test.ts` and all design-system guard tests stay green.
- **Copy:** Sentence case, short declarative sentences, no exclamation marks or emoji.

## Review Focus

1. **Multi-line `▷` on a shell without bracketed paste (`/bin/bash` 3.2):** must never send raw `\n`; falls back to clipboard copy + notice. (Pinned in Task 6 tests.)
2. **Active terminal running a foreground process (`pnpm dev` / `cast` prompt):** `▷` detects busy via `workspace_terminal_is_busy` and opens a fresh tab instead of writing into the running process. (Pinned in Tasks 1 & 6 tests.)
3. **Secret redaction without false positives:** full PEM private key block (including truncated tail), `Authorization: Bearer`, JSON secret fields, `Private Key: 0x<64-hex>`, and `secret-guard.ts` patterns are redacted, while public Ethereum `0x<40-hex>` addresses and 40-char git SHAs pass through intact. (Pinned in Task 3 tests.)
4. **Worktree isolation on `read_terminal`:** a session in worktree B cannot read terminals opened in parent repo A or worktree C. (Pinned in Task 6 tests.)
5. **Popout window isolation:** `MarkdownRenderer` with `canRunInTerminal={false}` renders standard `CodeBlock` with Copy only (no `▷`, no `>_`). (Pinned in Task 5 tests.)

---

### Task 1: Rust PTY foreground-process detection (`workspace_terminal_is_busy`)

**Files:**
- Modify: `src-tauri/src/pty_session.rs`
- Modify: `src-tauri/src/workspace_terminal.rs`
- Modify: `src-tauri/src/lib.rs` (register in `generate_handler!`)
- Test: `src-tauri/src/pty_session.rs` (`#[cfg(test)]`), `src-tauri/src/workspace_terminal.rs` (`#[cfg(test)]`)

**Interfaces:**
- Produces:
  - `PtySessionManager::has_foreground_process(&self, session_id: &str) -> bool`
  - `#[tauri::command] pub fn workspace_terminal_is_busy(pty_manager: State<'_, PtySessionManager>, id: String) -> Result<bool, String>`

- [ ] **Step 1: Write failing Rust unit tests**
  - In `src-tauri/src/pty_session.rs`: test `has_foreground_process` returns `true` for unknown session id, `false` when a shell is idle at prompt, and `true` when running a foreground command (`sleep 5`).
  - In `src-tauri/src/workspace_terminal.rs`: test `is_busy(&manager, "signin-1")` returns `Err("That is not a workspace terminal")`.
- [ ] **Step 2: Run tests to verify they fail**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib pty_session::tests::has_foreground_process`
- [ ] **Step 3: Implement `has_foreground_process` and `workspace_terminal_is_busy`**
  - In `PtySessionManager`: lock `sessions`, look up `handle`, compare `handle.master.process_group_leader()` with `handle.pid`. Return `false` only when `Some(leader) == handle.pid.and_then(|p| i32::try_from(p).ok())`; otherwise `true`.
  - In `workspace_terminal.rs`: add `pub fn is_busy(manager: &PtySessionManager, id: &str) -> Result<bool, String>` (validating `is_workspace_terminal_id(id)`) and `#[tauri::command] pub fn workspace_terminal_is_busy(...)`.
  - Register `workspace_terminal::workspace_terminal_is_busy` in `src-tauri/src/lib.rs`'s `generate_handler!`.
- [ ] **Step 4: Run Rust tests**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib pty_session && cargo test --manifest-path src-tauri/Cargo.toml --lib workspace_terminal`
  - Expected: PASS

---

### Task 2: Rust `read_terminal` coordinator tool in `agent_tools`

**Files:**
- Modify: `src-tauri/src/agent_tools/tools.rs`
- Test: `src-tauri/src/agent_tools/tools.rs` (`#[cfg(test)]`) and `src-tauri/tests/it/agent_tools_test.rs` (if it asserts tool count/names)

**Interfaces:**
- Produces:
  - Coordinator tool `"read_terminal"` in `TOOL_NAMES` with optional `terminal: string` (`maxLength: 100`) and optional `lines: integer` (`minimum: 1, maximum: 500`), `additionalProperties: false`.

- [ ] **Step 1: Write failing Rust tests for `read_terminal` schema & validation**
  - Test `"read_terminal"` is present in `TOOL_NAMES` and `tool_definitions()` for coordinators, absent from `WORKER_TOOL_NAMES`.
  - Test argument validation accepts `{}`, `{"terminal": "zsh 1", "lines": 50}`, and rejects `{"lines": 0}`, `{"lines": 501}`, `{"terminal": 123}`, or unknown keys.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib agent_tools::tools`
- [ ] **Step 3: Add `"read_terminal"` to `TOOL_NAMES`, `tool_definitions`, and argument validation in `tools.rs`**
- [ ] **Step 4: Run Rust `agent_tools` tests**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib agent_tools && cargo test --manifest-path src-tauri/Cargo.toml --test it agent_tools`
  - Expected: PASS

---

### Task 3: Pure frontend helpers (`src/lib/terminal-run.ts` & `src/lib/terminal-read.ts`)

**Files:**
- Create: `src/lib/terminal-run.ts`
- Create: `src/lib/terminal-read.ts`
- Modify: `src/lib/secret-guard.ts` (export `findSecretSpans(text: string)` pure helper without altering `scanSecretText` behavior)
- Test: `src/test/terminal-run.test.ts`, `src/test/terminal-read.test.ts`

**Interfaces:**
- Produces (`terminal-run.ts`):
  - `TERMINAL_RUN`, `TERMINAL_FOCUS`
  - `isRunnableShellLanguage(lang: string | undefined): boolean`
  - `isSingleLineCommand(code: string): boolean`
  - `prepareShellCommand(code: string, lang: string | undefined): string`
  - `formatTerminalPayload(command: string, execute: boolean): string`
  - `requestTerminalRun(command: string, options: { execute: boolean; onLaunched?: (terminalId: string) => void }): void`
  - `requestTerminalFocus(terminalId: string): void`
- Produces (`terminal-read.ts`):
  - `DEFAULT_TERMINAL_LINES = 200`, `MAX_TERMINAL_LINES = 500`, `MAX_TERMINAL_OUTPUT_CHARS = 16_000`
  - `stripTerminalAnsi(raw: string): string`
  - `redactTerminalSecrets(text: string): { text: string; redactedCount: number }`
  - `formatTerminalReadResult(input: { tabLabel: string; status: string; otherTabs: string[]; rawOutput: string; lines?: number }): string`

- [ ] **Step 1: Write failing unit tests in `src/test/terminal-run.test.ts` and `src/test/terminal-read.test.ts`**
  - Cover shell language matching, `$ ` stripping on `console`/`shellsession` only, single-line vs multi-line payloads, ANSI/CSI/OSC/`\r` stripping, tail line/char truncation, full PEM redaction (including truncated), Bearer/JSON/labeled `Private Key: 0x<64-hex>` redaction, and preservation of public `0x<40-hex>` addresses and git SHAs.
- [ ] **Step 2: Run Vitest to verify failure**
  - Run: `pnpm vitest run src/test/terminal-run.test.ts src/test/terminal-read.test.ts`
- [ ] **Step 3: Implement `findSecretSpans` in `secret-guard.ts`, plus `terminal-run.ts` and `terminal-read.ts`**
- [ ] **Step 4: Run Vitest**
  - Run: `pnpm vitest run src/test/terminal-run.test.ts src/test/terminal-read.test.ts src/test/secret-guard.test.ts`
  - Expected: PASS

---

### Task 4: Lift active tab & bracketed-paste tracking into `useWorkspaceTerminals` & `TerminalDrawer`

**Files:**
- Modify: `src/hooks/useWorkspaceTerminals.ts`
- Modify: `src/components/terminal/TerminalDrawer.tsx`
- Test: `src/test/use-workspace-terminals.test.tsx`

**Interfaces:**
- Produces on `WorkspaceTerminals`:
  - `activeTabFor(folderPath: string): WorkspaceTerminalTab | undefined`
  - `selectTab(folderPath: string, tabId: string): void`
  - `hasBracketedPaste(tabId: string): boolean`
  - `waitForOutput(tabId: string, timeoutMs: number): Promise<void>`
  - `waitForBracketedPaste(tabId: string, timeoutMs: number): Promise<boolean>`

- [ ] **Step 1: Write failing tests in `src/test/use-workspace-terminals.test.tsx`**
  - Test `activeTabFor` / `selectTab` tracks active tab per folder and falls back when closed.
  - Test `hasBracketedPaste` flips `true` on `\x1b[?2004h` and `false` on `\x1b[?2004l`.
- [ ] **Step 2: Run Vitest to verify failure**
  - Run: `pnpm vitest run src/test/use-workspace-terminals.test.tsx`
- [ ] **Step 3: Implement lifted active tab & bracketed-paste tracking in `useWorkspaceTerminals.ts` and wire `TerminalDrawer.tsx` to use it**
- [ ] **Step 4: Run Vitest**
  - Run: `pnpm vitest run src/test/use-workspace-terminals.test.tsx src/test/terminal-drawer.test.tsx`
  - Expected: PASS

---

### Task 5: Shell code block UI (`▷` + `>_` + compact 1-line bar) in `MarkdownRenderer.tsx`

**Files:**
- Modify: `src/components/MarkdownRenderer.tsx`
- Modify: `src/components/PopoutApp.tsx` (pass `canRunInTerminal={false}` in popout)
- Test: `src/test/markdown-terminal-run.test.tsx`

**Interfaces:**
- Consumes: `src/lib/terminal-run.ts`
- Produces: `MarkdownRenderer` prop `canRunInTerminal?: boolean` (default `true` in main window, `false` in popout).

- [ ] **Step 1: Write failing Testing Library tests in `src/test/markdown-terminal-run.test.tsx`**
  - Single-line `bash` block renders compact row (no `"bash"` header), with `Run in terminal` (`▷`) and `Copy command` buttons.
  - Clicking `Run in terminal` dispatches `TERMINAL_RUN` with `{ command, execute: true }` and reveals `Show terminal` (`>_`) once `onLaunched("shell-1")` fires; clicking `Show terminal` dispatches `TERMINAL_FOCUS` with `{ terminalId: "shell-1" }`.
  - Multi-line `bash` block keeps `"bash"` header and dispatches `{ command, execute: false }` on `Paste in terminal`.
  - Non-shell blocks (`ts`) and `canRunInTerminal={false}` (popout) render no `▷` or `>_`.
- [ ] **Step 2: Run Vitest to verify failure**
  - Run: `pnpm vitest run src/test/markdown-terminal-run.test.tsx`
- [ ] **Step 3: Update `CodeBlock` in `src/components/MarkdownRenderer.tsx` using semantic tokens and `IconButton`**
- [ ] **Step 4: Run Vitest + design-system guards**
  - Run: `pnpm vitest run src/test/markdown-terminal-run.test.tsx src/test/design-tokens.test.ts src/test/sheet-fills.test.ts src/test/motion.test.ts src/test/button-sizes.test.ts`
  - Expected: PASS

---

### Task 6: Wire `useTerminalRunHandler`, `read_terminal` in `useAgentTools`, `agent-tools-context.ts`, `App.tsx`, and `CHANGELOG.md`

**Files:**
- Create: `src/hooks/useTerminalRunHandler.ts`
- Modify: `src/hooks/useAgentTools.ts`
- Modify: `src/lib/agent-tools-context.ts`
- Modify: `src/App.tsx`
- Modify: `src/test/setup.ts` (add `workspace_terminal_is_busy` fake handler returning `false` by default)
- Modify: `CHANGELOG.md`
- Test: `src/test/use-terminal-run-handler.test.tsx`, `src/test/agent-tools-read-terminal.test.tsx`, `src/test/tauri-contract.test.ts`

**Interfaces:**
- Consumes: `useWorkspaceTerminals`, `terminal-run.ts`, `terminal-read.ts`, `workspace_terminal_is_busy`

- [ ] **Step 1: Write failing tests**
  - `src/test/use-terminal-run-handler.test.tsx`: reuses idle active tab; opens new tab when `workspace_terminal_is_busy` returns `true`; copies + notices when multi-line shell lacks bracketed paste; `TERMINAL_FOCUS` opens Inspector Terminal tab and selects `terminalId`.
  - `src/test/agent-tools-read-terminal.test.tsx`: reads active tab of `session.cwd`, matches explicit `terminal` label/id, isolates worktree folders, redacts secrets, and returns helpful message when no terminal is open.
- [ ] **Step 2: Run Vitest to verify failure**
  - Run: `pnpm vitest run src/test/use-terminal-run-handler.test.tsx src/test/agent-tools-read-terminal.test.tsx`
- [ ] **Step 3: Implement `useTerminalRunHandler.ts`, wire `read_terminal` in `useAgentTools.ts`, update `agent-tools-context.ts`, wire in `App.tsx`, update `src/test/setup.ts` and `CHANGELOG.md`**
- [ ] **Step 4: Run Vitest + contract test**
  - Run: `pnpm vitest run src/test/use-terminal-run-handler.test.tsx src/test/agent-tools-read-terminal.test.tsx src/test/tauri-contract.test.ts`
  - Expected: PASS

---

### Task 7: Full verification, branch commit, and PR

- [ ] **Step 1: Run frontend lint & all touched + guard tests**
  - Run: `pnpm lint`
  - Run: `pnpm vitest run src/test/terminal-run.test.ts src/test/terminal-read.test.ts src/test/secret-guard.test.ts src/test/use-workspace-terminals.test.tsx src/test/terminal-drawer.test.tsx src/test/markdown-terminal-run.test.tsx src/test/use-terminal-run-handler.test.tsx src/test/agent-tools-read-terminal.test.tsx src/test/tauri-contract.test.ts src/test/design-tokens.test.ts src/test/sheet-fills.test.ts src/test/motion.test.ts src/test/button-sizes.test.ts`
- [ ] **Step 2: Run Rust format, clippy, and touched tests**
  - Run: `cargo fmt --manifest-path src-tauri/Cargo.toml --check`
  - Run: `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib pty_session && cargo test --manifest-path src-tauri/Cargo.toml --lib workspace_terminal && cargo test --manifest-path src-tauri/Cargo.toml --lib agent_tools`
- [ ] **Step 3: Commit explicitly staged files on `feat/chat-run-in-terminal-and-read-terminal`, push `--no-verify`, and open PR (stop before merging)**
