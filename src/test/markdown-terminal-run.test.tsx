import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownRenderer } from "../components/MarkdownRenderer";
import {
  TERMINAL_FOCUS,
  TERMINAL_RUN,
  type TerminalFocusDetail,
  type TerminalRunDetail,
} from "../lib/terminal-run";

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("MarkdownRenderer shell code blocks", () => {
  it("renders a single-line bash block as a compact bar with Run and reveals Show terminal after launch", () => {
    const runEvents: TerminalRunDetail[] = [];
    const focusEvents: TerminalFocusDetail[] = [];
    const onRun = (e: Event) => runEvents.push((e as CustomEvent<TerminalRunDetail>).detail);
    const onFocus = (e: Event) => focusEvents.push((e as CustomEvent<TerminalFocusDetail>).detail);
    window.addEventListener(TERMINAL_RUN, onRun);
    window.addEventListener(TERMINAL_FOCUS, onFocus);

    try {
      render(<MarkdownRenderer content={"```bash\ncast wallet address --account deployer\n```"} />);

      expect(screen.getByText("cast wallet address --account deployer")).toBeInTheDocument();
      // Compact single-line bar omits the language header row.
      expect(screen.queryByText("bash")).toBeNull();
      expect(screen.queryByRole("button", { name: "Show terminal" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Run in terminal" }));
      expect(runEvents).toHaveLength(1);
      expect(runEvents[0]).toMatchObject({
        command: "cast wallet address --account deployer",
        execute: true,
      });

      act(() => {
        runEvents[0].onLaunched?.("shell-1");
      });

      const showBtn = screen.getByRole("button", { name: "Show terminal" });
      fireEvent.click(showBtn);
      expect(focusEvents).toEqual([{ terminalId: "shell-1" }]);
    } finally {
      window.removeEventListener(TERMINAL_RUN, onRun);
      window.removeEventListener(TERMINAL_FOCUS, onFocus);
    }
  });

  it("renders multi-line bash blocks with header and Paste in terminal (execute: false)", () => {
    const runSpy = vi.fn();
    const onRun = (e: Event) => runSpy((e as CustomEvent<TerminalRunDetail>).detail);
    window.addEventListener(TERMINAL_RUN, onRun);

    try {
      render(<MarkdownRenderer content={"```bash\necho one\necho two\n```"} />);
      expect(screen.getByText("bash")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Paste in terminal" }));
      expect(runSpy).toHaveBeenCalledWith(
        expect.objectContaining({ command: "echo one\necho two", execute: false }),
      );
    } finally {
      window.removeEventListener(TERMINAL_RUN, onRun);
    }
  });

  it("does not show terminal buttons on non-shell blocks or in popout windows", () => {
    const { rerender } = render(<MarkdownRenderer content={"```ts\nconst x = 1;\n```"} />);
    expect(screen.queryByRole("button", { name: "Run in terminal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Paste in terminal" })).toBeNull();

    window.history.replaceState({}, "", "/?session=s-1&popout=1");
    rerender(<MarkdownRenderer content={"```bash\nls -la\n```"} />);
    expect(screen.queryByRole("button", { name: "Run in terminal" })).toBeNull();
    expect(screen.getByText("bash")).toBeInTheDocument();
  });
});
