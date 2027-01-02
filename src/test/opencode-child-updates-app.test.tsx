import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { fakeTauriInvoke, type FakeTauriStore } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
  emit: () => Promise.resolve(),
  emitTo: () => Promise.resolve(),
}));

import App from "../App";

function fakeStore(): FakeTauriStore {
  return (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
}

function emitAcp(payload: unknown) {
  listeners.get("acp-event")?.({ payload });
}

afterEach(() => {
  vi.restoreAllMocks();
  listeners.clear();
});

describe("OpenCode child session updates in App", () => {
  it("keeps the session Running in Sidebar, Chat, and Overview while a background subagent runs after turn-end, and clears on completed", async () => {
    const store = fakeStore();
    store.state.sessions = [
      {
        id: "s-oc",
        name: "AGENTS.md setup",
        profileId: "opencode",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "running",
        createdAt: 100,
        transport: "acp",
        acpSessionId: "ses_parent",
      },
    ];
    store.transcripts["s-oc"] = [
      { id: "m-1", role: "user", content: "Write the design spec", timestamp: 100 },
      { id: "m-2", role: "agent", content: "Spec written. Reviewer is checking it.", timestamp: 120, isComplete: true, endedNormally: true },
    ];

    vi.spyOn(
      (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof fakeTauriInvoke } }).__TAURI_INTERNALS__,
      "invoke",
    ).mockImplementation((cmd, args) => fakeTauriInvoke(cmd, args));

    await act(async () => {
      render(<App />);
    });

    const sidebar = within(screen.getByRole("complementary"));
    expect(sidebar.queryByText(/Running/)).toBeNull();
    expect(screen.queryByTestId("background-tasks-line")).toBeNull();

    // Parent turn has already ended; OpenCode pushes child_update for its background subagent.
    await act(async () => {
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: {
          rootSessionId: "ses_parent",
          childSessionId: "ses_child_1",
          parentSessionId: "ses_parent",
          depth: 1,
          title: "Builder check on redesign spec",
          type: "status",
          status: "running",
        },
      });
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: {
          rootSessionId: "ses_parent",
          childSessionId: "ses_child_1",
          parentSessionId: "ses_parent",
          depth: 1,
          title: "Builder check on redesign spec",
          type: "update",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "ses_child_1:call_1",
            title: "Builder check on redesign spec: read",
            kind: "read",
            status: "in_progress",
          },
        },
      });
    });

    // Sidebar shows Running badge and Working tab count = 1.
    expect(sidebar.getByText(/Running/)).toBeInTheDocument();
    expect(sidebar.getByRole("button", { name: /Working 1/ })).toBeInTheDocument();

    // Chat shows the background task status line with a clickable View button.
    const bgLine = screen.getByTestId("background-tasks-line");
    expect(bgLine).toHaveTextContent("1 background task running");

    // Clicking View expands Overview showing the child subagent title and latest tool activity.
    await act(async () => {
      fireEvent.click(within(bgLine).getByRole("button", { name: "View" }));
    });
    expect(screen.getByText("Builder check on redesign spec")).toBeInTheDocument();
    expect(screen.getByText("read")).toBeInTheDocument();

    // Once the child completes, Running clears from Sidebar and Chat.
    await act(async () => {
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: {
          rootSessionId: "ses_parent",
          childSessionId: "ses_child_1",
          parentSessionId: "ses_parent",
          depth: 1,
          title: "Builder check on redesign spec",
          type: "status",
          status: "completed",
        },
      });
    });

    expect(sidebar.queryByText(/Running/)).toBeNull();
    expect(screen.queryByTestId("background-tasks-line")).toBeNull();
  });

  it("clears active child subagents when the session exits", async () => {
    const store = fakeStore();
    store.state.sessions = [
      {
        id: "s-oc",
        name: "AGENTS.md setup",
        profileId: "opencode",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "running",
        createdAt: 100,
        transport: "acp",
        acpSessionId: "ses_parent",
      },
    ];
    store.transcripts["s-oc"] = [
      { id: "m-1", role: "user", content: "hi", timestamp: 100 },
      { id: "m-2", role: "agent", content: "ok", timestamp: 120, isComplete: true, endedNormally: true },
    ];

    await act(async () => {
      render(<App />);
    });

    await act(async () => {
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: {
          rootSessionId: "ses_parent",
          childSessionId: "ses_child_1",
          type: "status",
          status: "running",
          title: "Reviewer",
        },
      });
    });
    expect(screen.getByTestId("background-tasks-line")).toBeInTheDocument();

    await act(async () => {
      emitAcp({ sessionId: "s-oc", kind: "exit", code: 0 });
    });
    expect(screen.queryByTestId("background-tasks-line")).toBeNull();
  });

  it("shows a command's subagent as the session's own turn, not as a background task", async () => {
    const store = fakeStore();
    store.state.sessions = [
      {
        id: "s-oc",
        name: "Review",
        profileId: "opencode",
        cwd: "/Users/test/developer/ai-perpetual-trading",
        status: "running",
        createdAt: 100,
        transport: "acp",
        acpSessionId: "ses_parent",
      },
    ];
    store.transcripts["s-oc"] = [
      { id: "m-1", role: "user", content: "hi", timestamp: 100 },
      { id: "m-2", role: "agent", content: "ok", timestamp: 120, isComplete: true, endedNormally: true },
    ];
    await act(async () => {
      render(<App />);
    });
    const box = screen.getByRole("textbox", { name: /message|prompt/i });
    await act(async () => {
      fireEvent.change(box, { target: { value: "/code-review" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^send/i }));
    });

    const child = {
      rootSessionId: "ses_parent",
      childSessionId: "ses_review",
      parentSessionId: "ses_parent",
      depth: 1,
      title: "Comprehensive code review",
    };
    await act(async () => {
      emitAcp({ sessionId: "s-oc", kind: "turn-end", stopReason: "end_turn" });
      emitAcp({ sessionId: "s-oc", kind: "child-update", childUpdate: { ...child, type: "status", status: "created" } });
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: {
          ...child,
          type: "update",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Two problems found." } },
        },
      });
    });

    expect(await screen.findByText("Two problems found.")).toBeInTheDocument();
    expect(screen.getByText(/ is working$/)).toBeInTheDocument();
    expect(screen.queryByTestId("background-tasks-line")).toBeNull();
    expect(screen.queryByText("Comprehensive code review")).toBeNull();
    expect(screen.queryByText(/in the background/)).toBeNull();
  });

  const session = (id: string, over: Record<string, unknown> = {}) => ({
    id, name: id, profileId: "opencode", cwd: "/Users/test/developer/ai-perpetual-trading", status: "running",
    createdAt: 100, transport: "acp", acpSessionId: `acp-${id}`, ...over,
  });
  const chat = [
    { id: "m-1", role: "user", content: "hi", timestamp: 100 },
    { id: "m-2", role: "agent", content: "ok", timestamp: 120, isComplete: true, endedNormally: true },
  ];

  it("opens a running background subagent beside the chat with its text and its tools", async () => {
    const store = fakeStore();
    store.state.sessions = [session("s-oc")] as never;
    store.transcripts["s-oc"] = chat as never;
    await act(async () => {
      render(<App />);
    });
    const child = (body: Record<string, unknown>) =>
      emitAcp({
        sessionId: "s-oc",
        kind: "child-update",
        childUpdate: { rootSessionId: "acp-s-oc", childSessionId: "ses_kid", parentSessionId: "acp-s-oc", depth: 1, title: "Review router", ...body },
      });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    await act(async () => {
      child({ type: "status", status: "running" });
      child({ type: "update", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "The guard runs twice." } } });
      await settle();
    });

    await act(async () => {
      fireEvent.click(within(screen.getByTestId("background-tasks-line")).getByRole("button", { name: "View" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Open Review router\./ }));
    });
    const steps = screen.getByTestId("subagent-steps");
    expect(within(steps).getByText("The guard runs twice.")).toBeInTheDocument();

    // What comes next arrives while the tab is open, and its end keeps it readable.
    await act(async () => {
      child({ type: "update", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: " Remove one." } } });
      child({ type: "status", status: "completed" });
      await settle();
    });
    expect(within(screen.getByTestId("subagent-steps")).getByText("The guard runs twice. Remove one.")).toBeInTheDocument();
  });

  it("lists a delegated session at work in the Running section of the session that started it", async () => {
    const store = fakeStore();
    store.state.sessions = [
      session("s-oc", { createdAt: 200 }),
      session("s-worker", { name: "Gate the pull request", profileId: "claude", delegatedFrom: { sessionId: "s-oc", task: "gate", startedAt: 110, handle: "worker-1" } }),
    ] as never;
    store.transcripts["s-oc"] = chat as never;
    store.transcripts["s-worker"] = chat as never;
    await act(async () => {
      render(<App />);
    });
    await act(async () => {
      emitAcp({
        sessionId: "s-worker",
        kind: "update",
        update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read a.ts", kind: "read", status: "in_progress" },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    const running = within(screen.getByRole("region", { name: "Session overview" })).getByRole("region", { name: /^Running/ });
    expect(within(running).getByRole("button", { name: /^Open Gate the pull request\./ })).toBeInTheDocument();
  });

  it("lists a subagent OpenCode continues without reporting it", async () => {
    const store = fakeStore();
    store.state.sessions = [session("s-oc")] as never;
    store.transcripts["s-oc"] = chat as never;
    await act(async () => {
      render(<App />);
    });
    await act(async () => {
      emitAcp({
        sessionId: "s-oc",
        kind: "update",
        update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", title: "subagent", rawInput: { description: "Slow check", sessionID: "ses_old" } },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const running = within(screen.getByRole("region", { name: "Session overview" })).getByRole("region", { name: /^Running/ });
    expect(within(running).getByRole("button", { name: /^Open Slow check\./ })).toBeInTheDocument();
  });

  it("stops reading a continued subagent once its agent is gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const store = fakeStore();
      store.state.sessions = [session("s-oc")] as never;
      store.transcripts["s-oc"] = chat as never;
      const reads: unknown[] = [];
      vi.spyOn((window as unknown as { __TAURI_INTERNALS__: { invoke: typeof fakeTauriInvoke } }).__TAURI_INTERNALS__, "invoke").mockImplementation(
        async (cmd, args) => {
          if (cmd !== "acp_child_history") return fakeTauriInvoke(cmd, args);
          reads.push(args);
          return [];
        },
      );
      await act(async () => void render(<App />));
      await act(async () => {
        emitAcp({
          sessionId: "s-oc",
          kind: "update",
          update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", title: "subagent", rawInput: { sessionID: "ses_old" } },
        });
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(reads).toEqual([{ sessionId: "s-oc", childId: "ses_old" }]);
      await act(async () => {
        emitAcp({ sessionId: "s-oc", kind: "exit", code: 0 });
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(reads).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
