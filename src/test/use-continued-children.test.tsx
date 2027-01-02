import { act, renderHook } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContinuedChildren } from "../hooks/session-engine/useContinuedChildren";
import { useAgentTaskChat } from "../hooks/useAgentTaskChat";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);
const said = (kind: string, value: string) => ({ sessionUpdate: kind, messageId: value, content: { type: "text", text: value } });
const CONTINUES = { sessionUpdate: "tool_call_update", toolCallId: "c", status: "in_progress", title: "subagent", rawInput: { description: "Slow check", sessionID: "ses_kid" } };
const TOOL = { sessionUpdate: "tool_call", toolCallId: "t", title: "bash", kind: "execute", status: "in_progress" };
const ASKED = said("user_message_chunk", "go");
const ANSWER = said("agent_message_chunk", "done");

let history: unknown;
const reads = () => invokeMock.mock.calls.filter(([command]) => command === "acp_child_history");
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  history = [ASKED];
  invokeMock.mockImplementation(async (command) => {
    if (command !== "acp_child_history") return undefined;
    if (history instanceof Error) throw history;
    return history;
  });
});
afterEach(() => {
  vi.useRealTimers();
  invokeMock.mockReset();
});

describe("useContinuedChildren", () => {
  const setup = () => {
    const onReport = vi.fn();
    const onHistory = vi.fn();
    const onLost = vi.fn();
    const { result } = renderHook(() => useContinuedChildren({ onReport, onHistory, onLost }));
    const statuses = () => onReport.mock.calls.flatMap(([, update]) => (update.type === "status" ? [update.status] : []));
    return { children: result.current, onReport, onHistory, onLost, statuses };
  };

  it("follows a continued subagent until its answer stands", async () => {
    const { children, onReport, onHistory, statuses } = setup();
    act(() => children.noteUpdate("s-1", CONTINUES));
    expect(onReport).toHaveBeenCalledWith("s-1", { childSessionId: "ses_kid", title: "Slow check", type: "status", status: "running" });

    await wait(6_000);
    expect(reads()[0]).toEqual(["acp_child_history", { sessionId: "s-1", childId: "ses_kid" }]);
    expect(onHistory.mock.lastCall?.slice(0, 2)).toEqual(["s-1", "ses_kid"]);

    history = [ASKED, ANSWER];
    await wait(25_000);
    expect(statuses()).toEqual(["running"]);
    await wait(30_000);
    expect(statuses()).toEqual(["running", "completed"]);

    await wait(6 * 60_000);
    const count = reads().length;
    await wait(10 * 60_000);
    expect(reads()).toHaveLength(count);
  });

  it("calls one that only paused after a sentence working again", async () => {
    const { children, statuses } = setup();
    history = [ASKED, said("agent_message_chunk", "Let me check the tests.")];
    act(() => children.noteUpdate("s-1", CONTINUES));
    await wait(50_000);
    expect(statuses()).toEqual(["running", "completed"]);
    history = [ASKED, said("agent_message_chunk", "Let me check the tests."), TOOL];
    await wait(60_000);
    expect(statuses()).toEqual(["running", "completed", "running"]);
  });

  it("lets one go that stopped without an answer, after half an hour without a change", async () => {
    const { children, onLost, statuses } = setup();
    history = [ASKED, TOOL];
    act(() => children.noteUpdate("s-1", CONTINUES));
    await wait(25 * 60_000);
    expect(onLost).not.toHaveBeenCalled();
    await wait(10 * 60_000);
    expect(onLost).toHaveBeenCalledWith("s-1", "ses_kid");
    expect(statuses()).toEqual(["running"]);
    const count = reads().length;
    await wait(10 * 60_000);
    expect(reads()).toHaveLength(count);
  });

  it("lets one go whose call failed", async () => {
    const { children, onLost } = setup();
    act(() => children.noteUpdate("s-1", CONTINUES));
    act(() => children.noteUpdate("s-1", { sessionUpdate: "tool_call_update", toolCallId: "c", status: "failed" }));
    expect(onLost).toHaveBeenCalledWith("s-1", "ses_kid");
    await wait(20_000);
    expect(reads()).toHaveLength(0);
  });

  it("leaves a subagent the agent itself reports alone", async () => {
    const { children, onReport } = setup();
    act(() => {
      children.noteReported("s-1", "ses_kid");
      children.noteUpdate("s-1", CONTINUES);
    });
    await wait(20_000);
    expect(onReport).not.toHaveBeenCalled();
    expect(reads()).toHaveLength(0);
  });

  it("follows one call once, and again when it is continued after it answered", async () => {
    const { children, statuses } = setup();
    history = [ASKED, ANSWER];
    act(() => {
      children.noteUpdate("s-1", CONTINUES);
      children.noteUpdate("s-1", CONTINUES);
    });
    expect(statuses()).toEqual(["running"]);
    await wait(50_000);
    act(() => children.noteUpdate("s-1", { ...CONTINUES, toolCallId: "c2" }));
    expect(statuses()).toEqual(["running", "completed", "running"]);
  });

  it("lets one go after three reads that failed, and stops when the session is forgotten", async () => {
    const { children, onLost, statuses } = setup();
    history = new Error("gone");
    act(() => children.noteUpdate("s-1", CONTINUES));
    await wait(30_000);
    expect(reads()).toHaveLength(3);
    expect(onLost).toHaveBeenCalledWith("s-1", "ses_kid");
    expect(statuses()).toEqual(["running"]);

    history = [ASKED];
    act(() => children.noteUpdate("s-2", CONTINUES));
    act(() => children.forget("s-2"));
    await wait(30_000);
    expect(reads()).toHaveLength(3);
  });
});

describe("useAgentTaskChat", () => {
  it("reads the open task while it works, once more when it ends, and nothing when none is open", async () => {
    const { result, rerender } = renderHook((props: { taskId: string | null; isWorking: boolean }) => useAgentTaskChat({ sessionId: "s-1", ...props }), {
      initialProps: { taskId: null as string | null, isWorking: false },
    });
    await wait(10_000);
    expect(reads()).toHaveLength(0);

    rerender({ taskId: "agent-1", isWorking: true });
    await wait(0);
    expect(result.current).toHaveLength(1);
    await wait(3_000);
    expect(reads()).toHaveLength(2);

    history = [ASKED, ANSWER];
    rerender({ taskId: "agent-1", isWorking: false });
    await wait(0);
    expect(result.current).toHaveLength(2);
    const count = reads().length;
    await wait(20_000);
    expect(reads()).toHaveLength(count);

    rerender({ taskId: "agent-2", isWorking: false });
    expect(result.current).toBeUndefined();
  });

  it("keeps trying, slower, while the task works and its run cannot be read", async () => {
    history = new Error("not there yet");
    const { result } = renderHook(() => useAgentTaskChat({ sessionId: "s-1", taskId: "agent-1", isWorking: true }));
    await wait(10_000);
    expect(reads()).toHaveLength(3);
    history = [ASKED];
    await wait(30_000);
    expect(result.current).toHaveLength(1);
  });

  it("gives nothing for a run that cannot be read", async () => {
    history = new Error("no file");
    const { result } = renderHook(() => useAgentTaskChat({ sessionId: "s-1", taskId: "agent-1", isWorking: false }));
    await wait(0);
    expect(result.current).toBeUndefined();
  });
});
