import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
}));

import { useAcpEngine } from "../hooks/session-engine/useAcpEngine";
import { useDelegation } from "../hooks/useDelegation";
import { createStartPlaces } from "../lib/start-places";
import { CANCEL_SETTLE_MS, TEXT_IDLE_SETTLE_MS, USAGE_SETTLE_MS } from "../lib/session-activity";
import { fakeProfiles } from "./fixtures/agents";
import type { ChatMessage, Session } from "../types";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

function tauriInternals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

const SESSION: Session = {
  id: "s-1",
  name: "Activity test",
  profileId: "opencode",
  cwd: "/Users/test/developer/zorvo",
  status: "running",
  createdAt: 1,
  transport: "acp",
};

const VALID_SHA = "a".repeat(40);

const emit = (payload: Record<string, unknown>) =>
  act(async () => {
    listeners.get("acp-event")?.({ payload: { sessionId: "s-1", ...payload } });
  });

function renderEngine({
  onTurnSettled = vi.fn(),
  onAttention = vi.fn(),
  saveSoon = vi.fn(),
}: {
  onTurnSettled?: (id: string, end: { how: string; reason?: string; isBackgroundTurn?: boolean }) => void;
  onAttention?: (id: string, reason: string) => void;
  saveSoon?: (id: string) => void;
} = {}) {
  let sessions: Session[] = [SESSION];
  let messages: ChatMessage[] = [];
  const hook = renderHook(() =>
    useAcpEngine({
      sessions,
      agents: fakeProfiles,
      transcripts: { "s-1": messages },
      updateMessages: (_id, change) => {
        messages = change(messages);
      },
      patchSession: (_id, patch) => {
        sessions = sessions.map((s) => ({ ...s, ...patch }));
      },
      reportError: vi.fn(),
      rememberOptions: () => {},
      onAuthRequired: () => {},
      onTurnSettled,
      onAttention,
      saveSoon,
    }),
  );
  return { ...hook, session: () => sessions[0], messages: () => messages, setMessages: (next: ChatMessage[]) => { messages = next; } };
}

async function openAndFinishPrimaryTurn(engine: ReturnType<typeof renderEngine>) {
  await act(async () => {
    await engine.result.current.start(SESSION, { text: "run tests in background" });
  });
  await emit({ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Started." } } });
  await emit({ kind: "turn-end", stopReason: "end_turn" });
  expect(engine.result.current.isBusy("s-1")).toBe(false);
}

describe("useAcpEngine activity lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("marks isBusy and isPreparing immediately before create_turn_checkpoint resolves on follow-up send", async () => {
    const baseInvoke = tauriInternals().invoke;
    let resolveCheckpoint: ((sha: string | null) => void) | null = null;
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "create_turn_checkpoint") {
        return new Promise<string | null>((resolve) => {
          resolveCheckpoint = resolve;
        });
      }
      return baseInvoke(cmd, args);
    });

    const engine = renderEngine();
    await act(async () => {
      await engine.result.current.start(SESSION);
    });
    expect(engine.result.current.isBusy("s-1")).toBe(false);

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = engine.result.current.send("s-1", "follow up");
    });

    expect(engine.result.current.isPreparing("s-1")).toBe(true);
    expect(engine.result.current.isBusy("s-1")).toBe(true);

    await act(async () => {
      resolveCheckpoint?.(VALID_SHA);
      await sendPromise;
    });

    expect(engine.result.current.isPreparing("s-1")).toBe(false);
    expect(engine.result.current.isBusy("s-1")).toBe(true);
  });

  it("runs create_turn_checkpoint in parallel with acp_start_session during launch without calling it twice", async () => {
    const baseInvoke = tauriInternals().invoke;
    let resolveStart: ((value: unknown) => void) | null = null;
    const checkpointCalls: unknown[] = [];
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "acp_start_session") {
        return new Promise((resolve) => {
          resolveStart = resolve;
        });
      }
      if (cmd === "create_turn_checkpoint") {
        checkpointCalls.push(args);
        return Promise.resolve(VALID_SHA);
      }
      return baseInvoke(cmd, args);
    });

    const engine = renderEngine();
    let startPromise!: Promise<boolean>;
    act(() => {
      startPromise = engine.result.current.start(SESSION, { text: "hello" });
    });

    // Checkpoint was kicked off before acp_start_session even resolved.
    expect(checkpointCalls).toHaveLength(1);
    expect(engine.result.current.isStarting("s-1")).toBe(true);

    await act(async () => {
      resolveStart?.({
        acpSessionId: "acp-1",
        agentCapabilities: {},
        modes: null,
        models: null,
        configOptions: [],
      });
      await startPromise;
    });

    // Reused the pre-started checkpoint; never called a second time.
    expect(checkpointCalls).toHaveLength(1);
    expect(engine.messages()[0]?.checkpoint).toBe(VALID_SHA);
  });

  it("activates background-turn on unsolicited tool_call, holds while tool runs, and fast-settles on usage_update", async () => {
    vi.useFakeTimers();
    const onTurnSettled = vi.fn();
    const onAttention = vi.fn();
    const engine = renderEngine({ onTurnSettled, onAttention });
    await openAndFinishPrimaryTurn(engine);
    onTurnSettled.mockClear();
    onAttention.mockClear();

    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call", toolCallId: "t-bg", title: "git push", kind: "execute", status: "in_progress" },
    });
    expect(engine.result.current.isBusy("s-1")).toBe(true);
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(true);

    // Holds indefinitely while tool is still running.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(engine.result.current.isBusy("s-1")).toBe(true);

    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call_update", toolCallId: "t-bg", status: "completed" },
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Pushed PR." } },
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "usage_update", used: 1200, size: 100000 },
    });

    await act(async () => {
      vi.advanceTimersByTime(USAGE_SETTLE_MS + 100);
    });

    expect(engine.result.current.isBusy("s-1")).toBe(false);
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
    expect(engine.messages().at(-1)?.isComplete).toBe(true);
    expect(onTurnSettled).toHaveBeenCalledWith("s-1", { how: "finished", isBackgroundTurn: true });
    expect(onAttention).toHaveBeenCalledWith("s-1", "finished");
  });

  it("does NOT activate background-turn on tool_call_update targeting a tool in an already-completed message", async () => {
    vi.useFakeTimers();
    const onTurnSettled = vi.fn();
    const onAttention = vi.fn();
    const engine = renderEngine({ onTurnSettled, onAttention });
    await act(async () => {
      await engine.result.current.start(SESSION, { text: "start bg shell" });
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call", toolCallId: "bg-1", title: "cargo test", kind: "execute", status: "in_progress" },
    });
    await emit({ kind: "turn-end", stopReason: "end_turn" });
    onTurnSettled.mockClear();
    onAttention.mockClear();

    // Background shell emits stdout after turn-end while idle.
    await emit({
      kind: "update",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "bg-1",
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "running 10 tests..." } }],
      },
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });

    expect(engine.result.current.isBusy("s-1")).toBe(false);
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
    expect(onTurnSettled).not.toHaveBeenCalled();
    expect(onAttention).not.toHaveBeenCalled();
  });

  it("does NOT flicker idle during a 25s reasoning pause between tools in a background-turn, and settles after text finishes", async () => {
    vi.useFakeTimers();
    const engine = renderEngine();
    await openAndFinishPrimaryTurn(engine);

    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call", toolCallId: "t-1", title: "git status", kind: "execute", status: "in_progress" },
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call_update", toolCallId: "t-1", status: "completed" },
    });
    // Flush batched updates so transcript has the completed tool.
    await act(async () => {
      vi.advanceTimersByTime(100);
    });

    // 25-second silent reasoning pause before next tool: must stay busy.
    await act(async () => {
      vi.advanceTimersByTime(25_000);
    });
    expect(engine.result.current.isBusy("s-1")).toBe(true);
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(true);

    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
    });
    await act(async () => {
      vi.advanceTimersByTime(TEXT_IDLE_SETTLE_MS + 100);
    });

    expect(engine.result.current.isBusy("s-1")).toBe(false);
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
  });

  it("settles as cancelled on Stop during background-turn, and keeps stopAskedAt for End agent if updates continue", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(tauriInternals(), "invoke");
    const onTurnSettled = vi.fn();
    const onAttention = vi.fn();
    const engine = renderEngine({ onTurnSettled, onAttention });
    await openAndFinishPrimaryTurn(engine);
    onTurnSettled.mockClear();
    onAttention.mockClear();

    // Case A: agent stops after cancel.
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } },
    });
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(true);

    act(() => engine.result.current.interrupt("s-1", engine.messages()));
    expect(engine.result.current.stopAskedAt("s-1")).toBeDefined();

    await act(async () => {
      vi.advanceTimersByTime(CANCEL_SETTLE_MS + 100);
    });
    expect(engine.result.current.isBusy("s-1")).toBe(false);
    expect(onTurnSettled).toHaveBeenCalledWith("s-1", { how: "cancelled", isBackgroundTurn: true });
    expect(onAttention).not.toHaveBeenCalled();
    expect(engine.result.current.stopAskedAt("s-1")).toBeUndefined();

    // Case B: agent ignores cancel and keeps streaming past 10s -> End agent stays reachable.
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Still going" } },
    });
    act(() => engine.result.current.interrupt("s-1", engine.messages()));
    const askedAt = engine.result.current.stopAskedAt("s-1");
    expect(askedAt).toBeDefined();

    for (let i = 0; i < 22; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await emit({
        kind: "update",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." } },
      });
    }
    expect(engine.result.current.isBusy("s-1")).toBe(true);
    expect(engine.result.current.stopAskedAt("s-1")).toBe(askedAt);

    await act(async () => {
      await engine.result.current.endAgent("s-1");
    });
    expect(spy.mock.calls.some(([cmd]) => cmd === "acp_end_agent")).toBe(true);
  });

  it("never activates background-turn during session/load replay", async () => {
    const baseInvoke = tauriInternals().invoke;
    let resolveImport: ((value: unknown) => void) | null = null;
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "acp_import_session") {
        return new Promise((resolve) => {
          resolveImport = resolve;
        });
      }
      return baseInvoke(cmd, args);
    });

    const engine = renderEngine();
    const imported: Session = { ...SESSION, acpSessionId: "acp-old" };
    let importPromise!: Promise<boolean>;
    act(() => {
      importPromise = engine.result.current.importSession(imported, { config: {} }, vi.fn());
    });

    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Replayed reply" } },
    });
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);

    await act(async () => {
      resolveImport?.({ acpSessionId: "acp-old", agentCapabilities: {}, modes: null, models: null, configOptions: [] });
      await importPromise;
    });
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
  });

  it("does not overwrite a delegated worker's lastTurn when settling a background-turn", () => {
    const updateLink = vi.fn();
    const worker: Session = {
      ...SESSION,
      id: "w-1",
      delegatedFrom: {
        sessionId: "coord-1",
        task: "run tests",
        startedAt: 1,
        reportedAt: 100,
        lastTurn: { how: "finished", endedAt: 90 },
      },
    };
    const { result } = renderHook(() =>
      useDelegation({
        sessions: [worker],
        agents: fakeProfiles,
        transcripts: { "w-1": [] },
        isBusy: () => false,
        canPrompt: () => true,
        isWaiting: () => false,
        places: createStartPlaces(),
        send: vi.fn(),
        messagesOf: vi.fn(async () => []),
        stopWorker: vi.fn(async () => true),
        isTurnUnderWay: () => false,
        canResume: () => true,
        pendingStop: () => undefined,
        resume: vi.fn(async () => "taken" as const),
        startSession: vi.fn(),
        selectSession: vi.fn(),
        updateLink,
        giveBack: vi.fn(),
        onNotice: vi.fn(),
      }),
    );

    act(() => {
      result.current.onTurnSettled("w-1", { how: "finished", isBackgroundTurn: true });
    });

    expect(updateLink).not.toHaveBeenCalled();
  });

  it("clears background-turn immediately if turn-end arrives", async () => {
    vi.useFakeTimers();
    const engine = renderEngine();
    await act(async () => {
      await engine.result.current.start(SESSION);
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
    });
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(true);

    await emit({ kind: "turn-end", stopReason: "end_turn" });
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
    expect(engine.result.current.isBusy("s-1")).toBe(false);
  });

  it("ignores completed-turn background shell tool_call_update while settling or cancelling an active background-turn", async () => {
    vi.useFakeTimers();
    const onTurnSettled = vi.fn();
    const engine = renderEngine({ onTurnSettled });
    await act(async () => {
      await engine.result.current.start(SESSION, { text: "start long bg shell" });
    });
    await emit({
      kind: "update",
      update: { sessionUpdate: "tool_call", toolCallId: "bg-1", title: "cargo test", kind: "execute", status: "in_progress" },
    });
    await emit({ kind: "turn-end", stopReason: "end_turn" });
    onTurnSettled.mockClear();

    // Unsolicited background-turn writes text and should settle in TEXT_IDLE_SETTLE_MS (5s),
    // even if bg-1 from the earlier completed turn keeps streaming stdout every second.
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      await emit({
        kind: "update",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "bg-1",
          status: "in_progress",
          content: [{ type: "content", content: { type: "text", text: `line ${i}` } }],
        },
      });
    }
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
    expect(onTurnSettled).toHaveBeenCalledWith("s-1", { how: "finished", isBackgroundTurn: true });

    // Same for Stop: bg-1 stdout must not reset CANCEL_SETTLE_MS.
    onTurnSettled.mockClear();
    await emit({
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Another turn" } },
    });
    act(() => engine.result.current.interrupt("s-1", engine.messages()));
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await emit({
        kind: "update",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "bg-1",
          status: "in_progress",
          content: [{ type: "content", content: { type: "text", text: `cancel line ${i}` } }],
        },
      });
    }
    expect(engine.result.current.isBackgroundTurn("s-1")).toBe(false);
    expect(onTurnSettled).toHaveBeenCalledWith("s-1", { how: "cancelled", isBackgroundTurn: true });
  });
});
