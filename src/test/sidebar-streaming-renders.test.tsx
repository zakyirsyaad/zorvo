import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FakeTauriStore } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const { listeners, drawn } = vi.hoisted(() => ({
  listeners: new Map<string, Listener>(),
  drawn: { rows: 0 },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
  emit: () => Promise.resolve(),
}));

vi.mock("../components/sidebar/SessionRow", async (original) => {
  const real = await original<typeof import("../components/sidebar/SessionRow")>();
  return {
    ...real,
    SessionRow: (props: Parameters<typeof real.SessionRow>[0]) => {
      drawn.rows += 1;
      return real.SessionRow(props);
    },
  };
});

import App from "../App";

const CWD = "/Users/test/developer/ai-perpetual-trading";
const OLD_SESSIONS = 12;

function fakeStore(): FakeTauriStore {
  return (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
}

async function acpEvent(payload: Record<string, unknown>) {
  await act(async () => {
    listeners.get("acp-event")?.({ payload });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const chunk = (sessionId: string, text: string) =>
  acpEvent({
    sessionId,
    kind: "update",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });

/** A window with some ended sessions and one whose agent is writing. */
async function renderStreaming(): Promise<string> {
  const store = fakeStore();
  store.state.settings.defaultAgentId = "qwen";
  store.state.sessions = Array.from({ length: OLD_SESSIONS }, (_, i) => ({
    id: `old-${i}`,
    name: `Old session ${i}`,
    profileId: "qwen-code",
    cwd: CWD,
    status: "terminated",
    transport: "acp",
    createdAt: 1000 + i,
  }));
  const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } })
    .__TAURI_INTERNALS__;
  const spy = vi.spyOn(internals, "invoke");
  await act(async () => {
    render(<App />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
  });
  const prompt = screen.getByRole("textbox", { name: "Prompt" });
  await act(async () => {
    fireEvent.change(prompt, { target: { value: "go" } });
    fireEvent.keyDown(prompt, { key: "Enter" });
  });
  await waitFor(() => expect(spy.mock.calls.filter(([cmd]) => cmd === "acp_prompt")).toHaveLength(1));
  const start = spy.mock.calls.find(([cmd]) => cmd === "acp_start_session");
  const sessionId = String((start?.[1] as { sessionId: string }).sessionId);
  await chunk(sessionId, "Hello");
  return sessionId;
}

describe("the sidebar while an agent writes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
  });

  it("draws no session row again for a streamed chunk", async () => {
    const sessionId = await renderStreaming();
    expect(screen.getByTestId("session-row-old-3")).toBeDefined();

    drawn.rows = 0;
    for (let i = 0; i < 5; i += 1) await chunk(sessionId, ` word ${i}`);

    expect(screen.getByText("Hello word 0 word 1 word 2 word 3 word 4")).toBeDefined();
    expect(drawn.rows).toBe(0);
  });

  it("still shows a status that changes, and acts on the current state", async () => {
    const sessionId = await renderStreaming();
    const row = () => screen.getByTestId(`session-row-${sessionId}`);
    expect(row().textContent).toContain("Working");

    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
    expect(row().textContent).not.toContain("Working");

    // The row's callbacks were given before the turn: they still reach the window's latest handlers.
    await act(async () => {
      fireEvent.click(screen.getByText("Old session 3"));
    });
    await waitFor(() => expect(screen.getByTestId("session-row-old-3").className.split(" ")).toContain("bg-surface-hover"));
    expect(row().className.split(" ")).not.toContain("bg-surface-hover");
  });
});
