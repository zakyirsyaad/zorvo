import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { useAcpEngine } from "../hooks/session-engine/useAcpEngine";
import { useQueuedMessages } from "../hooks/useQueuedMessages";
import { fakeProfiles } from "./fixtures/agents";
import type { ChatMessage, Session } from "../types";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;

const SESSION: Session = {
  id: "s-1",
  name: "Parser",
  profileId: "qwen",
  cwd: "/Users/test/developer/zorvo",
  status: "running",
  createdAt: 1,
  transport: "acp",
};

/** The engine and the queue wired to each other as the app wires them. */
function setup() {
  const checkpoints: Array<() => void> = [];
  const refused = new Set<string>();
  const original = internals().invoke.bind(internals());
  const spy = vi.spyOn(internals(), "invoke").mockImplementation((cmd, args) => {
    if (cmd === "create_turn_checkpoint") return new Promise((resolve) => checkpoints.push(() => resolve(null)));
    if (cmd === "acp_prompt" && refused.has(String(args?.text))) return Promise.reject("busy");
    return original(cmd, args);
  });
  let messages: ChatMessage[] = [];
  const onTurnSettled = vi.fn();
  const giveBack = vi.fn();
  const hook = renderHook(() => {
    const queueRef: { current: ReturnType<typeof useQueuedMessages> | null } = { current: null };
    const engine = useAcpEngine({
      sessions: [SESSION],
      agents: fakeProfiles,
      updateMessages: (_id, change) => {
        messages = change(messages);
      },
      patchSession: () => {},
      reportError: () => {},
      rememberOptions: () => {},
      onAuthRequired: () => {},
      onTurnSettled,
      onPromptStarted: (id) => queueRef.current?.onPromptStarted(id),
      onPromptUnsent: (id, how) => queueRef.current?.onPromptUnsent(id, how),
    });
    const queue = useQueuedMessages({
      sessionIds: ["s-1"],
      deliver: (id, message) => engine.send(id, message.text, message.attachments),
      stop: (id) => engine.interrupt(id, messages),
      giveBack,
      focusComposer: () => {},
      isWaiting: () => false,
      isTurnUnderWay: engine.isTurnUnderWay,
      isStarting: engine.isStarting,
      isEnded: () => false,
      canResume: () => true,
      agentNameOf: () => "Qwen Code",
      onNotice: () => {},
    });
    queueRef.current = queue;
    return { engine, queue };
  });
  const promptsSent = () =>
    spy.mock.calls.filter(([cmd]) => cmd === "acp_prompt").map(([, args]) => (args as { text: string }).text);
  /** Sends A, which waits for its checkpoint, and queues B behind it. */
  const sendAndQueue = async () => {
    await act(async () => void hook.result.current.engine.send("s-1", "A"));
    await waitFor(() => expect(checkpoints).toHaveLength(1));
    act(() => void hook.result.current.queue.add("s-1", "B"));
  };
  return { ...hook, checkpoints, refused, promptsSent, sendAndQueue, onTurnSettled, giveBack };
}

describe("a queued message when the prompt before it never becomes a turn", () => {
  afterEach(() => vi.restoreAllMocks());

  it("goes out when Send now stopped that prompt before it was sent", async () => {
    const { result, checkpoints, promptsSent, sendAndQueue, onTurnSettled } = setup();
    await sendAndQueue();

    act(() => result.current.queue.sendNow("s-1", result.current.queue.queueOf("s-1")[0].id));
    await act(async () => checkpoints[0]());
    await waitFor(() => expect(checkpoints).toHaveLength(2));
    await act(async () => checkpoints[1]());

    await waitFor(() => expect(promptsSent()).toEqual(["B"]));
    expect(result.current.queue.queueOf("s-1")).toEqual([]);
    // No turn ran: delegation must not hear of one.
    expect(onTurnSettled).not.toHaveBeenCalled();
  });

  it("stays, and says why, after a plain Stop", async () => {
    const { result, checkpoints, promptsSent, sendAndQueue } = setup();
    await sendAndQueue();

    act(() => result.current.engine.interrupt("s-1", []));
    await act(async () => checkpoints[0]());

    await waitFor(() => expect(result.current.queue.holdOf("s-1")).toBe("stopped"));
    expect(promptsSent()).toEqual([]);
    expect(result.current.queue.queueOf("s-1").map((message) => message.text)).toEqual(["B"]);
  });

  it("stays, and says why, when the agent refuses that prompt", async () => {
    const { result, checkpoints, refused, promptsSent, sendAndQueue } = setup();
    refused.add("A");
    await sendAndQueue();

    await act(async () => checkpoints[0]());

    await waitFor(() => expect(result.current.queue.holdOf("s-1")).toBe("refused"));
    expect(promptsSent()).toEqual(["A"]);
    expect(result.current.queue.queueOf("s-1").map((message) => message.text)).toEqual(["B"]);
  });

  it("gives a queued message stopped before it went out back once, and holds the next", async () => {
    const { result, checkpoints, giveBack } = setup();
    act(() => {
      result.current.queue.add("s-1", "B");
      result.current.queue.add("s-1", "C");
    });
    await act(async () => result.current.queue.onTurnSettled("s-1", { how: "finished" }));
    await waitFor(() => expect(checkpoints).toHaveLength(1));

    act(() => result.current.engine.interrupt("s-1", []));
    await act(async () => checkpoints[0]());

    await waitFor(() => expect(result.current.queue.holdOf("s-1")).toBe("stopped"));
    expect(giveBack.mock.calls.map(([, text]) => text)).toEqual(["B"]);
    expect(result.current.queue.queueOf("s-1").map((message) => message.text)).toEqual(["C"]);
  });
});
