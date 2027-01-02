import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent, waitFor, configure } from "@testing-library/react";
import type { FakeTauriStore } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();
const subscriptions = new Map<string, Set<Listener>>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    const group = subscriptions.get(event) ?? new Set<Listener>();
    group.add(cb);
    subscriptions.set(event, group);
    listeners.set(event, (payload) => {
      for (const callback of [...group]) callback(payload);
    });
    return Promise.resolve(() => {
      group.delete(cb);
      if (!group.size) {
        subscriptions.delete(event);
        listeners.delete(event);
      }
    });
  },
  emit: () => Promise.resolve(),
}));

import App from "../App";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 60_000 });

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
type InvokeCall = [string, Record<string, unknown> | undefined, ...unknown[]];

const tauriInternals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
const fakeStore = () => (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
const callsTo = (spy: { mock: { calls: unknown[][] } }, cmd: string) =>
  (spy.mock.calls as unknown as InvokeCall[]).filter(([name]) => name === cmd).map(([, args]) => args ?? {});
const prompt = () => screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;

async function acpEvent(payload: Record<string, unknown>) {
  await act(async () => {
    listeners.get("acp-event")?.({ payload });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderApp() {
  fakeStore().state.settings.defaultAgentId = "qwen";
  const spy = vi.spyOn(tauriInternals(), "invoke");
  await act(async () => {
    render(<App />);
  });
  return spy;
}

async function send(text: string) {
  await act(async () => {
    fireEvent.change(prompt(), { target: { value: text } });
  });
  await act(async () => {
    fireEvent.keyDown(prompt(), { key: "Enter" });
  });
}

/** Starts a session the way the user does, then leaves its first turn running. */
async function startRunning(spy: { mock: { calls: unknown[][] } }) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
  });
  await send("get started");
  await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(1));
  const sessionId = String(callsTo(spy, "acp_start_session")[0].sessionId);
  await screen.findByRole("button", { name: "Stop agent" });
  return sessionId;
}

const turnEnd = (sessionId: string, extra: Record<string, unknown> = { stopReason: "end_turn" }) =>
  acpEvent({ sessionId, kind: "turn-end", ...extra });

const suggest = (sessionId: string, text: string) =>
  acpEvent({
    sessionId,
    kind: "update",
    update: { sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: [{ type: "text", text }] }] },
  });
const say = (sessionId: string) =>
  acpEvent({ sessionId, kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } });

describe("the agent's suggested next message", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
    subscriptions.clear();
  });

  it("shows after the turn, goes out only with Send, and leaves with the next turn", async () => {
    const spy = await renderApp();
    const id = await startRunning(spy);
    await say(id);
    expect(prompt().placeholder).not.toBe("run the tests");
    await turnEnd(id);
    await suggest(id, "run the tests");
    await waitFor(() => expect(prompt().placeholder).toBe("run the tests"));

    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Tab" });
    });
    expect(prompt().value).toBe("run the tests");
    expect(callsTo(spy, "acp_prompt")).toHaveLength(1);

    await act(async () => {
      fireEvent.keyDown(prompt(), { key: "Enter" });
    });
    await waitFor(() => expect(callsTo(spy, "acp_prompt")).toHaveLength(2));
    expect(JSON.stringify(callsTo(spy, "acp_prompt")[1])).toContain("run the tests");
    expect(prompt().value).toBe("");
    expect(prompt().placeholder).not.toBe("run the tests");
  });

  it("does not follow the user into a new session", async () => {
    const spy = await renderApp();
    const id = await startRunning(spy);
    await say(id);
    await turnEnd(id);
    await suggest(id, "run the tests");
    await waitFor(() => expect(prompt().placeholder).toBe("run the tests"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
    });
    expect(prompt().placeholder).not.toBe("run the tests");
    expect(screen.queryByRole("button", { name: "Use suggestion (Tab)" })).toBeNull();
  });

  it("waits while the agent's question is open", async () => {
    const spy = await renderApp();
    const id = await startRunning(spy);
    await say(id);
    await turnEnd(id);
    await suggest(id, "run the tests");
    await waitFor(() => expect(prompt().placeholder).toBe("run the tests"));
    await acpEvent({
      sessionId: id,
      kind: "permission",
      requestId: "r-1",
      toolCall: { toolCallId: "t-1", title: "Run rm -rf build", kind: "execute" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    expect(prompt().placeholder).not.toBe("run the tests");
  });
});
