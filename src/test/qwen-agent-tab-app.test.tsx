import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { fakeTauriInvoke, type FakeTauriStore } from "./setup";

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
  emitTo: () => Promise.resolve(),
}));

import App from "../App";

const said = (kind: string, text: string) => ({ sessionUpdate: kind, messageId: text, content: { type: "text", text } });

afterEach(() => vi.restoreAllMocks());

describe("a Qwen Code background agent in App", () => {
  it("shows its whole run in its tab, and reads nothing before the tab is open", async () => {
    const store = (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
    store.state.sessions = [
      { id: "s-q", name: "Flaky test", profileId: "qwen-code", cwd: "/w", status: "running", createdAt: 1, transport: "acp", acpSessionId: "q-1" },
    ] as never;
    store.transcripts["s-q"] = [
      { id: "m-1", role: "user", content: "Find it", timestamp: 1 },
      { id: "m-2", role: "agent", content: "Started.", timestamp: 2, isComplete: true, tools: [{ id: "c", name: "Agent", status: "completed", providerToolName: "agent" }] },
    ] as never;
    const task = { id: "agent-1", label: "Look for it", description: "", status: "working", isBackground: true, activities: [{ name: "read_file", description: "a.ts" }] };
    const reads: unknown[] = [];
    vi.spyOn((window as unknown as { __TAURI_INTERNALS__: { invoke: typeof fakeTauriInvoke } }).__TAURI_INTERNALS__, "invoke").mockImplementation(
      async (cmd, args) => {
        if (cmd === "acp_agent_tasks") return { tasks: [task], more: 0 };
        if (cmd !== "acp_child_history") return fakeTauriInvoke(cmd, args);
        reads.push(args);
        return [said("user_message_chunk", "Find the flaky test"), said("agent_message_chunk", "Reading the tests first.")];
      },
    );
    await act(async () => void render(<App />));

    const row = await within(screen.getByRole("region", { name: "Session overview" })).findByRole("button", { name: /^Open Look for it\./ });
    expect(reads).toEqual([]);
    await act(async () => void fireEvent.click(row));

    expect(await screen.findByText("Reading the tests first.")).toBeInTheDocument();
    expect(screen.getByRole("note", { name: "Qwen Code asked" })).toHaveTextContent("Find the flaky test");
    expect(screen.queryByText(/reports only the newest steps/)).not.toBeInTheDocument();
    expect(reads[0]).toEqual({ sessionId: "s-q", childId: "agent-1" });
  });
});
