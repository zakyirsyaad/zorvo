import "@testing-library/jest-dom/vitest";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { ComposerDock, type ComposerDockProps, type ComposerHandle } from "../components/ComposerDock";

const suggestion = { key: "m-2:run the tests", text: "run the tests" };
const prompt = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Prompt" });
const tabButton = () => screen.queryByRole("button", { name: "Use suggestion (Tab)" });

function setup(props: Partial<ComposerDockProps> = {}) {
  const onSendMessage = vi.fn();
  const element = (over: Partial<ComposerDockProps> = {}) => (
    <ComposerDock agentName="Codex" onSendMessage={onSendMessage} suggestion={suggestion} {...props} {...over} />
  );
  const { rerender } = render(element());
  return { onSendMessage, rerender: (over: Partial<ComposerDockProps>) => rerender(element(over)) };
}

/** Presses a key in the prompt; true when the composer took it from the browser. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const event = createEvent.keyDown(prompt(), { key, ...init });
  fireEvent(prompt(), event);
  return event.defaultPrevented;
}

describe("a suggested message in the composer", () => {
  it("stands in the empty prompt where the placeholder was, and is not input", () => {
    const { onSendMessage } = setup();
    expect(prompt()).toHaveAttribute("placeholder", "run the tests");
    expect(prompt()).toHaveValue("");
    press("Enter");
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("becomes text with Tab, which sends nothing and then moves the focus again", () => {
    const { onSendMessage } = setup();
    expect(press("Tab")).toBe(true);
    expect(prompt()).toHaveValue("run the tests");
    expect(prompt()).toHaveFocus();
    expect(prompt().selectionStart).toBe("run the tests".length);
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(tabButton()).toBeNull();
    expect(press("Tab")).toBe(false);
    press("Enter");
    expect(onSendMessage).toHaveBeenCalledWith("run the tests");
  });

  it("leaves Tab alone with a modifier, and without a suggestion", () => {
    const { rerender } = setup();
    expect(press("Tab", { shiftKey: true })).toBe(false);
    expect(press("Tab", { ctrlKey: true })).toBe(false);
    rerender({ suggestion: undefined });
    expect(press("Tab")).toBe(false);
    expect(prompt()).toHaveValue("");
    expect(prompt()).toHaveAttribute("placeholder", "Reply to Codex");
  });

  it("does the same from its button", () => {
    const { onSendMessage } = setup();
    fireEvent.click(tabButton()!);
    expect(prompt()).toHaveValue("run the tests");
    expect(prompt()).toHaveFocus();
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("is dismissed with Escape until another turn suggests again", () => {
    const { rerender } = setup();
    expect(press("Escape")).toBe(true);
    expect(prompt()).toHaveAttribute("placeholder", "Reply to Codex");
    expect(press("Tab")).toBe(false);
    expect(press("Escape")).toBe(false);
    rerender({ suggestion: { key: "m-9:run the tests", text: "run the tests" } });
    expect(prompt()).toHaveAttribute("placeholder", "run the tests");
    // Back in the first session, what was dismissed there stays dismissed.
    rerender({});
    expect(prompt()).toHaveAttribute("placeholder", "Reply to Codex");
  });

  it("is not shown while Send is blocked", () => {
    setup({ sendDisabled: true, note: "Codex needs a sign-in." });
    expect(prompt()).toHaveAttribute("placeholder", "Reply to Codex");
    expect(press("Tab")).toBe(false);
    expect(prompt()).toHaveValue("");
  });

  it("gives way to what the user types", () => {
    setup();
    fireEvent.change(prompt(), { target: { value: "no" } });
    expect(tabButton()).toBeNull();
    expect(press("Tab")).toBe(false);
    expect(prompt()).toHaveValue("no");
  });

  it("gives way to an attached file", () => {
    const handleRef = createRef<ComposerHandle>();
    setup({ attachAsFiles: true, handleRef });
    act(() => handleRef.current?.insertPaths(["/tmp/a.png"]));
    expect(tabButton()).toBeNull();
    expect(prompt()).toHaveAttribute("placeholder", "Reply to Codex");
  });

  it("leaves the keys to an open command list", () => {
    setup({ commands: [{ name: "init", description: "Create an AGENTS.md" }] });
    fireEvent.change(prompt(), { target: { value: "/" } });
    press("Tab");
    expect(prompt()).toHaveValue("/init ");
  });

  it("accepts a suggested command as text, so Return sends it", () => {
    const { onSendMessage } = setup({
      commands: [{ name: "compact", description: "Summarize" }],
      suggestion: { key: "k", text: "/compact" },
    });
    press("Tab");
    press("Enter");
    expect(onSendMessage).toHaveBeenCalledWith("/compact");
  });

  it("is not taken while an input method composes", () => {
    setup();
    expect(press("Tab", { isComposing: true })).toBe(false);
    expect(prompt()).toHaveValue("");
  });

  it("grows the box to show a long suggestion whole, and shrinks it again", () => {
    const height = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
      return this.placeholder.length > 100 ? 66 : 44;
    });
    const { rerender } = setup({ suggestion: { key: "k", text: "a ".repeat(70).trim() } });
    expect(prompt().style.height).toBe("66px");
    rerender({ suggestion: undefined });
    expect(prompt().style.height).toBe("44px");
    height.mockRestore();
  });

  it("fits a long suggestion again when the prompt's width changes or it comes back on screen", () => {
    const resized: ResizeObserverCallback[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resized.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    // Out of sight, as behind Settings, an element measures nothing.
    let scrollHeight = 0;
    const height = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => scrollHeight);
    setup();
    const resizeTo = (width: number, next: number) => {
      scrollHeight = next;
      act(() => resized[0]([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
    };
    resizeTo(500, 44);
    expect(prompt().style.height).toBe("44px");
    resizeTo(260, 66);
    expect(prompt().style.height).toBe("66px");
    // Its own new height is no reason to measure again.
    resizeTo(260, 88);
    expect(prompt().style.height).toBe("66px");
    height.mockRestore();
    globalThis.ResizeObserver = original;
  });

  it("tells a screen reader what is suggested and which keys answer it", () => {
    const { rerender } = setup();
    expect(prompt()).toHaveAccessibleDescription('Codex suggests "run the tests". Press Tab to use it, or Escape to dismiss it.');
    rerender({ suggestion: undefined });
    expect(prompt()).not.toHaveAttribute("aria-describedby");
  });
});
