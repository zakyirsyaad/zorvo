import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Inspector } from "../components/inspector/Inspector";
import { useInspectorWidth } from "../hooks/useInspectorWidth";
import { SelectionToolbar } from "../components/chat/SelectionToolbar";
import { SlashCommandMenu } from "../components/composer/SlashCommandMenu";
import { useBackgroundProcesses, BACKGROUND_POLL_MS } from "../hooks/useBackgroundProcesses";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Wave 2 interaction smoothness and rendering performance", () => {
  it("shows a drag shield during Inspector resize and resets width on double-click", () => {
    const onResize = vi.fn();
    render(
      <Inspector tab="files" tabs={["changes", "files", "terminal"]} width={520} onSelect={vi.fn()} onResize={onResize} onClose={vi.fn()}>
        <div>body</div>
      </Inspector>,
    );
    const edge = screen.getByRole("separator", { name: "Resize inspector" });
    expect(edge.className).toContain("-left-[5px]");
    expect(edge.className).toContain("w-[10px]");

    fireEvent.pointerDown(edge, { button: 0, clientX: 800 });
    expect(document.querySelector("[data-resize-shield]")).toBeInTheDocument();
    fireEvent.pointerUp(window);
    expect(document.querySelector("[data-resize-shield]")).toBeNull();

    fireEvent.doubleClick(edge);
    expect(onResize).toHaveBeenLastCalledWith(380);
  });

  it("throttles localStorage writes in useInspectorWidth during rapid drag updates while persisting single updates immediately", () => {
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result, unmount } = renderHook(() => useInspectorWidth("inspector"));

    act(() => {
      for (let w = 381; w <= 420; w += 1) {
        result.current[1](w);
      }
    });
    expect(result.current[0]).toBe(420);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenLastCalledWith("zorvo.inspectorWidth", "381");

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(setItem).toHaveBeenLastCalledWith("zorvo.inspectorWidth", "420");
    unmount();
  });

  it("keeps the same processes array reference in useBackgroundProcesses when polls return unchanged results", async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockResolvedValue([]);
    const { result } = renderHook(() => useBackgroundProcesses(true, false));

    await act(async () => {
      await Promise.resolve();
    });
    const firstRef = result.current.processes;
    const firstReadAt = result.current.readAt;

    await act(async () => {
      vi.advanceTimersByTime(BACKGROUND_POLL_MS);
      await Promise.resolve();
    });

    expect(result.current.processes).toBe(firstRef);
    expect(result.current.readAt).toBe(firstReadAt);
  });

  it("clamps SelectionToolbar left position within viewport bounds near screen edges", () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
    try {
      const { rerender } = render(
        <SelectionToolbar selection={{ text: "hello", isCode: false, rect: { top: 100, bottom: 120, left: 0, width: 10 } }} onReply={vi.fn()} />,
      );
      const leftToolbar = screen.getByRole("toolbar", { name: "Selected text" });
      expect(parseFloat(leftToolbar.style.left)).toBeGreaterThanOrEqual(48);

      rerender(
        <SelectionToolbar selection={{ text: "hello", isCode: false, rect: { top: 100, bottom: 120, left: 790, width: 10 } }} onReply={vi.fn()} />,
      );
      const rightToolbar = screen.getByRole("toolbar", { name: "Selected text" });
      expect(parseFloat(rightToolbar.style.left)).toBeLessThanOrEqual(800 - 48);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
    }
  });

  it("scrolls the highlighted SlashCommandMenu option into view on keyboard navigation", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const commands = Array.from({ length: 12 }, (_, i) => ({ name: `cmd-${i}`, description: `desc ${i}` }));
    const { rerender } = render(<SlashCommandMenu listId="list" commands={commands} highlighted={0} onPick={vi.fn()} />);

    scrollIntoView.mockClear();
    rerender(<SlashCommandMenu listId="list" commands={commands} highlighted={8} onPick={vi.fn()} />);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });
});
