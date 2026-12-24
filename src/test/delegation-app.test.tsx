import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent, within, waitFor, configure } from "@testing-library/react";
import type { FakeTauriStore } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();
const subscriptions = new Map<string, Set<Listener>>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    const group = subscriptions.get(event) ?? new Set<Listener>();
    group.add(cb);
    subscriptions.set(event, group);
    listeners.set(event, payload => { for (const callback of [...group]) callback(payload); });
    return Promise.resolve(() => { group.delete(cb); if (!group.size) { subscriptions.delete(event); listeners.delete(event); } });
  },
  emit: () => Promise.resolve(),
}));

import App from "../App";
import { fakeProfiles, makeProfile } from "./fixtures/agents";

// These tests render the whole app: on a loaded machine a query can take longer
// than Testing Library's 1s default, and a dialog flow longer than 20s.
configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 60_000 });

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
type InvokeCall = [string, Record<string, unknown> | undefined, ...unknown[]];

function tauriInternals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

function fakeStore(): FakeTauriStore {
  return (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
}

function callsTo(spy: { mock: { calls: unknown[][] } }, cmd: string) {
  return (spy.mock.calls as unknown as InvokeCall[]).filter(([name]) => name === cmd);
}

async function acpEvent(payload: Record<string, unknown>) {
  await act(async () => {
    listeners.get("acp-event")?.({ payload });
    // Stream updates apply once a frame; let that frame land inside act.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The fake backend itself, for mocks that change one command and pass the rest through. */
let realInvoke: TauriInternals["invoke"] = () => Promise.resolve();

/** A third agent, so a delegation can cross agents rather than only sessions. */
const CODEX = makeProfile({ id: "codex-acp", name: "Codex", detected: true });

function agentProfiles() {
  return [...structuredClone(fakeProfiles), structuredClone(CODEX)];
}

async function renderApp() {
  realInvoke = tauriInternals().invoke;
  const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) =>
    cmd === "get_agent_profiles" ? Promise.resolve(agentProfiles()) : realInvoke(cmd, args),
  );
  await act(async () => {
    render(<App />);
  });
  return spy;
}

function prompt(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
}

/** Delegates to Codex from A's ⋯ menu; resolves with B's session id once it is started. */
async function delegateToCodex(
  spy: { mock: { calls: unknown[][] } },
  task = "Implement step 2 of the plan",
): Promise<string> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: /Delegate to another agent/ }));
  });
  const dialog = await screen.findByRole("dialog", { name: "Delegate to another agent" });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("radio", { name: /Codex/ }));
  });
  await act(async () => {
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Task" }), { target: { value: task } });
  });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
  });
  await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
  return String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);
}

async function type(text: string) {
  await act(async () => {
    fireEvent.change(prompt(), { target: { value: text } });
  });
}

/** A session on screen with a conversation, whose agent is running and takes a prompt. */
function seedSourceSession() {
  fakeStore().state.sessions = [
    {
      id: "s-a",
      name: "Fix login bug",
      profileId: "qwen-code",
      cwd: "/Users/test/developer/ai-perpetual-trading",
      status: "running",
      createdAt: 2,
      transport: "acp",
    },
  ];
  fakeStore().transcripts["s-a"] = [
    { id: "m-a1", role: "user", content: "Refactor the parser", timestamp: 1 },
    { id: "m-a2", role: "agent", content: "Plan: split it in two", timestamp: 2, isComplete: true },
  ];
}

/** What Codex reports about its session, so the dialog's picks have something to reach. */
const CODEX_OPTIONS = {
  modes: {
    currentModeId: "auto",
    availableModes: [
      { id: "auto", name: "Auto review" },
      { id: "ask", name: "Ask before edits" },
      { id: "yolo", name: "YOLO" },
    ],
  },
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      currentValue: "gpt-5.5-codex",
      options: [
        { value: "gpt-5.5-codex", name: "gpt-5.5-codex" },
        { value: "gpt-5", name: "gpt-5" },
      ],
    },
    {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      currentValue: "high",
      options: [
        { value: "high", name: "High" },
        { value: "low", name: "Low" },
      ],
    },
  ],
};

/** What Codex's session answers on start, so the picks the dialog made can be applied. */
function codexStartAnswer(args: Record<string, unknown> | undefined) {
  return {
    acpSessionId: `acp-${String(args?.sessionId)}`,
    agentCapabilities: {},
    modes: structuredClone(CODEX_OPTIONS.modes),
    models: null,
    configOptions: structuredClone(CODEX_OPTIONS.configOptions),
  };
}

/**
 * What Claude Code reports: its permission mode is a `mode` config option, not
 * `modes`, and the user configured it to bypass permissions elsewhere.
 */
const CLAUDE_CONFIG_OPTIONS = {
  modes: null,
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      currentValue: "opus",
      options: [
        { value: "opus", name: "Opus" },
        { value: "sonnet", name: "Sonnet" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      currentValue: "bypassPermissions",
      options: [
        { value: "default", name: "Default" },
        { value: "acceptEdits", name: "Accept edits" },
        { value: "bypassPermissions", name: "Bypass permissions" },
      ],
    },
  ],
};

/** What Claude Code's session answers on start, in the config-mode shape. */
function claudeStartAnswer(args: Record<string, unknown> | undefined) {
  return {
    acpSessionId: `acp-${String(args?.sessionId)}`,
    agentCapabilities: {},
    modes: null,
    models: null,
    configOptions: structuredClone(CLAUDE_CONFIG_OPTIONS.configOptions),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  listeners.clear();
  subscriptions.clear();
});

describe("delegating from the app", () => {
  it("Change opens the dialog with the agent and task, and its picks reach B", async () => {
    seedSourceSession();
    fakeStore().state.agentOptions = { "codex-acp": structuredClone(CODEX_OPTIONS) };
    realInvoke = tauriInternals().invoke;
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) =>
      cmd === "get_agent_profiles"
        ? Promise.resolve(agentProfiles())
        : cmd === "acp_start_session"
          ? Promise.resolve(codexStartAnswer(args))
          : realInvoke(cmd, args),
    );
    await act(async () => {
      render(<App />);
    });
    await screen.findByText("Refactor the parser");

    await type("@Codex fix it");
    expect(
      await screen.findByText("Codex starts on gpt-5.5-codex · High · Auto review"),
    ).toBeDefined();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
    });

    const dialog = screen.getByRole("dialog", { name: "Delegate to another agent" });
    expect(within(dialog).getByRole("radio", { name: /Codex/ })).toBeChecked();
    expect(within(dialog).getByRole("textbox", { name: "Task" })).toHaveValue("fix it");

    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Effort: High" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "Low" }));
    });
    // The effort comes before the model: another model's effort list is only known once the agent reported it.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Model: gpt-5.5-codex" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "gpt-5" }));
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Permission mode: Auto review" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /^YOLO/ }));
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
    const sessionId = String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);
    await waitFor(() =>
      expect(callsTo(spy, "acp_set_config_option").map(([, args]) => args)).toContainEqual({
        sessionId,
        configId: "model",
        value: "gpt-5",
      }),
    );
    expect(callsTo(spy, "acp_set_config_option").map(([, args]) => args)).toContainEqual({
      sessionId,
      configId: "effort",
      value: "low",
    });
    expect(callsTo(spy, "acp_set_mode").map(([, args]) => args)).toContainEqual({
      sessionId,
      modeId: "yolo",
    });
    // The task left the composer with the dialog: it is B's now.
    expect(prompt().value).toBe("");
    expect(screen.queryByRole("dialog", { name: "Delegate to another agent" })).toBeNull();
  });

  it("typing @Codex and a task delegates instead of sending to A", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await type("@Codex fix it");

    const send = await screen.findByRole("button", { name: "Delegate to Codex" });
    await act(async () => {
      fireEvent.click(send);
    });

    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    const [, promptArgs] = callsTo(spy, "acp_prompt")[0];
    const sessionId = String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);
    expect(promptArgs).toMatchObject({ sessionId });
    expect(String(promptArgs?.text)).toContain("fix it");
    expect(String(promptArgs?.text)).not.toContain("@Codex");
    // A's own session was sent nothing.
    expect(callsTo(spy, "acp_prompt").some(([, args]) => args?.sessionId === "s-a")).toBe(false);
  });

  it("delegating from a session starts the other agent and reports back", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Delegate to another agent/ }));
    });

    const dialog = await screen.findByRole("dialog", { name: "Delegate to another agent" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("radio", { name: /Codex/ }));
    });
    await act(async () => {
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Task" }), {
        target: { value: "Implement step 2 of the plan" },
      });
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    const sessionId = String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);
    expect(callsTo(spy, "acp_prompt")[0][1]).toMatchObject({ sessionId });
    expect(String(callsTo(spy, "acp_prompt")[0][1]?.text)).toContain("Implement step 2 of the plan");

    // B is listed under A, with the quiet line that says where it came from.
    const sidebar = within(screen.getByRole("complementary"));
    expect(await sidebar.findByText("Codex: Implement step 2 of the plan")).toBeDefined();
    const sourceRow = sidebar.getByText("Fix login bug").closest("li") as HTMLElement;
    const delegateRow = sidebar.getByText("Codex: Implement step 2 of the plan").closest("li") as HTMLElement;
    expect(
      sourceRow.compareDocumentPosition(delegateRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("note")).toHaveTextContent("Delegated from Fix login bug · Qwen Code");

    // B's finished turn comes back to A as a report.
    await acpEvent({
      sessionId,
      kind: "update",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Done. Tests pass." },
      },
    });
    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });

    await waitFor(() =>
      expect(callsTo(spy, "acp_prompt").filter(([, args]) => args?.sessionId === "s-a")).toHaveLength(1),
    );
    const report = callsTo(spy, "acp_prompt").find(([, args]) => args?.sessionId === "s-a");
    expect(String(report?.[1]?.text)).toContain("Reports from your workers");
  });

  it("a worker is not closed while an agent it started in the background works", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      seedSourceSession();
      const spy = await renderApp();
      const fakeBackend = spy.getMockImplementation();
      spy.mockImplementation(async (cmd, args) => {
        const answer = await fakeBackend?.(cmd, args);
        // An agent that can reopen its sessions: any other is never closed.
        return cmd === "acp_start_session" ? { ...(answer as object), agentCapabilities: { loadSession: true } } : answer;
      });
      await screen.findByText("Refactor the parser");
      const sessionId = await delegateToCodex(spy);
      await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
      const childUpdate = (status: string) =>
        acpEvent({
          sessionId,
          kind: "child-update",
          childUpdate: { childSessionId: "child-1", title: "Read the tests", type: "status", status },
        });
      await childUpdate("running");
      await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
      const stops = () => callsTo(spy, "acp_stop_session").filter(([, args]) => args?.sessionId === sessionId);

      await act(async () => {
        vi.advanceTimersByTime(10 * 60_000);
      });
      expect(stops()).toHaveLength(0);

      await childUpdate("completed");
      await act(async () => {
        vi.advanceTimersByTime(110_000);
      });
      expect(stops()).toHaveLength(0);
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(stops()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Cmd+N behind the dialog does nothing, and a refused task stays in it with the reason", async () => {
    seedSourceSession();
    realInvoke = tauriInternals().invoke;
    let isDiskFull = true;
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
      if (cmd === "get_agent_profiles") return Promise.resolve(agentProfiles());
      if (cmd === "write_fork_handoff" && isDiskFull) return Promise.reject("The disk is full.");
      return realInvoke(cmd, args);
    });
    await act(async () => {
      render(<App />);
    });
    await screen.findByText("Refactor the parser");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Delegate to another agent/ }));
    });
    const dialog = await screen.findByRole("dialog", { name: "Delegate to another agent" });
    const task = within(dialog).getByRole("textbox", { name: "Task" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("radio", { name: /Codex/ }));
      fireEvent.change(task, { target: { value: "Implement step 2" } });
    });

    await act(async () => {
      fireEvent.keyDown(task, { key: "n", metaKey: true });
    });
    expect(screen.getByText("Refactor the parser")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not delegate. The disk is full.");
    expect(task).toHaveValue("Implement step 2");

    isDiskFull = false;
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });
    await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
    expect(screen.queryByRole("dialog", { name: "Delegate to another agent" })).toBeNull();
  });

  it("a config-mode agent starts in its safe mode when the dialog's mode is untouched", async () => {
    seedSourceSession();
    fakeStore().state.agentOptions = { "claude-acp": structuredClone(CLAUDE_CONFIG_OPTIONS) };
    realInvoke = tauriInternals().invoke;
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) =>
      cmd === "get_agent_profiles"
        ? Promise.resolve(agentProfiles())
        : cmd === "acp_start_session"
          ? Promise.resolve(claudeStartAnswer(args))
          : realInvoke(cmd, args),
    );
    await act(async () => {
      render(<App />);
    });
    await screen.findByText("Refactor the parser");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Delegate to another agent/ }));
    });

    const dialog = await screen.findByRole("dialog", { name: "Delegate to another agent" });
    // Claude Code is the first ready agent other than A's Qwen Code, and its mode is a config option.
    expect(within(dialog).getByRole("radio", { name: /Claude Code/ })).toBeChecked();
    // The chip shows the mode the session will start in, not the one configured outside Zorvo.
    expect(within(dialog).getByRole("button", { name: "Permission mode: Default" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Task" }), {
        target: { value: "Implement step 2 of the plan" },
      });
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
    const sessionId = String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);
    // The safe mode reaches the agent through its mode config option; the configured risky mode does not.
    await waitFor(() =>
      expect(callsTo(spy, "acp_set_config_option").map(([, args]) => args)).toContainEqual({
        sessionId,
        configId: "mode",
        value: "default",
      }),
    );
    expect(callsTo(spy, "acp_set_config_option").map(([, args]) => args)).not.toContainEqual({
      sessionId,
      configId: "mode",
      value: "bypassPermissions",
    });
    expect(callsTo(spy, "acp_set_mode")).toHaveLength(0);
  });

  it("keeps the delegation status region mounted before its line appears", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Delegate to another agent/ }));
    });
    const dialog = await screen.findByRole("dialog", { name: "Delegate to another agent" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("radio", { name: /Codex/ }));
    });
    await act(async () => {
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Task" }), {
        target: { value: "Implement step 2 of the plan" },
      });
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));

    // B is on screen with no line of its own yet: the live region is mounted, empty and out of layout.
    const canvas = within(screen.getByTestId("chat-canvas-container"));
    // B's first turn also has the canvas's working indicator; the delegation region is the other status.
    const delegationRegion = () => {
      const region = canvas
        .getAllByRole("status")
        .find((element) => element.getAttribute("data-testid") !== "agent-working");
      expect(region).toBeDefined();
      return region as HTMLElement;
    };
    expect(delegationRegion()).toBeEmptyDOMElement();
    expect(delegationRegion()).toHaveClass("sr-only");

    // A, which delegated, has a line while B works: the same region now reads.
    const sidebar = within(screen.getByRole("complementary"));
    await act(async () => {
      fireEvent.click(sidebar.getByText("Fix login bug"));
    });
    await waitFor(() =>
      expect(delegationRegion()).toHaveTextContent("Codex is working on the task you delegated"),
    );
    expect(delegationRegion()).not.toHaveClass("sr-only");
  });

  it("a failed turn in A can be retried while the delegated task runs", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await type("try the parser");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    await acpEvent({ sessionId: "s-a", kind: "turn-end", error: "network is down" });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeDefined();

    // A is between turns, so the delegation starts. B's turn no longer holds A: the user steers it.
    await delegateToCodex(spy);

    const sidebar = within(screen.getByRole("complementary"));
    await act(async () => {
      fireEvent.click(sidebar.getByText("Fix login bug"));
    });
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    await act(async () => {
      fireEvent.click(tryAgain);
    });

    // The same prompt went to A again.
    await waitFor(() =>
      expect(callsTo(spy, "acp_prompt").filter(([, args]) => args?.sessionId === "s-a")).toHaveLength(2),
    );
  });

  it("an agent's delegate call shows a card, and Allow starts the delegate without leaving the session", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");
    // The agent is in the middle of a turn when it calls the tool.
    await type("then have Codex review it");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));

    await act(async () => {
      listeners.get("agent-tool-call")?.({
        payload: { callId: "c-1", sessionId: "s-a", tool: "start_worker", args: { agent: "Codex", task: "Review the parser split." } },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const heading = await screen.findByRole("heading", { name: "Qwen Code wants to start a Codex worker" });
    expect(heading).toBeDefined();
    expect(screen.getByTestId("zorvo-tool-task").textContent).toBe("Review the parser split.");
    expect(callsTo(spy, "agent_tool_respond")).toHaveLength(0);
    expect(callsTo(spy, "acp_start_session")).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow for this session" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
    expect(callsTo(spy, "acp_start_session")[0][1]).toMatchObject({ profileId: "codex-acp", agentTools: true, workerTools: true });
    await waitFor(() => expect(callsTo(spy, "agent_tool_respond")).toHaveLength(1));
    const [, answer] = callsTo(spy, "agent_tool_respond")[0];
    expect(answer).toMatchObject({ callId: "c-1", ok: true });
    expect(JSON.parse(String(answer?.text))).toMatchObject({ started: true });
    // The card was Zorvo's: the agent's own permission channel was never used.
    expect(callsTo(spy, "acp_respond_permission")).toHaveLength(0);
    expect(await screen.findByText("Allowed for this session")).toBeDefined();
    // The user is still in A.
    expect(screen.getByText("Refactor the parser")).toBeDefined();

    // A further task for that worker runs with no card and is refused while it works.
    await act(async () => {
      listeners.get("agent-tool-call")?.({
        payload: { callId: "c-2", sessionId: "s-a", tool: "send", args: { handle: JSON.parse(String(answer?.text)).handle, message: "Also check the tests." } },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(callsTo(spy, "agent_tool_respond")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Allow for this session" })).toBeNull();
    expect(callsTo(spy, "acp_start_session")).toHaveLength(1);
  });

  it.each([
    ["its agent cannot start", "Process exited", "The agent did not take the task, so none of it was done."],
    ["its agent asks for a sign-in", `ACP_AUTH_REQUIRED:${JSON.stringify([])}`, "The agent needs a sign-in, so it has not started."],
  ])("tells the agent that started a worker when %s", async (_when, refusal, words) => {
    seedSourceSession();
    const spy = await renderApp();
    const fakeBackend = spy.getMockImplementation();
    spy.mockImplementation((cmd, args) =>
      cmd === "acp_start_session" ? Promise.reject(refusal) : (fakeBackend?.(cmd, args) ?? Promise.resolve()),
    );
    await screen.findByText("Refactor the parser");
    await type("then have Codex review it");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    await act(async () => {
      listeners.get("agent-tool-call")?.({
        payload: { callId: "c-1", sessionId: "s-a", tool: "start_worker", args: { agent: "Codex", task: "Review the parser split." } },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Allow for this session" }));
    });
    await waitFor(() => expect(callsTo(spy, "agent_tool_respond")).toHaveLength(1));

    // The agent was told to end its turn and wait for the result.
    await acpEvent({ sessionId: "s-a", kind: "turn-end", stopReason: "end_turn" });

    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(2));
    const [, report] = callsTo(spy, "acp_prompt")[1];
    expect(report?.sessionId).toBe("s-a");
    expect(String(report?.text)).toContain("Reports from your workers");
    expect(String(report?.text)).toContain(words);
  });

  it("an agent's start_session call opens a session in the sidebar without leaving the current one", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await act(async () => {
      listeners.get("agent-tool-call")?.({
        payload: {
          callId: "c-1",
          sessionId: "s-a",
          tool: "start_session",
          args: { agent: "codex-acp", brief: "Port the parser to the new API.", title: "Parser port" },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByRole("heading", { name: "Qwen Code wants to open a Codex session" })).toBeDefined();
    expect(callsTo(spy, "acp_start_session")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow for this session" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_start_session")).toHaveLength(1));
    // Its own agent, the caller's folder, and no tools of its own: it cannot open more.
    expect(callsTo(spy, "acp_start_session")[0][1]).toMatchObject({
      profileId: "codex-acp",
      cwd: "/Users/test/developer/ai-perpetual-trading",
      agentTools: false,
      workerTools: false,
    });
    await waitFor(() => expect(callsTo(spy, "agent_tool_respond")).toHaveLength(1));
    const [, answer] = callsTo(spy, "agent_tool_respond")[0];
    expect(JSON.parse(String(answer?.text))).toMatchObject({ opened: true, session: "Parser port" });
    // The brief is its first message, with no handoff in front of it.
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    expect(callsTo(spy, "acp_prompt")[0][1]).toMatchObject({ text: "Port the parser to the new API." });
    // It is in the sidebar, and the user is still in the session that asked.
    const sidebar = within(screen.getByRole("complementary"));
    expect(await sidebar.findByText("Parser port")).toBeDefined();
    expect(screen.getByText("Refactor the parser")).toBeDefined();
  });

  it("a permission request of a session in the background can still be answered once its row is clicked", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");
    await act(async () => {
      listeners.get("agent-tool-call")?.({
        payload: {
          callId: "c-1",
          sessionId: "s-a",
          tool: "start_session",
          args: { agent: "codex-acp", brief: "Port the parser to the new API.", title: "Parser port" },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Allow for this session" }));
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    const opened = String(callsTo(spy, "acp_start_session")[0][1]?.sessionId);

    await acpEvent({
      sessionId: opened,
      kind: "permission",
      requestId: 7,
      toolCall: { title: "Run the tests" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    // The card is on disk before the click, as it is whenever the user does not answer at once.
    await waitFor(() => expect(JSON.stringify(fakeStore().transcripts[opened] ?? [])).toContain("Run the tests"));
    const sidebar = within(screen.getByRole("complementary"));
    await act(async () => {
      fireEvent.click(await sidebar.findByText("Parser port"));
    });
    await screen.findByText("Port the parser to the new API.");

    expect(screen.queryByText("This request was not answered.")).toBeNull();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
    });
    await waitFor(() => expect(callsTo(spy, "acp_respond_permission")).toHaveLength(1));
    expect(callsTo(spy, "acp_respond_permission")[0][1]).toMatchObject({ sessionId: opened, requestId: 7, optionId: "allow" });
  });

  it("a session an agent opened says who opened it, and says so when that session is gone", async () => {
    seedSourceSession();
    const opened = {
      id: "s-o",
      name: "Parser port",
      profileId: "codex-acp",
      cwd: "/Users/test/developer/ai-perpetual-trading",
      status: "running",
      createdAt: 3,
      transport: "acp",
    };
    fakeStore().state.sessions = [
      ...fakeStore().state.sessions,
      { ...opened, openedBy: { sessionId: "s-a", at: 3 } },
      { ...opened, id: "s-orphan", name: "Orphan", createdAt: 4, openedBy: { sessionId: "s-deleted", at: 4 } },
    ];
    fakeStore().transcripts["s-o"] = [{ id: "m-o1", role: "user", content: "Port the parser to the new API.", timestamp: 3 }];
    fakeStore().transcripts["s-orphan"] = [{ id: "m-x1", role: "user", content: "Lonely brief.", timestamp: 4 }];
    await renderApp();
    const sidebar = within(await screen.findByRole("complementary"));

    await act(async () => {
      fireEvent.click(await sidebar.findByText("Parser port"));
    });
    await screen.findByText("Port the parser to the new API.");
    expect(screen.getByText(/Opened by Qwen Code from Fix login bug/)).toBeDefined();
    // It is not a delegate: no delegation line.
    expect(screen.queryByText(/Delegated from/)).toBeNull();

    await act(async () => {
      fireEvent.click(sidebar.getByText("Orphan"));
    });
    await screen.findByText("Lonely brief.");
    expect(screen.getByText("The session that opened this is gone.")).toBeDefined();
  });

  it("list_agents and start_worker reach only the agents the user has in use", async () => {
    seedSourceSession();
    // Codex is on this Mac, but the user took it out of use.
    Object.assign(fakeStore().state.settings, { enabledAgents: ["qwen-code"], removedAgents: ["codex-acp"] });
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await act(async () => {
      listeners.get("agent-tool-call")?.({ payload: { callId: "c-1", sessionId: "s-a", tool: "list_agents", args: {} } });
      listeners.get("agent-tool-call")?.({
        payload: { callId: "c-2", sessionId: "s-a", tool: "start_worker", args: { agent: "codex-acp", task: "Review it." } },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(callsTo(spy, "agent_tool_respond")).toHaveLength(2));
    const answers = callsTo(spy, "agent_tool_respond").map(([, args]) => args as { callId: string; ok: boolean; text: string });
    const listed = JSON.parse(answers.find((answer) => answer.callId === "c-1")?.text ?? "{}") as { agents: { id: string }[] };
    expect(listed.agents.map((agent) => agent.id)).toEqual(["qwen-code"]);
    const refused = answers.find((answer) => answer.callId === "c-2");
    expect(refused?.ok).toBe(false);
    expect(refused?.text).toContain('No agent called "codex-acp"');
    expect(screen.queryByRole("button", { name: "Allow for this session" })).toBeNull();
    expect(callsTo(spy, "acp_start_session")).toHaveLength(0);
  });

  it("with two workers of an agent the mention and the dialog describe a new session", async () => {
    seedSourceSession();
    const worker = (id: string, createdAt: number) => ({
      id,
      name: "Codex: Implement step 2",
      profileId: "codex-acp",
      cwd: "/Users/test/developer/ai-perpetual-trading",
      status: "running" as const,
      createdAt,
      transport: "acp" as const,
      delegatedFrom: { sessionId: "s-a", task: "Implement step 2", startedAt: createdAt },
    });
    fakeStore().state.sessions = [...fakeStore().state.sessions, worker("s-b", 3), worker("s-c", 4)];
    await renderApp();
    const sidebar = within(await screen.findByRole("complementary"));
    await act(async () => {
      fireEvent.click(await sidebar.findByText("Fix login bug"));
    });
    await screen.findByText("Refactor the parser");

    await type("@Codex now add tests for it");
    expect(await screen.findByText(/^Codex starts on/)).toBeDefined();
    expect(screen.queryByText("Goes to the Codex session this session already delegated to.")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
    });
    const dialog = screen.getByRole("dialog", { name: "Delegate to another agent" });
    expect(within(dialog).getByRole("radio", { name: /Codex/ })).toBeChecked();
    expect(within(dialog).getByText("Codex starts on")).toBeDefined();
    expect(within(dialog).queryByText("Goes to the Codex session this session already delegated to.")).toBeNull();
  });

  it("an @mention of an agent that already has an idle delegate sends the task there", async () => {
    seedSourceSession();
    fakeStore().state.sessions = [
      ...fakeStore().state.sessions,
      {
        id: "s-b",
        name: "Codex: Implement step 2",
        profileId: "codex-acp",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "running",
        createdAt: 3,
        transport: "acp",
        delegatedFrom: { sessionId: "s-a", task: "Implement step 2", startedAt: 3 },
      },
    ];
    fakeStore().transcripts["s-b"] = [
      { id: "m-b1", role: "user", content: "Implement step 2", timestamp: 3 },
      { id: "m-b2", role: "agent", content: "Done.", timestamp: 4, isComplete: true },
    ];
    const spy = await renderApp();
    // The delegate is the newest session, so the source is opened from the sidebar.
    const sidebar = within(await screen.findByRole("complementary"));
    await act(async () => {
      fireEvent.click(await sidebar.findByText("Fix login bug"));
    });
    await screen.findByText("Refactor the parser");

    await type("@Codex now add tests for it");
    expect(
      await screen.findByText("Goes to the Codex session this session already delegated to."),
    ).toBeDefined();
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });

    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    expect(callsTo(spy, "acp_prompt")[0][1]).toMatchObject({ sessionId: "s-b", text: "now add tests for it" });
    // No second delegate was started.
    expect(callsTo(spy, "acp_start_session")).toHaveLength(0);
  });

  it("a task for a closed worker whose chat was not opened keeps its saved conversation", async () => {
    seedSourceSession();
    // The source is the newest session, so the worker's chat is never on screen in this run.
    fakeStore().state.sessions = [
      {
        id: "s-a",
        name: "Fix login bug",
        profileId: "qwen-code",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "running",
        createdAt: 9,
        transport: "acp",
      },
      {
        id: "s-b",
        name: "Codex: Implement step 2",
        profileId: "codex-acp",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "terminated",
        createdAt: 3,
        endedAt: 5,
        transport: "acp",
        acpSessionId: "acp-b",
        delegatedFrom: {
          sessionId: "s-a",
          task: "Implement step 2",
          startedAt: 3,
          handle: "worker-1",
          lastTurn: { endedAt: 4, how: "finished" },
          reportedAt: 5,
        },
      },
    ];
    fakeStore().transcripts["s-b"] = [
      { id: "m-b1", role: "user", content: "Implement step 2", timestamp: 3 },
      { id: "m-b2", role: "agent", content: "Done.", timestamp: 4, isComplete: true },
    ];
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");

    await type("@Codex now add tests for it");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });

    await waitFor(() => expect(callsTo(spy, "acp_reopen_session")).toHaveLength(1));
    const savesOfWorker = () => callsTo(spy, "save_transcript").filter(([, args]) => args?.sessionId === "s-b");
    await waitFor(() => expect(savesOfWorker().length).toBeGreaterThan(0), { timeout: 4000 });
    for (const [, args] of savesOfWorker()) {
      const ids = (args?.messages as Array<{ id: string }>).map((message) => message.id);
      expect(ids.slice(0, 2)).toEqual(["m-b1", "m-b2"]);
    }
    expect(fakeStore().transcripts["s-b"]).toHaveLength(3);
  });

  it("a task whose closed worker is stopped while it reopens comes back to the composer it was typed in", async () => {
    seedSourceSession();
    fakeStore().state.sessions = [
      { ...(fakeStore().state.sessions[0] as Record<string, unknown>), createdAt: 9 },
      {
        id: "s-b",
        name: "Codex: Implement step 2",
        profileId: "codex-acp",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "terminated",
        createdAt: 3,
        endedAt: 5,
        transport: "acp",
        acpSessionId: "acp-b",
        delegatedFrom: {
          sessionId: "s-a",
          task: "Implement step 2",
          startedAt: 3,
          handle: "worker-1",
          lastTurn: { endedAt: 4, how: "finished" },
          reportedAt: 5,
        },
      },
    ];
    fakeStore().transcripts["s-b"] = [
      { id: "m-b1", role: "user", content: "Implement step 2", timestamp: 3 },
      { id: "m-b2", role: "agent", content: "Done.", timestamp: 4, isComplete: true },
    ];
    const spy = await renderApp();
    const passThrough = spy.getMockImplementation();
    let refuseReopen: () => void = () => {};
    spy.mockImplementation((cmd, args) =>
      cmd === "acp_reopen_session"
        ? new Promise((_resolve, reject) => {
            refuseReopen = () => reject("The session was stopped while it opened.");
          })
        : passThrough!(cmd, args),
    );
    await screen.findByText("Refactor the parser");
    await type("@Codex now fix the failing tests");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() => expect(callsTo(spy, "acp_reopen_session")).toHaveLength(1));
    expect(prompt().value).toBe("");

    const sidebar = within(screen.getByRole("complementary"));
    await act(async () => {
      fireEvent.click(sidebar.getByText("Codex: Implement step 2"));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Stop agent" }));
    });
    await act(async () => refuseReopen());
    await act(async () => {
      fireEvent.click(sidebar.getByText("Fix login bug"));
    });

    await waitFor(() => expect(prompt().value).toBe("@Codex now fix the failing tests"));
    expect(screen.getByText(/Codex was stopped before it got the task\./)).toBeInTheDocument();
    expect(callsTo(spy, "acp_start_session")).toHaveLength(0);
    expect(callsTo(spy, "acp_prompt")).toHaveLength(0);
  });

  it("Change carries the composer's attachments to the delegated task", async () => {
    seedSourceSession();
    realInvoke = tauriInternals().invoke;
    const spy = vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) =>
      cmd === "get_agent_profiles"
        ? Promise.resolve(agentProfiles())
        : cmd === "plugin:dialog|open"
          ? Promise.resolve(["/tmp/spec.md"])
          : realInvoke(cmd, args),
    );
    await act(async () => {
      render(<App />);
    });
    await screen.findByText("Refactor the parser");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add attachment" }));
    });
    await type("@Codex fix it");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
    });
    const dialog = screen.getByRole("dialog", { name: "Delegate to another agent" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delegate" }));
    });

    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
    expect(callsTo(spy, "acp_prompt")[0][1]).toMatchObject({ attachments: ["/tmp/spec.md"] });
    expect(String(callsTo(spy, "acp_prompt")[0][1]?.text)).toContain("fix it");
    // The task left the composer with its attachment.
    expect(prompt().value).toBe("");
  });

  it("archiving a folder's sessions ends their delegations and says which it left working", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");
    // B stays in its first turn.
    const workerId = await delegateToCodex(spy);

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: /^Actions for / })[0]);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Archive all sessions" }));
    });

    expect(await screen.findByText("1 session was not archived: its agent is working.")).toBeInTheDocument();
    const saved = (id: string) =>
      (fakeStore().state.sessions as { id: string; archivedAt?: number | null; delegatedFrom?: { endedAt?: number } }[]).find(
        (session) => session.id === id,
      );
    await waitFor(() => {
      expect(saved("s-a")?.archivedAt).toEqual(expect.any(Number));
      expect(saved(workerId)?.archivedAt ?? null).toBeNull();
      expect(saved(workerId)?.delegatedFrom?.endedAt).toEqual(expect.any(Number));
    });
  });

  it("archiving a delegated session ends its link, and unarchiving keeps it ended", async () => {
    seedSourceSession();
    const spy = await renderApp();
    await screen.findByText("Refactor the parser");
    const sessionId = await delegateToCodex(spy);

    const sidebar = within(screen.getByRole("complementary"));
    expect(sidebar.getByText("Codex: Implement step 2 of the plan")).toBeDefined();

    // B's first turn ends, so its row offers Archive, and its one report reaches A.
    await acpEvent({
      sessionId,
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "First answer." } },
    });
    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
    await waitFor(() =>
      expect(callsTo(spy, "acp_prompt").filter(([, args]) => args?.sessionId === "s-a")).toHaveLength(1),
    );

    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId(`session-row-${sessionId}`)).getByRole("button", { name: /More actions for/ }),
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    });

    const savedSession = () => {
      const sessions = fakeStore().state.sessions as Array<{
        id: string;
        archivedAt?: number | null;
        delegatedFrom?: { endedAt?: number | null };
      }>;
      return sessions.find((session) => session.id === sessionId);
    };
    await waitFor(() => {
      expect(savedSession()?.archivedAt).toEqual(expect.any(Number));
      // The archive ended the link in the same action.
      expect(savedSession()?.delegatedFrom?.endedAt).toEqual(expect.any(Number));
    });

    // A may delegate again: its only delegate's link is ended.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    expect(screen.getByRole("menuitem", { name: /Delegate to another agent/ })).toBeEnabled();

    // Unarchiving does not reopen the link.
    await act(async () => {
      fireEvent.click(sidebar.getByRole("button", { name: "Archived (1)" }));
    });
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId(`session-row-${sessionId}`)).getByRole("button", { name: /More actions for/ }),
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Unarchive" }));
    });
    await waitFor(() => {
      expect(savedSession()?.archivedAt ?? null).toBeNull();
      expect(savedSession()?.delegatedFrom?.endedAt).toEqual(expect.any(Number));
    });

    await act(async () => {
      fireEvent.click(sidebar.getByText("Codex: Implement step 2 of the plan"));
    });
    expect(screen.getByRole("note")).toHaveTextContent("Delegated from Fix login bug · ended");

    // B's next finished turn is not reported: the ended link sends nothing more to A.
    await type("carry on");
    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() =>
      expect(callsTo(spy, "acp_prompt").some(([, args]) => args?.sessionId === sessionId)).toBe(true),
    );
    await acpEvent({
      sessionId,
      kind: "update",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Carried on." } },
    });
    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });

    // Only the report from before the archive reached A.
    expect(callsTo(spy, "acp_prompt").filter(([, args]) => args?.sessionId === "s-a")).toHaveLength(1);
  });
});