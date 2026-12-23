import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent, within } from "@testing-library/react";
import { fakeTauriInvoke, type FakeTauriStore } from "./setup";
import { closeInspector, inspectorButton, openInspectorTab } from "./inspector-helpers";
import App from "../App";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

function tauriInternals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

function fakeStore(): FakeTauriStore {
  return (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
}

const stat = (path: string, added: number, removed: number) => ({ path, oldPath: null, kind: "modified", added, removed, isBinary: false });

function seedWithChanges() {
  fakeStore().state.sessions = [
    { id: "s-a", name: "Alpha work", profileId: "claude-code", cwd: "/Users/test/developer/zorvo", status: "terminated", createdAt: 1, transport: "acp" },
  ];
  return vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd, args) => {
    if (cmd === "session_changes") return Promise.resolve([{ path: "src/app.ts", oldPath: null, kind: "modified" }]);
    if (cmd === "session_diff_stats") return Promise.resolve([stat("src/app.ts", 12, 3)]);
    if (cmd === "session_diff_targets") return Promise.resolve({ base: null });
    if (cmd === "workspace_terminal_open") return Promise.resolve({ id: "shell-1", folder: String(args?.path) });
    if (cmd === "workspace_terminal_close") return Promise.resolve(undefined);
    return fakeTauriInvoke(cmd, args);
  });
}

async function renderApp() {
  await act(async () => {
    render(<App />);
  });
}

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

const inspector = () => screen.queryByRole("region", { name: "Inspector" });
const callsTo = (spy: { mock: { calls: unknown[][] } }, name: string) => spy.mock.calls.filter(([cmd]) => cmd === name);

describe("The inspector in the app", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens the inspector from the top bar on Changes, and closes it", async () => {
    seedWithChanges();
    await renderApp();
    expect(inspector()).toBeNull();

    await click(inspectorButton());
    expect(inspectorButton()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("tab", { name: /^Changes/ })).toHaveAttribute("aria-selected", "true");
    expect(within(inspector() as HTMLElement).getByRole("complementary", { name: "Changes panel" })).toBeInTheDocument();

    await closeInspector();
    expect(inspector()).toBeNull();
    expect(inspectorButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the commit message and the unticked files while another tab shows", async () => {
    seedWithChanges();
    await renderApp();
    await openInspectorTab("Changes");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include src/app.ts in the commit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "Half a mess" } });

    await openInspectorTab("Files");
    expect(screen.queryByRole("textbox", { name: "Commit message" })).toBeNull();
    await openInspectorTab("Changes");

    expect(await screen.findByRole("textbox", { name: "Commit message" })).toHaveValue("Half a mess");
    expect(screen.getByRole("checkbox", { name: "Include src/app.ts in the commit" })).not.toBeChecked();
  });

  it("ticks an unticked file again when it was committed while another tab showed", async () => {
    const spy = seedWithChanges();
    const seeded = spy.getMockImplementation()!;
    let paths = ["src/app.ts", "src/main.ts"];
    spy.mockImplementation((cmd, args) =>
      cmd === "session_changes" ? Promise.resolve(paths.map((path) => ({ path, oldPath: null, kind: "modified" }))) : seeded(cmd, args),
    );
    /** The window's focus reads the list again, whichever tab shows. */
    const readAgainWith = async (next: string[]) => {
      paths = next;
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
    };
    await renderApp();
    await openInspectorTab("Changes");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include src/app.ts in the commit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Include src/main.ts in the commit" }));

    await openInspectorTab("Files");
    await readAgainWith(["src/main.ts"]);
    await readAgainWith(["src/app.ts", "src/main.ts"]);
    await openInspectorTab("Changes");

    expect(await screen.findByRole("checkbox", { name: "Include src/app.ts in the commit" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Include src/main.ts in the commit" })).not.toBeChecked();
  });

  it("opens the full diff from the diff chip, leaving the inspector closed", async () => {
    seedWithChanges();
    await renderApp();

    // The Changes tab cannot show committed work or comments yet, so the chip opens the review itself.
    await click(await within(screen.getAllByRole("banner")[0]).findByRole("button", { name: /12 lines added, 3 removed/ }));

    expect(screen.getByRole("complementary", { name: "Diff view" })).toBeInTheDocument();
    expect(inspector()).toBeNull();
  });

  it("gives focus back to the Inspector button when it closes from its own button", async () => {
    seedWithChanges();
    await renderApp();
    await openInspectorTab("Files");

    await closeInspector();

    expect(document.activeElement).toBe(inspectorButton());
  });

  it("never leaves the main sheet under 240px: the Terminal tab is capped in a small window and widens again with it", async () => {
    const original = window.innerWidth;
    const setWidth = (px: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: px });
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
    };
    try {
      setWidth(640);
      seedWithChanges();
      await renderApp();
      await openInspectorTab("Terminal");
      // 640 - 8 (left inset, the sidebar having given way) - 16 - 240 = 376, under the tab's 560 minimum.
      expect(inspector()?.style.width).toBe("376px");
      expect(screen.getByRole("separator", { name: "Resize inspector" })).toHaveAttribute("aria-valuenow", "376");

      setWidth(1440);
      expect(inspector()?.style.width).toBe("560px");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: original });
    }
  });

  it("opens a clicked file in the Files tab, widening the inspector, and goes back to the tree", async () => {
    const spy = seedWithChanges();
    const original = spy.getMockImplementation()!;
    spy.mockImplementation((cmd, args) => {
      if (cmd === "list_directory") return Promise.resolve([{ name: "README.md", relativePath: "README.md", isDir: false }]);
      if (cmd === "read_workspace_file") return Promise.resolve({ kind: "text", text: "# Zorvo\n", size: 8 });
      return original(cmd, args);
    });
    await renderApp();
    await openInspectorTab("Files");
    expect(inspector()?.style.width).toBe("380px");

    await click(await screen.findByRole("button", { name: /^README\.md/ }));
    // A Markdown file opens as its rendered page; the inspector widens just as before.
    expect(await screen.findByRole("heading", { level: 1, name: "Zorvo" })).toBeInTheDocument();
    expect(inspector()?.style.width).toBe("560px");
    expect(callsTo(spy, "open_path")).toHaveLength(0);

    await click(screen.getByRole("button", { name: "Files" }));
    expect(screen.getByRole("tree", { name: /^Files in/ })).toBeInTheDocument();
    expect(inspector()?.style.width).toBe("380px");
  });

  it("adds selected lines of the open file to the message box", async () => {
    const spy = seedWithChanges();
    const original = spy.getMockImplementation()!;
    spy.mockImplementation((cmd, args) => {
      if (cmd === "list_directory") return Promise.resolve([{ name: "notes.txt", relativePath: "notes.txt", isDir: false }]);
      if (cmd === "read_workspace_file") return Promise.resolve({ kind: "text", text: "one\ntwo\n", size: 8 });
      return original(cmd, args);
    });
    await renderApp();
    await openInspectorTab("Files");
    await click(await screen.findByRole("button", { name: /^notes\.txt/ }));

    const body = await screen.findByRole("region", { name: "Contents of notes.txt" });
    const code = (line: number) => body.querySelector(`[data-line="${line}"]`)!.lastElementChild!;
    const range = document.createRange();
    range.setStart(code(1), 0);
    range.setEnd(code(2), code(2).childNodes.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.mouseUp(body);
    await click(screen.getByRole("button", { name: "Add lines 1–2 to prompt" }));

    expect((screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement).value).toBe("`notes.txt` lines 1–2:\n\n```\none\ntwo\n```");
  });

  it("keeps the shell when you leave the Terminal tab or close the inspector", async () => {
    const spy = seedWithChanges();
    await renderApp();

    await openInspectorTab("Terminal");
    await openInspectorTab("Files");
    await closeInspector();
    await openInspectorTab("Terminal");

    expect(callsTo(spy, "workspace_terminal_open")).toHaveLength(1);
    expect(callsTo(spy, "workspace_terminal_close")).toHaveLength(0);
    expect(screen.getByRole("region", { name: "Terminal" })).toBeInTheDocument();
  });

  it("closes the inspector when its tab no longer applies", async () => {
    seedWithChanges();
    await renderApp();
    await click(screen.getAllByText("Alpha work")[0]);
    await openInspectorTab("Activity");
    expect(inspector()).not.toBeNull();

    // A new-session draft has no session, so it has no activity to show.
    await click(screen.getByRole("button", { name: "New session" }));
    expect(inspector()).toBeNull();
  });

  it("opens the full review from Changes in the chat's place, and Shrink brings the chat back", async () => {
    seedWithChanges();
    await renderApp();
    await openInspectorTab("Changes");

    await click(await within(inspector() as HTMLElement).findByRole("button", { name: /Open the diff/ }));

    // The diff and the inspector never squeeze the chat between them.
    expect(screen.getByRole("complementary", { name: "Diff view" })).toBeInTheDocument();
    expect(inspector()).toBeNull();
    const chat = screen.getByRole("textbox", { name: "Prompt", hidden: true }).closest("article") as HTMLElement;
    expect(chat.classList.contains("hidden")).toBe(true);
    await click(screen.getByRole("button", { name: "Shrink diff view" }));
    expect(chat.classList.contains("hidden")).toBe(false);
    await click(screen.getByRole("button", { name: "Expand diff view" }));
    expect(chat.classList.contains("hidden")).toBe(true);

    await click(screen.getByRole("button", { name: "Close diff view" }));
    expect(screen.queryByRole("complementary", { name: "Diff view" })).toBeNull();
    expect(chat.classList.contains("hidden")).toBe(false);
  });

  it("reopens the tab it showed last from Cmd+Shift+I, like the button", async () => {
    seedWithChanges();
    await renderApp();
    await openInspectorTab("Files");
    await closeInspector();

    await act(async () => {
      fireEvent.keyDown(document.body, { key: "I", metaKey: true, shiftKey: true });
    });
    expect(screen.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
  });

  it("starts no shell when the arrow keys pass the Terminal tab", async () => {
    const spy = seedWithChanges();
    await renderApp();
    await openInspectorTab("Files");
    const terminal = screen.getByRole("tab", { name: "Terminal" });

    act(() => screen.getByRole("tab", { name: "Files" }).focus());
    for (let step = 0; step < 6 && document.activeElement !== terminal; step += 1) {
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      });
    }
    expect(terminal).toHaveFocus();
    await act(async () => {
      fireEvent.keyDown(terminal, { key: "ArrowRight" });
    });
    expect(terminal).not.toHaveFocus();
    expect(callsTo(spy, "workspace_terminal_open")).toHaveLength(0);

    await click(terminal);
    expect(callsTo(spy, "workspace_terminal_open")).toHaveLength(1);
  });

  it("puts focus back in the search field from Cmd+K when it is already open", async () => {
    seedWithChanges();
    await renderApp();
    const pressCmdK = async () => {
      await act(async () => {
        fireEvent.keyDown(document.body, { key: "k", metaKey: true });
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    };
    await pressCmdK();
    const field = screen.getByRole("textbox", { name: "Search sessions" });
    expect(field).toHaveFocus();
    act(() => inspectorButton().focus());

    await pressCmdK();
    expect(field).toHaveFocus();
  });

  it("keeps the notice about saved sessions set aside when something else fails after it", async () => {
    const seeded = seedWithChanges();
    const real = seeded.getMockImplementation()!;
    seeded.mockImplementation((cmd, args) =>
      cmd === "take_lost_state_file" ? Promise.resolve("state.json.corrupt-7") : real(cmd, args),
    );
    await renderApp();
    const kept = () => screen.queryByText(/Your old file is kept as state\.json\.corrupt-7/);
    expect(kept()).toBeInTheDocument();

    await click(screen.getByRole("button", { name: "Actions for zorvo" }));
    await click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(screen.getByText("Could not copy the folder path.")).toBeInTheDocument();
    expect(kept()).toBeInTheDocument();

    await click(within(kept()!.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "Dismiss notice" }));
    expect(kept()).toBeNull();
    expect(screen.getByText("Could not copy the folder path.")).toBeInTheDocument();
  });

  describe("a notice while the chat is hidden", () => {
    /** Something that fails in the sidebar, which is on screen whatever covers the chat: this window has no clipboard. */
    async function failToCopyThePath() {
      await click(screen.getByRole("button", { name: "Actions for zorvo" }));
      await click(screen.getByRole("menuitem", { name: "Copy path" }));
    }
    const notice = () => screen.getByText("Could not copy the folder path.");

    it("shows over the full review", async () => {
      seedWithChanges();
      await renderApp();
      await openInspectorTab("Changes");
      await click(await within(inspector() as HTMLElement).findByRole("button", { name: /Open the diff/ }));

      await failToCopyThePath();

      expect(notice().closest(".hidden")).toBeNull();
    });

    it("shows over the expanded browser, whose page hides under it", async () => {
      seedWithChanges();
      await renderApp();
      await openInspectorTab("Browser");
      await click(await within(inspector() as HTMLElement).findByRole("button", { name: "Expand browser" }));

      await failToCopyThePath();

      expect(notice().closest(".hidden")).toBeNull();
      expect(notice().closest("[data-overlay]")).not.toBeNull();
    });
  });

  it("shows the chat of another session in the same folder, with the review beside it", async () => {
    seedWithChanges();
    fakeStore().state.sessions = [
      ...(fakeStore().state.sessions ?? []),
      { id: "s-b", name: "Beta work", profileId: "claude-code", cwd: "/Users/test/developer/zorvo", status: "terminated", createdAt: 2, transport: "acp" },
    ];
    await renderApp();
    await click(screen.getAllByText("Alpha work")[0]);
    await click(await within(screen.getAllByRole("banner")[0]).findByRole("button", { name: /12 lines added, 3 removed/ }));
    const chat = () => screen.getByRole("textbox", { name: "Prompt", hidden: true }).closest("article") as HTMLElement;
    expect(chat().classList.contains("hidden")).toBe(true);

    await click(within(screen.getByRole("list", { name: "Workspaces" })).getByText("Beta work"));

    expect(chat().classList.contains("hidden")).toBe(false);
    expect(screen.getByRole("complementary", { name: "Diff view" })).toBeInTheDocument();
  });

  it("closes the diff when the inspector opens", async () => {
    seedWithChanges();
    await renderApp();
    await openInspectorTab("Changes");
    await click(await within(inspector() as HTMLElement).findByRole("button", { name: /Open the diff/ }));
    expect(screen.getByRole("complementary", { name: "Diff view" })).toBeInTheDocument();

    await click(inspectorButton());

    expect(inspector()).not.toBeNull();
    expect(screen.queryByRole("complementary", { name: "Diff view" })).toBeNull();
  });
});
