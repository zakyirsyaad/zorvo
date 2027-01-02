import { afterEach, describe, expect, it, vi } from "vitest";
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
import { fakeProfiles } from "./fixtures/agents";
import type { ChatMessage, Session } from "../types";

const emit = (payload: Record<string, unknown>) =>
  act(async () => {
    listeners.get("acp-event")?.({ payload: { sessionId: "s-1", ...payload } });
  });
const suggest = (text: string | null, extra: Record<string, unknown> = {}) =>
  emit({
    kind: "update",
    update: {
      sessionUpdate: "prompt_suggestions_update",
      suggestions: text === null ? [] : [{ prompt: [{ type: "text", text }] }],
    },
    ...extra,
  });
const endTurn = () => emit({ kind: "turn-end", stopReason: "end_turn" });

async function afterATurn(protocol?: "v2") {
  const session: Session = {
    id: "s-1",
    name: "Suggestions",
    profileId: "claude-acp",
    cwd: "/Users/test/developer/zorvo",
    status: "running",
    createdAt: 1,
    transport: "acp",
  };
  let messages: ChatMessage[] = [];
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
    }),
  );
  await act(async () => {
    await hook.result.current.start(session, { text: "fix it" });
  });
  const extra = protocol ? { protocol } : {};
  await emit({ kind: "update", update: { sessionUpdate: "agent_message_chunk", messageId: "a-1", content: { type: "text", text: "Done." } }, ...extra });
  return {
    engine: () => hook.result.current,
    suggestion: () => hook.result.current.promptSuggestions["s-1"],
    messages: () => messages,
  };
}

describe("asking for predictions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
  });

  /** Whether a session's start and its resume tell the backend not to ask for any. */
  async function optsOut(over: Partial<Session>) {
    const session: Session = {
      id: "s-1",
      name: "Suggestions",
      profileId: "claude-acp",
      cwd: "/Users/test/developer/zorvo",
      status: "running",
      createdAt: 1,
      transport: "acp",
      ...over,
    };
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const spy = vi.spyOn(internals, "invoke");
    spy.mockClear();
    const hook = renderHook(() =>
      useAcpEngine({
        sessions: [session],
        agents: fakeProfiles,
        updateMessages: () => {},
        patchSession: () => {},
        reportError: vi.fn(),
        rememberOptions: () => {},
        onAuthRequired: () => {},
      }),
    );
    await act(async () => {
      await hook.result.current.start(session, { text: "fix it" });
    });
    await act(async () => {
      await hook.result.current.stop("s-1");
      await hook.result.current.resume(session, "acp-1", { text: "go on" });
    });
    return ["acp_start_session", "acp_reopen_session"].map(
      (name) => (spy.mock.calls.find(([cmd]) => cmd === name)?.[1] as { noSuggestions?: boolean }).noSuggestions,
    );
  }

  it("is left out for a session that can show none, since each costs the user a request", async () => {
    expect(await optsOut({ compareRunId: "run-1" })).toEqual([true, true]);
    expect(await optsOut({ delegatedFrom: { sessionId: "s-0", task: "parse", startedAt: 1 } })).toEqual([true, true]);
    expect(await optsOut({})).toEqual([undefined, undefined]);
    expect(await optsOut({ delegatedFrom: { sessionId: "s-0", task: "parse", startedAt: 1, endedAt: 2 } })).toEqual([undefined, undefined]);
  });
});

describe("the message an agent predicts next", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
  });

  it("is kept after a turn and adds nothing to the chat", async () => {
    const t = await afterATurn();
    await endTurn();
    const before = t.messages().length;
    await suggest("run the tests");
    expect(t.suggestion()).toBe("run the tests");
    expect(t.messages()).toHaveLength(before);
    expect(t.engine().isBusy("s-1")).toBe(false);
  });

  it("goes when the agent withdraws it", async () => {
    const t = await afterATurn();
    await endTurn();
    await suggest("run the tests");
    await suggest(null);
    expect(t.suggestion()).toBeUndefined();
  });

  it("is ignored during a turn: it answers the one before", async () => {
    const t = await afterATurn();
    await suggest("run the tests");
    expect(t.suggestion()).toBeUndefined();
    await endTurn();
    expect(t.suggestion()).toBeUndefined();
  });

  it("goes when the user sends the next message, and a late one stays away", async () => {
    const t = await afterATurn();
    await endTurn();
    await suggest("run the tests");
    await act(async () => {
      await t.engine().send("s-1", "something else");
    });
    expect(t.suggestion()).toBeUndefined();
    await suggest("run the tests");
    await endTurn();
    expect(t.suggestion()).toBeUndefined();
  });

  it("goes when the agent starts work on its own", async () => {
    const t = await afterATurn();
    await endTurn();
    await suggest("run the tests");
    await emit({ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The build finished." } } });
    expect(t.suggestion()).toBeUndefined();
  });

  it("goes when an ACP v2 agent reports that it runs", async () => {
    const t = await afterATurn("v2");
    await endTurn();
    await suggest("run the tests", { protocol: "v2" });
    expect(t.suggestion()).toBe("run the tests");
    await emit({ kind: "update", update: { sessionUpdate: "state_update", state: "running" }, protocol: "v2" });
    expect(t.suggestion()).toBeUndefined();
  });

  it("is not taken from a child session", async () => {
    const t = await afterATurn("v2");
    await endTurn();
    await suggest("run the tests", { protocol: "v2", childSessionId: "child-1" });
    expect(t.suggestion()).toBeUndefined();
  });

  it("goes when the agent exits or the session stops", async () => {
    const exited = await afterATurn();
    await endTurn();
    await suggest("run the tests");
    await emit({ kind: "exit", code: 0 });
    expect(exited.suggestion()).toBeUndefined();

    const stopped = await afterATurn();
    await endTurn();
    await suggest("run the tests");
    await act(async () => {
      await stopped.engine().stop("s-1");
    });
    expect(stopped.suggestion()).toBeUndefined();
  });
});
