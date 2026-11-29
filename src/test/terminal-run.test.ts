import { describe, expect, it, vi } from "vitest";
import {
  formatTerminalPayload,
  isRunnableShellLanguage,
  isSingleLineCommand,
  prepareShellCommand,
  requestTerminalFocus,
  requestTerminalRun,
  TERMINAL_FOCUS,
  TERMINAL_RUN,
  type TerminalFocusDetail,
  type TerminalRunDetail,
} from "../lib/terminal-run";

describe("terminal-run helpers", () => {
  it("recognizes runnable shell languages case-insensitively", () => {
    expect(isRunnableShellLanguage("bash")).toBe(true);
    expect(isRunnableShellLanguage("SH")).toBe(true);
    expect(isRunnableShellLanguage("zsh")).toBe(true);
    expect(isRunnableShellLanguage("shell")).toBe(true);
    expect(isRunnableShellLanguage("console")).toBe(true);
    expect(isRunnableShellLanguage("shellsession")).toBe(true);
    expect(isRunnableShellLanguage("typescript")).toBe(false);
    expect(isRunnableShellLanguage("json")).toBe(false);
    expect(isRunnableShellLanguage(undefined)).toBe(false);
  });

  it("distinguishes single-line from multi-line commands", () => {
    expect(isSingleLineCommand("cast wallet address --account deployer\n")).toBe(true);
    expect(isSingleLineCommand("echo a\necho b")).toBe(false);
    expect(isSingleLineCommand("   ")).toBe(false);
  });

  it("strips leading `$ ` only on single-line console/shellsession snippets", () => {
    expect(prepareShellCommand("$ cast wallet address --account deployer\n", "console")).toBe(
      "cast wallet address --account deployer",
    );
    expect(prepareShellCommand("$ echo hi", "shellsession")).toBe("echo hi");
    expect(prepareShellCommand("$ echo hi", "bash")).toBe("$ echo hi");
    expect(prepareShellCommand("echo a\necho b", "console")).toBe("echo a\necho b");
  });

  it("formats execute payload with CR and non-execute payload with bracketed paste", () => {
    expect(formatTerminalPayload("cast wallet address", true)).toBe("cast wallet address\r");
    expect(formatTerminalPayload("echo a\necho b", false)).toBe("\x1b[200~echo a\necho b\x1b[201~");
  });

  it("dispatches TERMINAL_RUN and TERMINAL_FOCUS custom events", () => {
    const runSpy = vi.fn();
    const focusSpy = vi.fn();
    const onRun = (e: Event) => runSpy((e as CustomEvent<TerminalRunDetail>).detail);
    const onFocus = (e: Event) => focusSpy((e as CustomEvent<TerminalFocusDetail>).detail);
    window.addEventListener(TERMINAL_RUN, onRun);
    window.addEventListener(TERMINAL_FOCUS, onFocus);

    const onLaunched = vi.fn();
    requestTerminalRun("ls -la", { execute: true, onLaunched });
    requestTerminalFocus("shell-1");

    window.removeEventListener(TERMINAL_RUN, onRun);
    window.removeEventListener(TERMINAL_FOCUS, onFocus);

    expect(runSpy).toHaveBeenCalledWith({ command: "ls -la", execute: true, onLaunched });
    expect(focusSpy).toHaveBeenCalledWith({ terminalId: "shell-1" });
  });
});
