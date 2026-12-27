import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ComposerHandle } from "../components/ComposerDock";
import type { GiveTaskResult } from "../hooks/useDelegation";
import { useDelegateDialog, type DelegateDialogDeps } from "../hooks/useDelegateDialog";
import { NO_CHOICES } from "../lib/acp-draft";

const MENU = { clearsComposer: false, returnsFocusToMenu: true };
const STARTED: GiveTaskResult = { ok: true, kind: "started", sessionId: "s-b", sessionName: "Codex: fix it" };
const FULL: GiveTaskResult = { ok: false, reason: "4 are running. Start this one when one finishes." };

/** A start that is answered when the test says so. */
function heldStart() {
  const answers: ((result: GiveTaskResult) => void)[] = [];
  const start = vi.fn<DelegateDialogDeps["start"]>(() => new Promise((resolve) => answers.push(resolve)));
  return { start, answer: (result: GiveTaskResult) => act(async () => answers.shift()?.(result)) };
}

function setup(start: DelegateDialogDeps["start"]) {
  const clear = vi.fn();
  const deps: DelegateDialogDeps = {
    agents: [],
    agentOptions: undefined,
    probe: { ask: () => {}, stateOf: () => undefined },
    sourceId: "s-a",
    start,
    composerRef: { current: { clear } as unknown as ComposerHandle },
    menuButtonRef: { current: null },
  };
  const hook = renderHook((props: DelegateDialogDeps) => useDelegateDialog(props), { initialProps: deps });
  return { ...hook, deps, clear };
}

describe("useDelegateDialog", () => {
  it("hands the task over from the session it was opened in, whatever is on screen when Delegate is pressed", async () => {
    const start = vi.fn<DelegateDialogDeps["start"]>(() => Promise.resolve(STARTED));
    const { result, rerender, deps } = setup(start);
    act(() => result.current.open(MENU));

    rerender({ ...deps, sourceId: undefined });
    await act(async () => result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));

    expect(start).toHaveBeenCalledWith("s-a", "codex-acp", "Fix the parser", expect.anything());
  });

  it("stays open until the task is handed over, and starts it once", async () => {
    const { start, answer } = heldStart();
    const { result } = setup(start);
    act(() => result.current.open(MENU));

    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    expect(result.current.dialog).toMatchObject({ isStarting: true });
    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    expect(start).toHaveBeenCalledTimes(1);

    await answer(STARTED);
    expect(result.current.dialog).toBeNull();
  });

  it("keeps the dialog and says why when the task is refused, and leaves the composer alone", async () => {
    const { start, answer } = heldStart();
    const { result, clear } = setup(start);
    act(() => result.current.open({ clearsComposer: true, returnsFocusToMenu: false }));

    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    await answer(FULL);

    expect(result.current.dialog).toMatchObject({
      isStarting: false,
      refusal: "Could not delegate. 4 are running. Start this one when one finishes.",
    });
    expect(clear).not.toHaveBeenCalled();
  });

  it("comes back with the task when it was closed before the refusal", async () => {
    const { start, answer } = heldStart();
    const { result } = setup(start);
    act(() => result.current.open(MENU));

    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    act(() => result.current.close());
    expect(result.current.dialog).toBeNull();
    await answer(FULL);

    expect(result.current.dialog).toMatchObject({ initialAgentId: "codex-acp", initialTask: "Fix the parser" });
  });

  it("clears the composer it was opened from, but not one the user went back to meanwhile", async () => {
    const { start, answer } = heldStart();
    const { result, clear } = setup(start);
    const change = { clearsComposer: true, returnsFocusToMenu: false };
    act(() => result.current.open(change));
    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    act(() => result.current.close());
    await answer(STARTED);
    expect(clear).not.toHaveBeenCalled();

    act(() => result.current.open(change));
    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    await answer(STARTED);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("shows the task still being handed over when it is opened again meanwhile", async () => {
    const { start, answer } = heldStart();
    const { result } = setup(start);
    act(() => result.current.open(MENU));
    act(() => void result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));
    act(() => result.current.close());

    act(() => result.current.open(MENU));
    expect(result.current.dialog).toMatchObject({ isStarting: true, initialTask: "Fix the parser" });

    await answer(STARTED);
    expect(result.current.dialog).toBeNull();
  });

  it("says a hand-over that broke, rather than waiting for it", async () => {
    const { result } = setup(() => Promise.reject(new Error("disk full")));
    act(() => result.current.open(MENU));

    await act(async () => result.current.delegate("codex-acp", "Fix the parser", NO_CHOICES));

    expect(result.current.dialog).toMatchObject({ isStarting: false, refusal: "Could not delegate. Error: disk full" });
  });
});
