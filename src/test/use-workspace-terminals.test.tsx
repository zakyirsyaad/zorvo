import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

type Listener = (event: { payload: unknown }) => void;
/** Every listener ever attached. `unlisten` does nothing here: a real one resolves later, so a stale listener must still be harmless. */
const attached: Listener[] = [];

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    if (event === "workspace-terminal") attached.push(cb);
    return Promise.resolve(() => {});
  },
  emit: () => Promise.resolve(),
}));

import { useTerminalRunHandler } from "../hooks/useTerminalRunHandler";
import { useWorkspaceTerminals } from "../hooks/useWorkspaceTerminals";
import { requestTerminalRun } from "../lib/terminal-run";
import { sweepOrphans } from "../lib/orphan-sweep";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
type InvokeCall = [string, Record<string, unknown> | undefined];

function internals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

function callsTo(spy: { mock: { calls: unknown[][] } }, cmd: string) {
  return (spy.mock.calls as unknown as InvokeCall[]).filter(([name]) => name === cmd);
}

function emit(payload: Record<string, unknown>) {
  for (const cb of [...attached]) cb({ payload });
}

async function emitAct(payload: Record<string, unknown>) {
  await act(async () => emit(payload));
}

let nextShell = 1;
let openImpl: (path: string) => Promise<unknown>;
/** What the fake backend resolves a folder to: symlinks followed. */
let canonicalFolders: Record<string, string>;
const canonical = (path: string) => canonicalFolders[path] ?? path;
let closeImpl: (id: string) => Promise<unknown>;
let sweepImpl: () => Promise<unknown>;
let invokeSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  attached.length = 0;
  nextShell = 1;
  canonicalFolders = {};
  openImpl = async (path) => ({ id: `shell-${nextShell++}`, folder: canonical(path), shell: "zsh" });
  closeImpl = async () => undefined;
  sweepImpl = async () => 0;
  const real = internals().invoke;
  invokeSpy = vi.spyOn(internals(), "invoke").mockImplementation((cmd, args) => {
    if (cmd === "workspace_terminal_open") return openImpl(String(args?.path));
    if (cmd === "workspace_terminal_close") return closeImpl(String(args?.id));
    if (cmd === "end_orphaned_sessions") return sweepImpl();
    if (cmd === "send_input" || cmd === "resize_session") return Promise.resolve();
    return real(cmd, args);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const onNotice = vi.fn();
  let renders = 0;
  const hook = renderHook(
    () => {
      renders += 1;
      return useWorkspaceTerminals(onNotice);
    },
    { wrapper: StrictMode },
  );
  // Let the listen() promise settle.
  await act(async () => {});
  return { ...hook, onNotice, renders: () => renders };
}

async function open(result: { current: ReturnType<typeof useWorkspaceTerminals> }, folder: string) {
  let id: string | null = null;
  await act(async () => {
    id = await result.current.open(folder);
  });
  return id;
}

describe("useWorkspaceTerminals", () => {
  it("opens a terminal for a folder", async () => {
    const { result } = await setup();
    const id = await open(result, "/w/a");

    expect(id).toBe("shell-1");
    expect(callsTo(invokeSpy, "workspace_terminal_open")[0][1]).toEqual({ path: "/w/a" });
    expect(result.current.tabsFor("/w/a")).toEqual([
      { id: "shell-1", folderPath: "/w/a", number: 1, status: "live", shell: "zsh" },
    ]);
  });

  it("opens a shell at once, even while the startup orphan sweep runs", async () => {
    // The sweep ends only the shells it listed when the window loaded.
    const { result } = await setup();
    let finishSweep: () => void = () => {};
    sweepImpl = () => new Promise((resolve) => (finishSweep = () => resolve(0)));
    const sweep = sweepOrphans();

    await act(async () => {
      await result.current.open("/w/a");
    });
    expect(callsTo(invokeSpy, "workspace_terminal_open")).toHaveLength(1);
    expect(result.current.tabsFor("/w/a")).toHaveLength(1);

    finishSweep();
    await sweep;
  });

  it("keeps one tab list for spellings of a folder that differ by trailing slashes", async () => {
    const { result } = await setup();
    canonicalFolders = { "/w/a/": "/w/a" };
    await open(result, "/w/a/");
    await open(result, "/w/a");

    expect(result.current.tabsFor("/w/a").map((tab) => [tab.id, tab.number])).toEqual([
      ["shell-1", 1],
      ["shell-2", 2],
    ]);
    expect(result.current.tabsFor("/w/a/")).toEqual(result.current.tabsFor("/w/a"));
    expect(result.current.tabsFor("/w/a")[0].folderPath).toBe("/w/a");
  });

  it("finds a tab by the folder it was opened with when the backend resolved it elsewhere", async () => {
    const { result } = await setup();
    canonicalFolders = { "/link": "/real" };
    await open(result, "/link");

    expect(result.current.tabsFor("/link")).toEqual([
      { id: "shell-1", folderPath: "/real", number: 1, status: "live", shell: "zsh" },
    ]);
    expect(result.current.tabsFor("/real")).toHaveLength(1);

    await open(result, "/real");
    expect(result.current.tabsFor("/link").map((tab) => tab.number)).toEqual([1, 2]);
  });

  it("closes a folder's tabs through the spelling it was opened with", async () => {
    const { result } = await setup();
    canonicalFolders = { "/link": "/real" };
    await open(result, "/link");
    await open(result, "/other");

    act(() => result.current.closeFolder("/link"));

    expect(result.current.tabsFor("/link")).toEqual([]);
    expect(result.current.tabsFor("/other")).toHaveLength(1);
    expect(callsTo(invokeSpy, "workspace_terminal_close").map(([, args]) => args?.id)).toEqual(["shell-1"]);
  });

  it("keeps the root folder's slash", async () => {
    const { result } = await setup();
    await open(result, "/");

    expect(result.current.tabsFor("/")).toHaveLength(1);
    expect(callsTo(invokeSpy, "workspace_terminal_open")[0][1]).toEqual({ path: "/" });
  });

  it("numbers a folder's tabs and keeps them", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    await open(result, "/w/a");
    act(() => result.current.close("shell-1"));

    expect(result.current.tabsFor("/w/a").map((tab) => [tab.id, tab.number])).toEqual([["shell-2", 2]]);

    await open(result, "/w/a");
    expect(result.current.tabsFor("/w/a").map((tab) => [tab.id, tab.number])).toEqual([
      ["shell-2", 2],
      ["shell-3", 3],
    ]);
  });

  it("keeps output that arrives before open resolves", async () => {
    const { result } = await setup();
    openImpl = async (path) => {
      emit({ terminalId: "shell-1", kind: "output", data: "$ " });
      return { id: "shell-1", folder: path };
    };
    await open(result, "/w/a");

    expect(result.current.output.snapshot("shell-1")).toBe("$ ");
  });

  it("marks a shell that exits before open resolves as exited", async () => {
    const { result } = await setup();
    openImpl = async (path) => {
      emit({ terminalId: "shell-1", kind: "exit", exitCode: 1 });
      return { id: "shell-1", folder: path };
    };
    await open(result, "/w/a");

    expect(result.current.tabsFor("/w/a")[0].status).toBe("exited");
  });

  it("marks a tab exited on its exit event", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    expect(result.current.tabsFor("/w/a")[0].status).toBe("live");

    await emitAct({ terminalId: "shell-1", kind: "exit", exitCode: 0 });

    expect(result.current.tabsFor("/w/a")[0].status).toBe("exited");
  });

  it("appends output once under StrictMode's double listener", async () => {
    const { result } = await setup();
    await open(result, "/w/a");

    await emitAct({ terminalId: "shell-1", kind: "output", data: "hi" });

    expect(result.current.output.snapshot("shell-1")).toBe("hi");
  });

  it("ignores events after it unmounts", async () => {
    const { result, unmount } = await setup();
    await open(result, "/w/a");
    const output = result.current.output;
    unmount();

    emit({ terminalId: "shell-1", kind: "output", data: "late" });

    expect(output.snapshot("shell-1")).toBe("");
  });

  it("ignores events for a closed tab", async () => {
    const { result } = await setup();
    const id = (await open(result, "/w/a")) as unknown as string;
    await emitAct({ terminalId: id, kind: "output", data: "x" });
    act(() => result.current.close(id));

    await emitAct({ terminalId: id, kind: "exit", exitCode: 0 });
    await emitAct({ terminalId: id, kind: "output", data: "late" });

    expect(result.current.output.has(id)).toBe(false);
    expect(result.current.tabsFor("/w/a")).toEqual([]);
    expect(callsTo(invokeSpy, "workspace_terminal_close")[0][1]).toEqual({ id });
  });

  it("drops the tab even when the backend close fails", async () => {
    const { result, onNotice } = await setup();
    closeImpl = () => Promise.reject("ps failed");
    const id = (await open(result, "/w/a")) as unknown as string;

    await act(async () => result.current.close(id));

    expect(result.current.tabsFor("/w/a")).toEqual([]);
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("reports a failed open and adds no tab", async () => {
    const { result, onNotice } = await setup();
    openImpl = () => Promise.reject("/w/gone is not one of your workspaces");

    const id = await open(result, "/w/gone");

    expect(id).toBeNull();
    expect(onNotice).toHaveBeenCalledWith("Could not open a terminal: /w/gone is not one of your workspaces");
    expect(result.current.tabsFor("/w/gone")).toEqual([]);
  });

  it("two quick opens make two tabs", async () => {
    const { result } = await setup();
    let ids: (string | null)[] = [];
    await act(async () => {
      ids = await Promise.all([result.current.open("/w/a"), result.current.open("/w/a")]);
    });

    expect(ids[0]).not.toBe(ids[1]);
    expect(result.current.tabsFor("/w/a").map((tab) => [tab.id, tab.number])).toEqual([
      [ids[0], 1],
      [ids[1], 2],
    ]);
  });

  it("counts the shells still running in every folder", async () => {
    const { result } = await setup();
    expect(result.current.liveCount).toBe(0);
    await open(result, "/w/a");
    await open(result, "/w/b");
    expect(result.current.liveCount).toBe(2);

    await emitAct({ terminalId: "shell-1", kind: "exit", exitCode: 0 });
    expect(result.current.liveCount).toBe(1);

    act(() => result.current.closeFolder("/w/b"));
    expect(result.current.liveCount).toBe(0);
  });

  it("keeps each folder's tabs apart", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    await open(result, "/w/a");
    await open(result, "/w/b");
    expect(result.current.tabsFor("/w/a")).toHaveLength(2);
    expect(result.current.tabsFor("/w/b")).toHaveLength(1);

    act(() => result.current.closeFolder("/w/a"));

    expect(result.current.tabsFor("/w/a")).toEqual([]);
    expect(result.current.tabsFor("/w/b").map((tab) => tab.id)).toEqual(["shell-3"]);
    expect(callsTo(invokeSpy, "workspace_terminal_close").map(([, args]) => args?.id)).toEqual([
      "shell-1",
      "shell-2",
    ]);
  });

  it("sends input and resizes through the existing commands", async () => {
    const { result } = await setup();
    const id = (await open(result, "/w/a")) as unknown as string;

    act(() => {
      result.current.send(id, "ls\r");
      result.current.resize(id, 100, 30);
    });

    expect(callsTo(invokeSpy, "send_input")[0][1]).toEqual({ sessionId: id, data: "ls\r" });
    expect(callsTo(invokeSpy, "resize_session")[0][1]).toEqual({ sessionId: id, cols: 100, rows: 30 });
  });

  it("output does not re-render", async () => {
    const { result, renders } = await setup();
    await open(result, "/w/a");
    const before = renders();

    await act(async () => {
      for (let i = 0; i < 1000; i += 1) emit({ terminalId: "shell-1", kind: "output", data: "line\r\n" });
    });

    expect(renders() - before).toBe(0);
    expect(result.current.output.snapshot("shell-1").length).toBe(6000);
  });

  it("tracks the selected active tab per folder and falls back when closed", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    await open(result, "/w/a");
    expect(result.current.activeTabFor("/w/a")?.id).toBe("shell-2");

    act(() => result.current.selectTab("/w/a", "shell-1"));
    expect(result.current.activeTabFor("/w/a")?.id).toBe("shell-1");

    act(() => result.current.close("shell-1"));
    expect(result.current.activeTabFor("/w/a")?.id).toBe("shell-2");
  });

  it("tracks bracketed paste mode from PTY output and resolves waitForBracketedPaste", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    expect(result.current.hasBracketedPaste("shell-1")).toBe(false);

    const waiting = result.current.waitForBracketedPaste("shell-1", 500);
    await act(async () => {
      emit({ terminalId: "shell-1", kind: "output", data: "\x1b[?2004h$ " });
    });
    expect(await waiting).toBe(true);
    expect(result.current.hasBracketedPaste("shell-1")).toBe(true);

    await act(async () => {
      emit({ terminalId: "shell-1", kind: "output", data: "\x1b[?2004l" });
    });
    expect(result.current.hasBracketedPaste("shell-1")).toBe(false);
  });

  it("sees a bracketed paste sequence split across two output chunks", async () => {
    const { result } = await setup();
    await open(result, "/w/a");
    expect(result.current.hasBracketedPaste("shell-1")).toBe(false);

    await act(async () => {
      emit({ terminalId: "shell-1", kind: "output", data: "prompt \x1b[?20" });
    });
    expect(result.current.hasBracketedPaste("shell-1")).toBe(false);

    await act(async () => {
      emit({ terminalId: "shell-1", kind: "output", data: "04h" });
    });
    expect(result.current.hasBracketedPaste("shell-1")).toBe(true);
  });

  it("marks a shell exited and says so once when input can no longer reach it", async () => {
    const { result, onNotice } = await setup();
    await open(result, "/w/a");
    invokeSpy.mockImplementation((cmd: string) => {
      if (cmd === "send_input") return Promise.reject(new Error("Session 'shell-1' not found"));
      return Promise.resolve();
    });

    await act(async () => {
      result.current.send("shell-1", "x");
      await Promise.resolve();
    });
    expect(result.current.tabsFor("/w/a")[0].status).toBe("exited");
    expect(onNotice).toHaveBeenCalledWith("That shell has stopped.");

    await act(async () => {
      result.current.send("shell-1", "y");
      await Promise.resolve();
    });
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it("does not call a shell dead when only a resize fails", async () => {
    const { result, onNotice } = await setup();
    await open(result, "/w/a");
    invokeSpy.mockImplementation((cmd: string) => {
      if (cmd === "resize_session") return Promise.reject(new Error("Session 'shell-1' not found"));
      return Promise.resolve();
    });

    await act(async () => {
      result.current.resize("shell-1", 120, 40);
      await Promise.resolve();
    });

    expect(result.current.tabsFor("/w/a")[0].status).toBe("live");
    expect(onNotice).not.toHaveBeenCalled();
  });
});

describe("Run from the chat while text waits at the prompt", () => {
  /** The folder's one live shell, idle at its prompt, and the chat's Run wired to it. */
  async function shellWithRun() {
    const real = invokeSpy.getMockImplementation() as TauriInternals["invoke"];
    invokeSpy.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "workspace_terminal_is_busy" ? Promise.resolve(false) : real(cmd, args),
    );
    const { result } = renderHook(() => {
      const terminals = useWorkspaceTerminals(vi.fn());
      useTerminalRunHandler({
        folderPath: "/w/a",
        terminals,
        openTerminalTab: vi.fn(),
        startFirstShell: (folder) => terminals.open(folder),
        onNotice: vi.fn(),
      });
      return terminals;
    });
    await act(async () => {});
    await open(result, "/w/a");
    await emitAct({ terminalId: "shell-1", kind: "output", data: "\x1b[?2004h" });
    return result;
  }
  const run = (command: string, execute: boolean) =>
    act(async () => {
      requestTerminalRun(command, { execute });
      // A fresh shell reports paste mode with its first prompt.
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const id of ["shell-2", "shell-3"]) emit({ terminalId: id, kind: "output", data: "\x1b[?2004h" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const sent = () => callsTo(invokeSpy, "send_input").map(([, args]) => [args?.sessionId, args?.data]);
  const pasted = (text: string) => `\x1b[200~${text}\x1b[201~`;

  it("opens a fresh shell rather than running the pasted block nobody has reviewed", async () => {
    await shellWithRun();

    await run("rm -rf dist\nrm -rf build", false);
    await run("pnpm test", true);

    expect(sent()).toEqual([
      ["shell-1", pasted("rm -rf dist\nrm -rf build")],
      ["shell-2", "pnpm test\r"],
    ]);
  });

  it("pastes a second block in a fresh shell too", async () => {
    await shellWithRun();

    await run("echo one\necho two", false);
    await run("echo three\necho four", false);

    expect(sent()).toEqual([
      ["shell-1", pasted("echo one\necho two")],
      ["shell-2", pasted("echo three\necho four")],
    ]);
  });

  it("leaves a half-typed or recalled command alone", async () => {
    const result = await shellWithRun();

    act(() => result.current.send("shell-1", "rm -rf "));
    await run("ls src", true);
    act(() => result.current.send("shell-2", "\x1b[A"));
    await run("ls docs", true);

    expect(sent().filter(([, data]) => String(data).startsWith("ls"))).toEqual([
      ["shell-2", "ls src\r"],
      ["shell-3", "ls docs\r"],
    ]);
  });

  it.each([
    ["Enter", "\r"],
    ["Ctrl-C", "\x03"],
  ])("uses the same shell again after %s", async (_name, key) => {
    const result = await shellWithRun();

    await run("echo one\necho two", false);
    act(() => result.current.send("shell-1", key));
    await run("pnpm test", true);
    await run("pnpm lint", true);

    expect(sent().slice(-2)).toEqual([
      ["shell-1", "pnpm test\r"],
      ["shell-1", "pnpm lint\r"],
    ]);
  });

  // zsh's Ctrl-U removes one line of a pasted block; the lines above it still wait for an Enter.
  it("opens a fresh shell after Ctrl-U on a pasted block", async () => {
    const result = await shellWithRun();

    await run("rm -rf dist\nrm -rf build", false);
    act(() => result.current.send("shell-1", "\x15"));
    await run("pnpm test", true);

    expect(sent().slice(-1)).toEqual([["shell-2", "pnpm test\r"]]);
  });

  it("does not take the terminal's own answers for typing", async () => {
    const result = await shellWithRun();

    // Cursor position, device attributes, focus gained and lost, the background colour.
    act(() => {
      for (const reply of ["\x1b[12;1R", "\x1b[?1;2c", "\x1b[I", "\x1b[O", "\x1b]11;rgb:1212/1212/1212\x1b\\"]) {
        result.current.send("shell-1", reply);
      }
    });
    await run("pnpm test", true);

    expect(sent().at(-1)).toEqual(["shell-1", "pnpm test\r"]);
  });
});
