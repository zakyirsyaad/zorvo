import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
}));

import { useAcpEngine } from "../hooks/session-engine/useAcpEngine";
import { CANCEL_SETTLE_MS, TEXT_IDLE_SETTLE_MS, TOOL_IDLE_SETTLE_MS } from "../lib/session-activity";
import { fakeProfiles } from "./fixtures/agents";
import type { ChatMessage, Session } from "../types";

// OpenCode 2.7.0 answers a command's prompt with `end_turn` before it works on it. The order and
// shape of the updates below were recorded from `opencode acp`; ids and texts are made up.
const ROOT = "ses_root";
const CHILD = "ses_child";

const emit = (payload: Record<string, unknown>) =>
  act(async () => {
    listeners.get("acp-event")?.({ payload: { sessionId: "s-1", ...payload } });
  });
const update = (body: unknown) => emit({ kind: "update", update: body });
const child = (body: Record<string, unknown>, childSessionId = CHILD) =>
  emit({
    kind: "child-update",
    childUpdate: { rootSessionId: ROOT, childSessionId, parentSessionId: ROOT, depth: 1, title: "Code review", ...body },
  });
const childStatus = (status: string, id?: string) => child({ type: "status", status }, id);
const childUpdate = (body: unknown, id?: string) => child({ type: "update", update: body }, id);
const text = (value: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
const endTurn = (stopReason = "end_turn") => emit({ kind: "turn-end", stopReason });
const wait = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

function renderEngine(profileId = "opencode") {
  const session: Session = {
    id: "s-1",
    name: "Command",
    profileId,
    cwd: "/Users/test/developer/zorvo",
    status: "running",
    createdAt: 1,
    transport: "acp",
  };
  let messages: ChatMessage[] = [];
  const onTurnSettled = vi.fn();
  const onAttention = vi.fn();
  const hook = renderHook(() =>
    useAcpEngine({
      sessions: [session],
      agents: fakeProfiles,
      transcripts: { "s-1": messages },
      updateMessages: (_id, change) => {
        messages = change(messages);
      },
      patchSession: () => {},
      reportError: vi.fn(),
      rememberOptions: () => {},
      onAuthRequired: () => {},
      onTurnSettled,
      onAttention,
    }),
  );
  return {
    onTurnSettled,
    onAttention,
    engine: () => hook.result.current,
    messages: () => messages,
    start: (content: string) =>
      act(async () => {
        await hook.result.current.start(session, { text: content });
      }),
    send: (content: string) =>
      act(async () => {
        await hook.result.current.send("s-1", content);
      }),
    isBusy: () => hook.result.current.isBusy("s-1"),
    childTasks: () => hook.result.current.childTasks["s-1"]?.tasks ?? [],
    replyText: () => messages.filter((m) => m.role === "agent").map((m) => m.content).join("\n"),
  };
}

describe("a command OpenCode answers before it works on it", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    listeners.clear();
  });

  it("stays the running turn until the reply that comes later ends", async () => {
    const t = renderEngine();
    await t.start("/init");
    await endTurn();

    expect(t.isBusy()).toBe(true);
    expect(t.onTurnSettled).not.toHaveBeenCalled();
    expect(t.onAttention).not.toHaveBeenCalled();
    expect(t.messages()[0].emptyCommandReply).toBeUndefined();

    await wait(3_000);
    await update(text("AGENTS.md is ready."));
    await wait(100);
    expect(t.isBusy()).toBe(true);

    await wait(TEXT_IDLE_SETTLE_MS + 100);
    expect(t.isBusy()).toBe(false);
    expect(t.onTurnSettled).toHaveBeenCalledTimes(1);
    expect(t.onTurnSettled).toHaveBeenCalledWith("s-1", { how: "finished" });
    expect(t.onAttention).toHaveBeenCalledWith("s-1", "finished");
    expect(t.replyText()).toBe("AGENTS.md is ready.");
  });

  it("shows the work of a command's subagent in the chat and lists no background agent", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    await childStatus("running");
    await childUpdate({
      sessionUpdate: "tool_call",
      toolCallId: `${CHILD}:call_1`,
      title: "Code review: read",
      kind: "read",
      status: "pending",
      locations: [],
      rawInput: {},
    });
    await childUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: `${CHILD}:call_1`,
      title: "Code review: read",
      status: "completed",
      locations: [{ path: "/Users/test/developer/zorvo/a.ts" }],
    });
    await childUpdate(text("One problem found."));
    await wait(100);

    expect(t.childTasks()).toEqual([]);
    expect(t.replyText()).toBe("One problem found.");
    const tools = t.messages().flatMap((m) => m.tools ?? []);
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ name: "read", status: "completed" });
  });

  it("holds the turn through a long silence of the subagent and ends it after the agent's own report", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    await childStatus("running");
    await childUpdate(text("Reading the diff."));
    await wait(TOOL_IDLE_SETTLE_MS * 3);
    expect(t.isBusy()).toBe(true);

    await childStatus("completed");
    await wait(10_000);
    expect(t.isBusy()).toBe(true);

    await update(text("The review found nothing."));
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS + 100);
    expect(t.isBusy()).toBe(false);
    expect(t.onTurnSettled).toHaveBeenCalledTimes(1);
    expect(t.replyText()).toContain("The review found nothing.");
  });

  it("waits for the agent's report when the subagent's last words and its end come together", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    await childUpdate(text("Nothing found."));
    await childStatus("completed");
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS * 2);

    expect(t.isBusy()).toBe(true);
    expect(t.replyText()).toBe("Nothing found.");
  });

  it("ends the turn although the subagent ended with a tool still running", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    await childUpdate({ sessionUpdate: "tool_call", toolCallId: `${CHILD}:call_1`, title: "Code review: pnpm test", kind: "execute", status: "in_progress" });
    await childStatus("failed");
    await update(text("The review failed."));
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS + 100);

    expect(t.isBusy()).toBe(false);
    expect(t.messages().flatMap((m) => m.tools ?? [])[0].status).toBe("failed");
  });

  it("keeps waiting when a compaction or a new goal comes before the work", async () => {
    const t = renderEngine();
    await t.start("/goal set ship it");
    await endTurn();
    await update({
      sessionUpdate: "session_info_update",
      _meta: { "opencode/goal": { id: "g", objective: "ship it", status: "active", rounds: 0, maxRounds: 50, updatedAt: 7 } },
    });
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS * 2);
    expect(t.isBusy()).toBe(true);

    await update({ sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { status: "completed", messageId: "msg-c" } } });
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS * 2);
    expect(t.isBusy()).toBe(true);
  });

  it("shows the subagent's work in the chat when it starts before the prompt is answered", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await childStatus("created");
    await childUpdate(text("Early words."));
    await endTurn();
    await wait(TOOL_IDLE_SETTLE_MS + 100);

    expect(t.isBusy()).toBe(true);
    expect(t.childTasks()).toEqual([]);
    expect(t.replyText()).toBe("Early words.");
  });

  it("keeps a subagent the agent started itself as a background agent", async () => {
    const t = renderEngine();
    await t.start("/plan");
    await endTurn();
    await update({ sessionUpdate: "tool_call", toolCallId: "call_s", title: "subagent", kind: "other", status: "completed" });
    await childStatus("created");
    await childUpdate(text("Background words."));
    await wait(100);

    expect(t.childTasks().map((task) => task.id)).toEqual([CHILD]);
    expect(t.replyText()).not.toContain("Background words.");
  });

  it("still knows the command's subagent when a title or a retry comes before it", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await update({ sessionUpdate: "session_info_update", title: "Code review" });
    await endTurn();
    await update({ sessionUpdate: "session_info_update", _meta: { "opencode/retry": { attempt: 2, error: { message: "busy" } } } });
    await childStatus("created");
    await childUpdate(text("One problem found."));
    await wait(100);

    expect(t.childTasks()).toEqual([]);
    expect(t.replyText()).toBe("One problem found.");
  });

  it("gives no later subagent to a command that failed", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await emit({ kind: "turn-end", error: "request failed" });
    await childStatus("created");
    await wait(100);

    expect(t.isBusy()).toBe(false);
    expect(t.childTasks().map((task) => task.id)).toEqual([CHILD]);
  });

  it("keeps a subagent started under a plain message as a background agent", async () => {
    const t = renderEngine();
    await t.start("review this");
    await childStatus("created");
    await wait(100);
    expect(t.childTasks().map((task) => task.id)).toEqual([CHILD]);
  });

  it("keeps an older background agent, and the command's own subagent's subagents, in the background", async () => {
    const t = renderEngine();
    await t.start("review this");
    await childStatus("created", "ses_old");
    await endTurn();
    await t.send("/code-review");
    await childStatus("running", "ses_old");
    await endTurn();
    await childStatus("created");
    await child({ type: "status", status: "created", parentSessionId: CHILD, depth: 2 }, "ses_grandchild");
    await wait(100);

    expect(t.childTasks().map((task) => task.id)).toEqual(["ses_old", "ses_grandchild"]);
  });

  it("says the command got no reply once nothing came for a while", async () => {
    const t = renderEngine();
    await t.start("/init");
    await endTurn();
    await wait(TOOL_IDLE_SETTLE_MS + 100);

    expect(t.isBusy()).toBe(false);
    expect(t.messages()[0].emptyCommandReply).toBe(true);
    expect(t.onTurnSettled).toHaveBeenCalledWith("s-1", { how: "finished" });
  });

  it("ends soon when the command only left a note", async () => {
    const t = renderEngine();
    await t.start("/goal clear");
    await endTurn();
    await update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": null } });
    await wait(100);
    await wait(TEXT_IDLE_SETTLE_MS + 100);

    expect(t.isBusy()).toBe(false);
    expect(t.messages()[0].emptyCommandReply).toBeUndefined();
  });

  it("settles a Stop before the work began as cancelled", async () => {
    const t = renderEngine();
    await t.start("/init");
    await endTurn();
    act(() => t.engine().interrupt("s-1", t.messages()));
    await wait(CANCEL_SETTLE_MS + 100);

    expect(t.isBusy()).toBe(false);
    expect(t.onTurnSettled).toHaveBeenCalledWith("s-1", { how: "cancelled" });
    expect(t.messages()[0].emptyCommandReply).toBeUndefined();
  });

  it("does not claim a Stop worked while the command's subagent still runs", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    act(() => t.engine().interrupt("s-1", t.messages()));
    await wait(CANCEL_SETTLE_MS * 10);

    expect(t.isBusy()).toBe(true);
    expect(t.engine().stopAskedAt("s-1")).toBeDefined();

    await childStatus("interrupted");
    await wait(CANCEL_SETTLE_MS + 100);
    expect(t.isBusy()).toBe(false);
    expect(t.onTurnSettled).toHaveBeenCalledWith("s-1", { how: "cancelled" });
  });

  it("ends at once for a turn that was cancelled, for /compact, which OpenCode waits for, and for other agents", async () => {
    const cancelled = renderEngine();
    await cancelled.start("/init");
    await endTurn("cancelled");
    expect(cancelled.isBusy()).toBe(false);

    const compact = renderEngine();
    await compact.start("/compact");
    await endTurn();
    expect(compact.isBusy()).toBe(false);

    const qwen = renderEngine("qwen-code");
    await qwen.start("/init");
    await endTurn();
    expect(qwen.isBusy()).toBe(false);
    expect(qwen.messages()[0].emptyCommandReply).toBe(true);
  });

  it("ends the turn when the agent exits", async () => {
    const t = renderEngine();
    await t.start("/code-review");
    await endTurn();
    await childStatus("created");
    await emit({ kind: "exit", code: 1 });

    expect(t.isBusy()).toBe(false);
    expect(t.onTurnSettled).toHaveBeenCalledWith("s-1", { how: "exited" });
  });
});
