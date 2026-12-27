import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import type { FakeTauriStore } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
  emit: () => Promise.resolve(),
}));

type ActionCallback = (event: { actionId: string; inputValue: string | null; notification: { extra?: Record<string, unknown> } | null }) => void;
const notifications = vi.hoisted(() => ({
  sent: [] as { title: string; body?: string; extra?: Record<string, unknown> }[],
  actionListeners: new Set<ActionCallback>(),
}));
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: () => Promise.resolve(true),
  requestPermission: () => Promise.resolve("granted"),
  sendNotification: (options: { title: string; body?: string; extra?: Record<string, unknown> }) => notifications.sent.push(options),
  onAction: (cb: ActionCallback) => {
    notifications.actionListeners.add(cb);
    return Promise.resolve({ unregister: () => Promise.resolve(notifications.actionListeners.delete(cb)) });
  },
}));

const windows = vi.hoisted(() => {
  const steps: string[] = [];
  // Window commands sent together run in any order, so each of these takes a moment.
  const later = (step: string) => () =>
    new Promise<void>((resolve) => {
      setTimeout(() => {
        steps.push(step);
        resolve();
      });
    });
  return {
    focused: [] as boolean[],
    steps,
    unminimize: later("unminimize"),
    show: later("show"),
    setFocus: () => {
      steps.push("setFocus");
      return Promise.resolve();
    },
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getAllWindows: () => Promise.resolve(windows.focused.map((focused) => ({ isFocused: () => Promise.resolve(focused) }))),
  getCurrentWindow: () => ({ unminimize: windows.unminimize, show: windows.show, setFocus: windows.setFocus }),
}));

import App from "../App";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
const fakeStore = () => (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;

async function startQwenAndSend(text: string): Promise<string> {
  fakeStore().state.settings.defaultAgentId = "qwen";
  const spy = vi.spyOn(internals(), "invoke");
  await act(async () => {
    render(<App />);
  });
  const prompt = screen.getByRole("textbox", { name: "Prompt" });
  await act(async () => {
    fireEvent.change(prompt, { target: { value: text } });
    fireEvent.keyDown(prompt, { key: "Enter" });
  });
  await waitFor(() => expect(spy.mock.calls.some(([cmd]) => cmd === "acp_prompt")).toBe(true));
  const start = spy.mock.calls.find(([cmd]) => cmd === "acp_start_session");
  return String((start?.[1] as { sessionId?: string })?.sessionId);
}

async function acpEvent(payload: Record<string, unknown>) {
  await act(async () => {
    listeners.get("acp-event")?.({ payload });
  });
}

describe("Notifications", () => {
  beforeEach(() => {
    notifications.sent.length = 0;
    notifications.actionListeners.clear();
    windows.focused = [false, false];
    windows.steps.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    listeners.clear();
  });

  it("notifies when an agent needs an answer or finishes while the app is in the background", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const sessionId = await startQwenAndSend("clean up the build");

    await acpEvent({
      sessionId,
      kind: "permission",
      requestId: 1,
      toolCall: { title: "Delete build" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });

    await waitFor(() => expect(notifications.sent).toHaveLength(2));
    expect(notifications.sent[0]).toMatchObject({
      title: "clean up the build",
      body: expect.stringMatching(/needs your answer/i),
      extra: { sessionId },
    });
    expect(notifications.sent[1]).toMatchObject({
      body: expect.stringMatching(/finished/i),
      extra: { sessionId },
    });
  });

  it("opens the session from a clicked notification even after switching away", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const sessionId = await startQwenAndSend("clean up the build");

    // Switch away to a new draft so the session is no longer active.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
    });
    expect(screen.queryByText("clean up the build", { selector: "h1, [data-testid='session-title']" })).toBeNull();

    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
    await waitFor(() => expect(notifications.sent).toHaveLength(1));

    // Simulate clicking the OS notification.
    await act(async () => {
      for (const cb of notifications.actionListeners) {
        cb({ actionId: "tap", inputValue: null, notification: notifications.sent[0] });
      }
    });

    // A closed window is only hidden, and focus does nothing to it until it is shown.
    await waitFor(() => expect(windows.steps).toEqual(["unminimize", "show", "setFocus"]));
    expect(screen.getByPlaceholderText("Reply to Qwen Code")).toBeTruthy();
    // Clicking a notification for a deleted/unknown session is a safe no-op.
    await act(async () => {
      for (const cb of notifications.actionListeners) {
        cb({ actionId: "tap", inputValue: null, notification: { extra: { sessionId: "non-existent" } } });
      }
    });
    expect(screen.getByPlaceholderText("Reply to Qwen Code")).toBeTruthy();
  });

  it("stays quiet while the user is looking at the app", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const sessionId = await startQwenAndSend("hi");

    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(notifications.sent).toHaveLength(0);
  });

  it("stays quiet while the user watches the session in a popout window", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    windows.focused = [false, true];
    const sessionId = await startQwenAndSend("hi");

    await acpEvent({ sessionId, kind: "turn-end", stopReason: "end_turn" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(notifications.sent).toHaveLength(0);
  });
});

