# Chat Run-in-Terminal (`▷`) and Agent `read_terminal` Design

**Date:** 2026-11-29
**Status:** Ready for approval

## Intent and Why

Coding agents run commands through their own non-interactive shell tools, which cannot handle interactive terminal flows such as entering a keystore password (`cast wallet address --account deployer`), SSH passphrases, interactive prompts, or long-running dev servers the user wants to watch. Today, users must copy a command from chat, open Zorvo's Terminal tab manually, paste and run it, then copy-paste the output back to the agent.

This feature closes that loop in two directions while preserving Zorvo's privacy and trust boundaries:

1. **Chat → Terminal (`▷` + `>_`):** Shell code blocks in chat get a **Run in terminal (`▷`)** button (with a compact single-line pill layout for one-line shell commands, matching Claude Code Desktop). After clicking `▷`, the block also shows an **Open terminal (`>_`)** icon so the user can jump straight back to that terminal tab anytime without re-running the command.
2. **Terminal → Agent (`read_terminal`):** Agents get a coordinator tool (`read_terminal`) to read recent output from workspace terminals in the session's own folder — with zero permission-card friction, bounded strictly to workspace shells (`shell-*`) of that folder, ANSI-stripped, tail-capped, and redacted through Zorvo's local secret scanner.

## Goals, Non-Goals, and Anti-Goals

### Goals
- Render single-line shell code blocks (`sh`, `bash`, `zsh`, `shell`, `console`) as a compact single-row command bar with **`▷` (Run in terminal)** and **Copy** icon buttons on the right.
- Show a **`▷`** action in the header of multi-line shell code blocks too.
- Clicking `▷`:
  - Opens the Inspector to the **Terminal** tab for the active session's folder, using the active live shell tab (or starting a new shell via `workspace_terminal_open` if none is open or the active one has exited).
  - **Single-line command:** sends the command with `\r` (executes immediately).
  - **Multi-line command:** sends the command via bracketed paste (`\x1b[200~...\x1b[201~`) **without** a trailing `\r`, so the user can review before pressing Enter.
  - Reveals an **Open terminal (`>_`)** icon button on that code block; clicking `>_` re-opens the Inspector to the Terminal tab and focuses that terminal tab without re-running anything.
- Expose a new coordinator tool `read_terminal` (MCP + `zorvo tools` CLI) that lets an agent list and read recent output from open workspace terminals (`shell-*`) in the session's folder without a permission card.
- Strip ANSI/VT escape sequences, cap output tail (lines + bytes), and redact secret-like values using `src/lib/secret-guard.ts` before returning terminal output to an agent.
- Inform agents about `read_terminal` and clickable shell code blocks in `src/lib/agent-tools-context.ts` (both `MCP_PATH_CONTEXT` and `COMMAND_PATH_CONTEXT`).

### Non-Goals
- No agent-initiated command execution in the user's workspace terminal (agents never get a `write_terminal` or `run_in_terminal` tool; only a user click on `▷` writes to a workspace PTY).
- No background polling or automatic streaming of terminal output to agents.
- No terminal support in popout windows (popouts have no Inspector; `▷` and `>_` stay hidden in popouts, matching `browser` and `show_artifact`).
- No disk persistence of terminal output or "has been run" badges across app restarts.
- No "Send to chat" button in `TerminalDrawer` in this round (deferred unless requested later).

### Anti-Goals (what would make this a failure)
- Allowing `read_terminal` to read sign-in terminals (`signin-*`, `github-*`) or workspace terminals belonging to a different folder.
- Auto-executing multi-line shell scripts on click without giving the user a chance to review.
- Leaking raw API keys / tokens / `.env` values printed in terminal output directly to an agent without redaction.
- Breaking Zorvo's design system rules (`design-tokens.test.ts`, `sheet-fills.test.ts`, `motion.test.ts`, `button-sizes.test.ts`, `tauri-contract.test.ts`).

## Constraints

- **Trust boundary:** `workspace_terminal_open` still takes only a known workspace `folder`; `send_input` only runs on explicit user click (`▷`). Never accept a command string or shell args from an agent into workspace terminal creation.
- **Privacy & secrets:** Interactive passwords typed at PTY prompts (`ECHO` off) never enter `PtyOutputStore`. Any secret-like tokens printed to stdout/stderr must be masked via `secret-guard.ts` before `read_terminal` returns text to the agent. Nothing logs or persists terminal I/O.
- **Popout separation:** Main window is the single owner of Inspector and workspace terminals; popouts must not render `▷` / `>_` or listen to terminal-run events.
- **Design system v2:** Use semantic tokens (`bg-surface-2`, `bg-chip`, `border-border`, `text-fg`, `text-fg-muted`, `focus-ring`), `IconButton`, and no raw colors or disallowed animations.

## Approaches Considered

### Approach 1 — Main-webview event bus + webview-handled `read_terminal` (Selected)
- `MarkdownRenderer.tsx` dispatches `zorvo:terminal-run` and `zorvo:terminal-focus` custom events (matching `zorvo:browser-open` and `zorvo:file-link-open`).
- A focused hook/handler in the main window opens the Inspector's Terminal tab, ensures a live shell for the active session's folder (tracking `activeTabByFolder` in `useWorkspaceTerminals` instead of local `TerminalDrawer` state), sends input via `terminals.send`, and resolves back the `terminalId` so the clicked `CodeBlock` displays its `>_` jump-to-terminal button.
- `read_terminal` is registered in `src-tauri/src/agent_tools/tools.rs` (increasing coordinator tools from 14 to 15) and flows over the existing `agent-tool-call` → main webview → `agent_tool_result` pipeline in `useAgentTools.ts`. The webview reads `terminals.tabsFor(sessionFolder)` and `terminals.output.snapshot(tab.id)`, strips ANSI, trims tail, redacts secrets, and replies.
- **Why chosen:** Zero duplication of PTY output buffers, automatically knows which terminal tab the user is looking at in `TerminalDrawer`, reuses `PtyOutputStore`, `secret-guard.ts`, and `agent-tool-call` cleanly.

### Approach 2 — Separate PTY ring buffer in Rust (`PtySessionManager`)
- Rust keeps its own 64 KB ring buffer per `shell-*` and answers `read_terminal` directly in Rust like `render_motion`.
- **Rejected:** Duplicates PTY output storage in two languages, requires reimplementing secret redaction in Rust, and Rust does not know which terminal tab is currently selected in `TerminalDrawer`.

### Approach 3 — Manual-only (`▷` + "Send to chat", no `read_terminal` tool)
- **Rejected:** Does not satisfy the core requirement that the agent can inspect the terminal when asked ("cek terminal") or when it needs to verify an interactive command result.

## Detailed Design

### 1. Shell Code Block UI (`src/components/MarkdownRenderer.tsx` & `src/lib/terminal-run.ts`)

**Which blocks are runnable:**
- Fenced code blocks whose normalized language tag is in `RUNNABLE_SHELL_LANGS = new Set(["bash", "sh", "zsh", "shell", "console", "shellsession"])`, with non-empty trimmed code, when rendered inside the main window (`canRunInTerminal`, false in popouts / when no active session folder).
- Leading `$ ` prompt prefix on single-line `console`/`shellsession` snippets: strip a single leading `$ ` only when language is `console` or `shellsession` (leave `bash`/`sh`/`zsh`/`shell` verbatim).

**Single-line compact pill vs multi-line block:**
- **Single-line shell block** (trimmed code has no `\n`, and runnable):
  - Compact rounded bar (`rounded-lg border border-border bg-surface-2 px-3 py-2 flex items-center justify-between gap-2`) — no top language header row.
  - Left: horizontal-scrolling monospace command text (`font-mono text-code`, existing Shiki syntax highlight preserved, stripped of outer `<pre>` padding/margin so it aligns vertically on one line).
  - Right: compact icon action group (`shrink-0 flex items-center gap-0.5`):
    1. **`>_` (`Terminal` icon from `lucide-react`)** — shown **after** this block has been run in the current view (`launchedTerminalId !== null`), tooltip / `aria-label="Show terminal"`. Clicking dispatches `requestTerminalFocus(launchedTerminalId)` to open the Inspector's Terminal tab and focus that shell without re-running.
    2. **`▷` (`Play` icon from `lucide-react`)** — `aria-label="Run in terminal"`. Clicking dispatches `requestTerminalRun(command, { execute: true, onLaunched })` and records the returned `terminalId`.
    3. **`⧉` (`Copy` / `Check` icon)** — `aria-label="Copy command"`, preserves existing copy feedback.
- **Multi-line shell block** (trimmed code contains `\n`, and runnable):
  - Keeps existing `CodeBlock` header bar (`bash` label on left), adds **`>_`** (once launched) and **`▷`** (`Paste in terminal`, `aria-label="Paste in terminal"`) beside **Copy** on the right.
  - Clicking `▷` dispatches `requestTerminalRun(command, { execute: false, onLaunched })` (bracketed paste without trailing `\r`).
- **Non-shell code blocks** (TypeScript, Rust, JSON, etc.) and popout windows: unchanged.

**Event bus (`src/lib/terminal-run.ts`):**
- `TERMINAL_RUN = "zorvo:terminal-run"` and `TERMINAL_FOCUS = "zorvo:terminal-focus"`.
- `requestTerminalRun(command: string, options: { execute: boolean; onLaunched?: (terminalId: string) => void }): void`
- `requestTerminalFocus(terminalId: string): void`
- Also export pure helpers: `isRunnableShellLanguage(lang: string | undefined): boolean`, `isSingleLineCommand(code: string): boolean`, `prepareShellCommand(code: string, lang: string | undefined): string`, and `formatTerminalPayload(command: string, execute: boolean): string`:
  - `execute === true` (single line): `command + "\r"`
  - `execute === false` (multi-line): `"\x1b[200~" + command + "\x1b[201~"` (standard bracketed paste so shells like zsh/bash keep multi-line text unexecuted in the edit buffer).

### 2. Terminal Targeting & Inspector Wiring (`useWorkspaceTerminals.ts`, `TerminalDrawer.tsx`, `useTerminalRunHandler.ts`)

- **Folder key (`session.cwd`):** Both `▷` and `read_terminal` key on **`session.cwd`** (matching `filesFolder.path` and `TerminalDrawer`), NOT `workspacePathOf(session)`. This keeps worktree sessions isolated to their own worktree's terminals and ensures `▷` opens in the exact same drawer tab list the Inspector displays.
- Lift `activeTabByFolder: Record<string, string>` into `useWorkspaceTerminals` (exposing `activeTabFor(folderPath): WorkspaceTerminalTab | undefined` and `selectTab(folderPath, tabId)`), so both `TerminalDrawer`, the `▷`/`>_` handler, and `read_terminal` share the exact same active-tab state.
- Track `bracketedPaste: boolean` per terminal tab by scanning incoming PTY output chunks for `\x1b[?2004h` (enabled) and `\x1b[?2004l` (disabled).
- **Busy-shell detection (decided):** add a small read-only Tauri command `workspace_terminal_is_busy(id)` backed by `PtySessionManager::has_foreground_process(id)` using `portable_pty::MasterPty::process_group_leader()` compared against `SessionHandle.pid` (which stays intact across `disclaim-exec`'s `POSIX_SPAWN_SETEXEC`). When `leader == Some(pid as i32)` the shell is idle at its prompt; otherwise a foreground job is running.
- When `requestTerminalRun` arrives in the main window (for `activeSession.cwd`):
  1. Open the Inspector and switch to the `"terminal"` tab.
  2. Check the folder's active live tab (`tab.status === "running"`):
     - If one exists, call `workspace_terminal_is_busy(tab.id)`.
     - If **not busy** (`false`), reuse that active tab.
     - If **no live tab exists or it is busy** (`true`), open a fresh shell (`terminals.open(folderPath)` when tabs already exist, or `startFolderShell(folderPath)` for the first shell) so commands never write into a running dev server or interactive prompt.
  3. Select and focus the chosen `terminalId`.
  4. Send input via `terminals.send(terminalId, payload)`:
     - **Single-line (`execute === true`):** if the shell was just spawned, wait briefly for its first PTY output chunk (fallback 600 ms) so the prompt is ready, then send `command + "\r"`.
     - **Multi-line (`execute === false`):** wait up to 1,500 ms on a newly spawned shell for `bracketedPaste === true` (`\x1b[?2004h`). If enabled, send `"\x1b[200~" + command + "\x1b[201~"`. If the shell does not support bracketed paste (e.g., macOS legacy `/bin/bash` 3.2), **do not** send raw `\n`; instead copy the command to the clipboard and show a quiet notice (`"Copied command — paste it in the terminal to run."`) so multi-line scripts are never auto-executed.
  5. Invoke `onLaunched(terminalId)` so the originating `CodeBlock` renders its `>_` button.
- When `requestTerminalFocus(terminalId)` arrives:
  1. Open the Inspector and switch to `"terminal"`.
  2. If `terminalId` still exists in the folder's tabs, select and focus it; otherwise select the folder's active tab (or keep the drawer open on the empty state).

### 3. Agent Tool: `read_terminal`

**Backend (`src-tauri/src/agent_tools/tools.rs` & `src-tauri/src/agent_tools/`):**
- Add `"read_terminal"` to `TOOL_NAMES` (15 coordinator tools; NOT in `WORKER_TOOL_NAMES` — delegated workers still get `done` only).
- **Availability gate (builder call):** `read_terminal` follows the existing coordinator-tool gate (`state.settings.agent_tools && private_model_id.is_none()`), matching `browser`, `show_artifact`, and `show_visual`. Private mode keeps its own read-only `zorvo-private-mcp.mjs` boundary.
- JSON schema for `read_terminal`:
  - `terminal` (optional `string`, max 100 chars): tab id or label (e.g. `"zsh 1"`) to read; omit to read the folder's active terminal tab.
  - `lines` (optional `integer`, 1..=500, default 200): number of trailing lines to return.
- Validation in `tools.rs`: validate `terminal` length/type and `lines` bounds (`1..=500`), rejecting invalid arguments before emitting `agent-tool-call`.
- No permission gate in Rust or frontend: flows directly through `agent-tool-call` → webview → `agent_tool_result`.

**Frontend (`src/lib/terminal-read.ts` & `src/hooks/useAgentTools.ts`):**
- Scope check: resolve the calling session (`sessions.find(s => s.id === call.sessionId)`), use **`session.cwd`**, and look up tabs **only** via `terminals.tabsFor(session.cwd)`. Sign-in terminals (`signin-*`, `github-*`) are never in `useWorkspaceTerminals` and other folders' / worktrees' tabs are never reachable.
- Tab selection:
  - If no workspace terminals are open in that folder: return a clear plain message (`"No terminal is open in this folder. Put a shell command in your reply so the user can run it with the Run button, or ask them to open the Terminal tab."`).
  - If `terminal` argument is provided: match by exact `tab.id` or case-insensitive tab label (`tabLabel(tab.shell, tab.number)`, e.g. `"zsh 1"`). If not found, return an error listing the available tab labels and ids.
  - If `terminal` is omitted: pick `terminals.activeTabFor(session.cwd)` (falling back to the most recently opened tab in that folder).
- Output processing (`src/lib/terminal-read.ts`, pure & unit-tested):
  1. Read raw snapshot from `terminals.output.snapshot(tab.id)`.
  2. Strip VT/ANSI escape sequences (CSI, OSC, DCS, single-char escapes, carriage-return overwrite normalization `\r` within a line, backspace `\x08` resolution where simple) into clean UTF-8 text.
  3. Take the last `lines` non-trailing-empty lines (default 200) and cap total output at `MAX_TERMINAL_OUTPUT_CHARS = 16_000` (keeping the tail, noting truncation if trimmed).
  4. **Secret redaction (`redactTerminalSecrets(text)`, builder call):** keep `src/lib/secret-guard.ts`'s composer warning behavior untouched, and add terminal-focused redaction in `src/lib/terminal-read.ts` covering:
     - Full PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----` through `-----END ... PRIVATE KEY-----`, or to end-of-tail if truncated).
     - `Authorization: Bearer <token>` headers, JSON secret fields (`"api_key"`, `"token"`, `"secret"`, `"password"`, `"private_key"`), and labeled hex private keys (e.g. `Private Key: 0x<64-hex>`), without false-positiving on plain 40-hex public addresses (`0x...`) or git SHAs.
     - All known prefix and `.env` patterns from `src/lib/secret-guard.ts` (exported as reusable span helper).
     Replace each matched span with `[redacted: <kind>]` and include a redaction count note in the response header when anything is redacted.
  5. Format response cleanly:
     - Header line with tab label, status (`running` or `exited (code N)`), list of other open terminal tabs in this folder (if > 1), and truncation/redaction notes if applicable.
     - Followed by the cleaned terminal output tail (or `"(no output yet)"` when empty).

### 4. Agent Context (`src/lib/agent-tools-context.ts`)

Add one concise sentence to both `MCP_PATH_CONTEXT` and `COMMAND_PATH_CONTEXT`:
- Tell agents that when a command needs interactive input from the user (such as a keystore password, passphrase, login, or dev server), they can put it in a `bash`/`sh`/`zsh` code block so the user can click Run to send it to Zorvo's Terminal, and use `read_terminal` to inspect the workspace terminal output whenever needed or when asked.

## What's Left to the Builder

- Exact spacing, icon sizes (`size={13}` / `size={14}`), and hover/focus states inside `MarkdownRenderer.tsx` (following Zorvo's `IconButton` + `focus-ring` + design tokens tests).
- Exact ANSI/CSI/OSC regex and `\r` progress-bar collapsing edge cases in `src/lib/terminal-read.ts`.
- Updating `src/test/tauri-contract.test.ts` (if any tool list assertions exist) and Rust `agent_tools` schema tests for `TOOL_NAMES` count (`14` → `15`).
- Exact `CHANGELOG.md` line under `Unreleased`.
