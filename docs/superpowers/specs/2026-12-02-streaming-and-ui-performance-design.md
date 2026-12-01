# Streaming & UI Performance (Phase 2)

Date: 2026-12-02
Status: Approved, executing
Scope: Phase 2 of 3 (Smoothness & Streaming Performance across `src/` and `src-tauri/src/store.rs`).

## Goal

Eliminate main-thread jank during 60fps streaming, speed up switching/scrolling in long sessions (200+ messages / multi-MB transcripts), and remove redundant 1 MB JSON disk reads on every `acp_start_session`.

## Approaches

- **Selected: In-place hot-path optimizations + CSS `content-visibility: auto`.** Preserves native text selection, `scrollIntoView` jump-to-message, and dynamic diff/markdown heights without the fragility of JS list virtualization.
- **Rejected: Full virtualized list (e.g. TanStack Virtual).** Breaks cross-message text selection, complicates dynamic diff/markdown heights in WebKit, and is unnecessary once offscreen rows use `content-visibility: auto`.

## Design (6 Items + 2 Phase-1 Minor Cleanups)

1. **`useBatchedUpdates` (`src/hooks/useBatchedUpdates.ts`):**
   - Keep `flushSync` strictly for explicit `flush()` calls (e.g. `updateNow` before `turn-end`/`stop`).
   - Run scheduled `requestAnimationFrame` / timer flushes as normal non-blocking React state updates.
   - Invoke optional `onFlushed(sessionId, next)` once per flushed session via `queueMicrotask` (guarded once per batch) so post-update side effects remain pure and work for both sync and async flushes.
2. **`useAgentWork` (`src/hooks/useAgentWork.ts`):**
   - Cache the last scanned `ChatMessage[]` reference per `sessionId` (pruning deleted sessions) so streaming in one session skips scanning all other loaded sessions in `O(1)`.
3. **`useBackgroundTasks` (`src/hooks/useBackgroundTasks.ts`):**
   - Key `useMemo` on `[sessions, transcripts, processes, readAt, busyKey]` (where `busyKey` captures the actual busy/approval state of sessions) using `useLatest` refs for callback props, eliminating cache-misses on every unrelated `App` render.
4. **Incremental Markdown Rendering (`src/lib/markdown-blocks.ts`, `src/components/MarkdownRenderer.tsx`):**
   - Split long Markdown (`>= 400` chars, without reference link definitions `/^\s*\[[^\]]+\]:\s+/m`) into top-level blocks outside fenced code blocks (` ``` ` / `~~~`) and indented continuations.
   - Render each block in a `memo`-wrapped `MarkdownBlock` so completed blocks never re-parse while the tail block streams (`O(1)` per chunk instead of `O(N²)`).
5. **Offscreen Row Layout Deferral (`src/components/ChatCanvas.tsx`):**
   - Wrap older `MessageRow`s (`index < visibleMessages.length - 12`, excluding an active `jumpTo` target) in `contentVisibility: 'auto'` + `containIntrinsicSize: 'auto 120px'`.
6. **`AppStore::load_state` In-Memory Cache (`src-tauri/src/store.rs`):**
   - Cache normalized `PersistedState` keyed by `(modified, len)` of `state.json` behind a `Mutex`; update cache with `normalize_sessions(state.clone())` on `save_state`, and clear on `NotFound`/quarantine.
7. **Phase 1 Deferred Minors:**
   - Track `backgroundTurnSinceRef` in `useAcpEngine.ts` and fall back to it in `busySinceOf`.
   - Use `session.status !== 'terminated'` in `useAllAgentTasks` (`src/hooks/useAgentTasks.ts`) for parity with `useAgentTasks`.
