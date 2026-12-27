import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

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

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

function tauriInternals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

const SESSION: Session = {
  id: "s-1",
  name: "Stuck glob",
  profileId: "qwen",
  cwd: "/Users/test/developer/zorvo",
  status: "running",
  createdAt: 1,
  transport: "acp",
};

const emit = (payload: Record<string, unknown>) =>
  act(async () => {
    listeners.get("acp-event")?.({ payload: { sessionId: "s-1", ...payload } });
  });

function renderEngine({
  reportError = vi.fn(),
  onTurnSettled = vi.fn(),
  onNotStarted = vi.fn(),
}: {
  reportError?: (message: string) => void;
  onTurnSettled?: (id: string, end: unknown) => void;
  onNotStarted?: (id: string, why: string) => void;
} = {}) {
  let sessions: Session[] = [SESSION];
  let messages: ChatMessage[] = [];
  const hook = renderHook(() =>
    useAcpEngine({
      sessions,
      agents: fakeProfiles,
      updateMessages: (_id, change) => {
        messages = change(messages);
      },
      patchSession: (_id, patch) => {
        sessions = sessions.map((s) => ({ ...s, ...patch }));
      },
      reportError,
      rememberOptions: () => {},
      onAuthRequired: () => {},
      onTurnSettled,
      onNotStarted,
    }),
  );
  return {
    ...hook,
    session: () => sessions[0],
    messages: () => messages,
    remove: () => {
      sessions = [];
      hook.rerender();
    },
  };
}

async function startTurn(engine: ReturnType<typeof renderEngine>) {
  await act(async () => {
    await engine.result.current.start(SESSION, { text: "find the screenshot" });
  });
  await waitFor(() => expect(engine.result.current.isBusy("s-1")).toBe(true));
}

describe("useAcpEngine when Stop is pressed", () => {
  afterEach(() => vi.restoreAllMocks());

  it("remembers when Stop was pressed until the turn ends", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    expect(engine.result.current.stopAskedAt("s-1")).toBeUndefined();

    const before = Date.now();
    act(() => engine.result.current.interrupt("s-1", []));
    expect(engine.result.current.stopAskedAt("s-1")).toBeGreaterThanOrEqual(before);

    await emit({ kind: "turn-end", stopReason: "cancelled" });
    expect(engine.result.current.stopAskedAt("s-1")).toBeUndefined();
  });

  it("keeps the first Stop's time when Stop is pressed again", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    act(() => engine.result.current.interrupt("s-1", []));
    now.mockReturnValue(9_000);
    act(() => engine.result.current.interrupt("s-1", []));

    expect(engine.result.current.stopAskedAt("s-1")).toBe(1_000);
  });

  it("ends the agent's process, and the exit it causes ends the session", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke");
    const engine = renderEngine();
    await startTurn(engine);
    act(() => engine.result.current.interrupt("s-1", []));

    let ended = false;
    await act(async () => {
      ended = await engine.result.current.endAgent("s-1");
    });
    expect(ended).toBe(true);
    // The whole process goes, not this session's route: a native fork shares it.
    expect(spy.mock.calls.filter(([cmd]) => cmd === "acp_end_agent").map(([, args]) => args)).toEqual([{ sessionId: "s-1" }]);
    expect(spy.mock.calls.some(([cmd]) => cmd === "acp_stop_session")).toBe(false);

    await emit({ kind: "exit", code: null });
    expect(engine.session().status).toBe("terminated");
    expect(engine.result.current.stopAskedAt("s-1")).toBeUndefined();
  });

  it("settles a permission card once Stop has answered it, so End agent can show", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    await emit({
      kind: "permission",
      requestId: 7,
      toolCall: { title: "Delete build" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    const pending = () => engine.messages().filter((m) => m.actionCard?.status === "pending");
    expect(pending()).toHaveLength(1);

    await act(async () => {
      engine.result.current.interrupt("s-1", engine.messages());
    });

    await waitFor(() => expect(pending()).toHaveLength(0));
  });

  it("records no Stop for a session whose turn already ended", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    await emit({ kind: "turn-end", stopReason: "end_turn" });

    act(() => engine.result.current.interrupt("s-1", []));

    expect(engine.result.current.stopAskedAt("s-1")).toBeUndefined();
  });

  it("treats an agent already gone as ended, with no notice", async () => {
    const reportError = vi.fn();
    const engine = renderEngine({ reportError });
    await startTurn(engine);
    const real = tauriInternals().invoke.bind(tauriInternals());
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) =>
      cmd === "acp_end_agent" ? Promise.reject("Session 's-1' not found") : real(cmd, args),
    );

    let ended = false;
    await act(async () => {
      ended = await engine.result.current.endAgent("s-1");
    });

    expect(ended).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("settles nothing for an exit that follows Zorvo's own stop", async () => {
    const onTurnSettled = vi.fn();
    const engine = renderEngine({ onTurnSettled });
    await startTurn(engine);
    await act(async () => {
      await engine.result.current.stop("s-1");
    });

    await emit({ kind: "exit", code: 0 });
    await emit({ kind: "turn-end", stopReason: "cancelled" });

    expect(onTurnSettled).not.toHaveBeenCalled();
  });
});

describe("useAcpEngine turn checks and marks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("says a turn is under way from the moment a prompt is out until it ends", async () => {
    const engine = renderEngine();
    expect(engine.result.current.isTurnUnderWay("s-1")).toBe(false);
    await startTurn(engine);
    expect(engine.result.current.isTurnUnderWay("s-1")).toBe(true);
    await emit({ kind: "turn-end", stopReason: "end_turn" });
    expect(engine.result.current.isTurnUnderWay("s-1")).toBe(false);
  });

  it("says a turn is under way while a launch opens, before its prompt is written", async () => {
    const real = tauriInternals().invoke.bind(tauriInternals());
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(tauriInternals(), "invoke").mockImplementation(async (cmd, args) => {
      if (cmd === "acp_start_session") await held;
      return real(cmd, args);
    });
    const engine = renderEngine();
    let launching: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      launching = engine.result.current.start(SESSION, { text: "go" });
      await Promise.resolve();
    });
    expect(engine.result.current.isTurnUnderWay("s-1")).toBe(true);
    await act(async () => {
      release();
      await launching;
    });
  });

  it("puts the first message's marks on the user message a launch adds", async () => {
    const engine = renderEngine();
    await act(async () => {
      await engine.result.current.start(SESSION, {
        text: "Also fix the tests",
        marks: { delegationTask: { agentName: "Claude Code", agentId: "claude-acp" } },
      });
    });
    expect(engine.messages().at(0)).toMatchObject({
      role: "user",
      content: "Also fix the tests",
      delegationTask: { agentName: "Claude Code", agentId: "claude-acp" },
    });
  });
});

describe("useAcpEngine when Stop is pressed before the prompt goes out", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never sends a message whose pre-turn checkpoint was still being taken", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    await emit({ kind: "turn-end", stopReason: "end_turn" });

    let finishCheckpoint!: (sha: string | null) => void;
    const original = tauriInternals().invoke.bind(tauriInternals());
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "create_turn_checkpoint") return new Promise((resolve) => (finishCheckpoint = resolve));
      return original(cmd, args);
    });

    let taken: boolean | undefined;
    await act(async () => {
      void engine.result.current.send("s-1", "rename the files").then((value) => (taken = value));
      await Promise.resolve();
    });
    await waitFor(() => expect(spy).toHaveBeenCalledWith("create_turn_checkpoint", expect.anything(), undefined));
    act(() => engine.result.current.interrupt("s-1", []));
    await act(async () => {
      finishCheckpoint("a".repeat(40));
      await Promise.resolve();
    });

    await waitFor(() => expect(taken).toBe(false));
    expect(spy.mock.calls.filter(([cmd]) => cmd === "acp_prompt")).toEqual([]);
    expect(engine.messages().some((message) => message.content === "rename the files")).toBe(false);
  });

  it("sends only the new message when the session was ended and continued while the old one's checkpoint was taken", async () => {
    const engine = renderEngine();
    await startTurn(engine);
    await emit({ kind: "turn-end", stopReason: "end_turn" });
    const checkpoints: Array<(sha: string | null) => void> = [];
    const original = tauriInternals().invoke.bind(tauriInternals());
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "create_turn_checkpoint") return new Promise((resolve) => checkpoints.push(resolve));
      return original(cmd, args);
    });

    let isOldTaken: boolean | undefined;
    let isNewTaken: boolean | undefined;
    await act(async () => {
      void engine.result.current.send("s-1", "OLD message").then((value) => (isOldTaken = value));
    });
    await waitFor(() => expect(checkpoints).toHaveLength(1));
    act(() => engine.result.current.interrupt("s-1", []));
    await act(async () => void (await engine.result.current.stop("s-1")));
    await act(async () => {
      void engine.result.current.resume(SESSION, "acp-1", { text: "NEW message" }).then((value) => (isNewTaken = value));
    });
    await waitFor(() => expect(checkpoints).toHaveLength(2));
    await act(async () => checkpoints[0](null));
    await act(async () => checkpoints[1](null));

    await waitFor(() => expect(isNewTaken).toBe(true));
    expect(isOldTaken).toBe(false);
    expect(promptsIn(spy)).toEqual(["NEW message"]);
    expect(engine.messages().some((message) => message.content === "OLD message")).toBe(false);
    expect(engine.result.current.isTurnUnderWay("s-1")).toBe(true);
  });
});

const promptsIn = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([cmd]) => cmd === "acp_prompt").map(([, args]) => (args as { text: string }).text);

describe("useAcpEngine when Stop is pressed while the agent opens", () => {
  afterEach(() => vi.restoreAllMocks());

  /** Holds the open, so the test decides when and how the backend answers it. */
  function holdOpen(command: string) {
    const original = tauriInternals().invoke.bind(tauriInternals());
    const answers: Array<{ succeed: () => void; refuse: () => void }> = [];
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd !== command) return original(cmd, args);
      return new Promise((resolve, reject) =>
        answers.push({
          succeed: () => resolve(original(cmd, args)),
          refuse: () => reject("The session was stopped while it opened."),
        }),
      );
    });
    return { spy, answers };
  }

  it.each([
    ["start", "acp_start_session", "refuse"],
    ["start", "acp_start_session", "succeed"],
    ["resume", "acp_reopen_session", "refuse"],
    ["resume", "acp_reopen_session", "succeed"],
  ] as const)("hands the message back after a %s (%s, the backend's answer: %s)", async (action, command, answer) => {
    const { spy, answers } = holdOpen(command);
    const reportError = vi.fn();
    const engine = renderEngine({ reportError });
    const first = { text: "rename the files", context: "EARLIER CONVERSATION" };

    let taken: boolean | undefined;
    await act(async () => {
      const { start, resume } = engine.result.current;
      void (action === "start" ? start(SESSION, first) : resume(SESSION, "acp-1", first)).then((value) => (taken = value));
    });
    await act(async () => engine.result.current.interrupt("s-1", []));
    await act(async () => answers[0][answer]());

    await waitFor(() => expect(taken).toBe(false));
    expect(engine.messages().some((message) => message.content === "rename the files")).toBe(false);
    expect(promptsIn(spy)).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
    spy.mockRestore();

    // What the agent was to be told with it goes with the message the user sends next.
    const next = vi.spyOn(tauriInternals(), "invoke");
    await act(async () => void (await engine.result.current.resume(SESSION, "acp-1", { text: "rename them now" })));
    expect(promptsIn(next)).toEqual(["EARLIER CONVERSATION\n\nrename them now"]);
  });

  it("hands the message back when Stop lands while the picks are applied", async () => {
    const { spy, answers } = holdOpen("acp_set_mode");
    const engine = renderEngine();

    let taken: boolean | undefined;
    await act(async () => {
      void engine.result.current.start(SESSION, { text: "rename the files" }).then((value) => (taken = value));
    });
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => engine.result.current.interrupt("s-1", []));
    await act(async () => answers[0].refuse());

    await waitFor(() => expect(taken).toBe(false));
    expect(engine.messages().some((message) => message.content === "rename the files")).toBe(false);
    expect(promptsIn(spy)).toEqual([]);
  });

  it("writes nothing and gives nothing back for a session deleted meanwhile", async () => {
    const { answers } = holdOpen("acp_start_session");
    const engine = renderEngine();
    let taken: boolean | undefined;
    await act(async () => {
      void engine.result.current.start(SESSION, { text: "rename the files" }).then((value) => (taken = value));
    });
    act(() => engine.remove());
    await act(async () => void engine.result.current.stop("s-1"));
    const before = engine.messages();
    await act(async () => answers[0].refuse());

    await waitFor(() => expect(taken).toBe(true));
    expect(engine.messages()).toBe(before);
  });

  const TASK = {
    text: "check it again",
    marks: { delegationTask: { agentName: "Claude Code", agentId: "claude-acp" } },
  };

  it.each([
    ["the agent reopens", "acp_reopen_session"],
    ["the picks are applied", "acp_set_mode"],
    ["the checkpoint is taken", "create_turn_checkpoint"],
  ])("tells the caller a worker's further task was stopped while %s", async (_when, command) => {
    const { spy, answers } = holdOpen(command);
    const engine = renderEngine();
    const onStopped = vi.fn();
    let taken: boolean | undefined;
    await act(async () => {
      void engine.result.current.resume(SESSION, "acp-1", TASK, undefined, onStopped).then((value) => (taken = value));
    });
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => engine.result.current.interrupt("s-1", []));
    await act(async () => answers[0].refuse());

    await waitFor(() => expect(taken).toBe(false));
    expect(onStopped).toHaveBeenCalledTimes(1);
    expect(promptsIn(spy)).toEqual([]);
    expect(engine.messages().some((message) => message.content === "check it again")).toBe(false);
  });

  it("tells the caller a worker's further task was stopped when the user continued the worker meanwhile", async () => {
    const { spy, answers } = holdOpen("acp_reopen_session");
    const engine = renderEngine();
    const onStopped = vi.fn();
    await act(async () => void engine.result.current.resume(SESSION, "acp-1", TASK, undefined, onStopped));
    await act(async () => engine.result.current.interrupt("s-1", []));
    await act(async () => void engine.result.current.resume(SESSION, "acp-1", { text: "do this instead" }));
    await act(async () => answers[0].refuse());
    await act(async () => answers[1].succeed());

    await waitFor(() => expect(promptsIn(spy)).toEqual(["do this instead"]));
    expect(onStopped).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the agent opens", "acp_start_session"],
    ["the picks are applied", "acp_set_mode"],
    ["the checkpoint is taken", "create_turn_checkpoint"],
  ])("says a new session was stopped before its first turn while %s", async (_when, command) => {
    const { answers } = holdOpen(command);
    const onNotStarted = vi.fn();
    const engine = renderEngine({ onNotStarted });
    await act(async () => void engine.result.current.start(SESSION, { text: "rename the files" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => engine.result.current.interrupt("s-1", []));
    await act(async () => answers[0].refuse());

    await waitFor(() => expect(onNotStarted.mock.calls).toEqual([["s-1", "cancelled"]]));
  });

  it("does not call a reopen the agent refused by itself a stop", async () => {
    const { answers } = holdOpen("acp_reopen_session");
    const engine = renderEngine();
    const onStopped = vi.fn();
    let taken: boolean | undefined;
    await act(async () => {
      void engine.result.current.resume(SESSION, "acp-1", TASK, undefined, onStopped).then((value) => (taken = value));
    });
    await act(async () => answers[0].refuse());

    await waitFor(() => expect(taken).toBe(false));
    expect(onStopped).not.toHaveBeenCalled();
  });
});

describe("useAcpEngine when a new session gets no first turn", () => {
  afterEach(() => vi.restoreAllMocks());

  const startRefusedBy = async (command: string, error: string) => {
    const original = tauriInternals().invoke.bind(tauriInternals());
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => (cmd === command ? Promise.reject(error) : original(cmd, args)));
    const onNotStarted = vi.fn();
    const onTurnSettled = vi.fn();
    const engine = renderEngine({ onNotStarted, onTurnSettled });
    await act(async () => void (await engine.result.current.start(SESSION, { text: "rename the files" })));
    // No turn ran: what waits for a turn's end, the message queue among them, hears nothing.
    expect(onTurnSettled).not.toHaveBeenCalled();
    return onNotStarted;
  };

  it("says so when the agent cannot open the session", async () => {
    expect((await startRefusedBy("acp_start_session", "Process exited")).mock.calls).toEqual([["s-1", "failed"]]);
  });

  it("says so when the agent does not take the message", async () => {
    expect((await startRefusedBy("acp_prompt", "Busy")).mock.calls).toEqual([["s-1", "failed"]]);
  });

  it("says that the agent asks for a sign-in", async () => {
    const onNotStarted = await startRefusedBy("acp_start_session", `ACP_AUTH_REQUIRED:${JSON.stringify([])}`);
    expect(onNotStarted.mock.calls).toEqual([["s-1", "sign-in"]]);
  });

  it("says nothing when the first turn runs", async () => {
    const onNotStarted = vi.fn();
    await startTurn(renderEngine({ onNotStarted }));
    expect(onNotStarted).not.toHaveBeenCalled();
  });
});
