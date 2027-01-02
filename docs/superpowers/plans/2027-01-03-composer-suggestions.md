# Composer suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The empty prompt shows the agent's suggested next message, and Tab puts it in the box.

**Architecture:** The backend advertises the capability and turns Qwen Code's notification into ACP's
update. `useAcpEngine` keeps one suggestion per session. A pure function picks what shows, and
`ComposerDock` draws it.

**Tech Stack:** Rust (Tauri 2), React 19, Tailwind 4, Vitest.

**Spec:** `docs/superpowers/specs/2027-01-03-composer-suggestions-design.md`

## Global Constraints

- Nothing is sent without Send. No model or network call of Zorvo's own.
- `MAX_SUGGESTION_CHARS` is 200 in TypeScript and Rust.
- No commit, push or pull request until the user asks.

## Review Focus

- A suggestion that arrives after the next prompt went out: dropped (Task 3).
- A replayed or child session's suggestion: ignored (Task 3).
- Tab pressed with a `/` list open or with text in the box: today's behaviour (Task 5).
- A suggestion with a line break or a hidden character: one line, or not shown (Task 3).
- Escape on one suggestion, then the same words after the next turn: shown again (Task 5).

### Task 1: Advertise and route (Rust)

Files: `acp/manager/handshake.rs`, `acp/manager/routing.rs`, `tests/fixtures/fake_acp_agent.mjs`,
`tests/it/acp_suggestion_test.rs` (new, with a `mod` line in `main.rs`).

- [x] Tests: v1 and v2 `initialize` hold `session.promptSuggestions`; `FAKE_ACP_SUGGEST=qwen` and
  `=acp` both give an `AcpEvent::Update` whose update is
  `{"sessionUpdate":"prompt_suggestions_update","suggestions":[{"prompt":[{"type":"text","text":"run the tests"}]}]}`.
- [x] Implement `qwen_suggestion(params: &Value) -> Option<Value>`, routed as `session/update`.

### Task 2: `suggestion` in `wrap_up`

Files: `agent_tools/tools.rs`, `src/types/index.ts`, `src/lib/next-step.ts`,
`src/hooks/useAgentTools.ts`, `src/lib/agent-tools-context.ts`.

- [x] Tests: kept and trimmed, 201 characters refused, `parseNextStep` keeps it, the reply's `nextStep`
  holds it, both context notes name it, and the box draws nothing for a step with only a suggestion.

### Task 3: Keep the agent's own suggestion

Files: `src/lib/prompt-suggestion.ts` (new), `src/hooks/session-engine/useAcpEngine.ts`.

- Produces: `cleanSuggestion(raw: unknown): string | undefined`,
  `suggestionOfUpdate(update: unknown): string | null | undefined` (undefined: another update; null:
  none), and `engine.promptSuggestions: Readonly<Record<string, string>>`.
- [x] Tests for each, and for the engine: kept after a turn, withdrawn by an empty list, cleared by a
  prompt, by work of the agent's own, by stop and exit; ignored during a turn.

### Task 4: Choose what shows

- Produces: `composerSuggestion({ view, messages, native }): { key: string; text: string } | undefined`
  in `prompt-suggestion.ts`, where `view` is `useNextStep`'s active box (or null).
- [x] Tests: native wins, `wrap_up`'s otherwise, none without a view, none that equals a button.

### Task 5: The composer

Files: `src/components/ComposerDock.tsx`, `src/App.tsx`.

- Consumes: Task 4's result as the prop `suggestion`.
- [x] Tests: shown as the placeholder, Return sends nothing, Tab fills without sending, Shift+Tab is
  left alone, the button, Escape, typing, attachments, an open `/` list, the description.
- [x] Wire it in `App`, off while Send is blocked, the composer is hidden or disabled, messages are
  queued, another agent is picked, or comments are held.

### Task 6: Checks and docs

- [x] `pnpm lint`, the touched Vitest files, `cargo fmt --check`, clippy, `cargo test`.
- [x] `CHANGELOG.md`, `CLAUDE.md`, `QWEN.md`.
