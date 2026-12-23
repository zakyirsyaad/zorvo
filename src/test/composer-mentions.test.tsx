import "@testing-library/jest-dom/vitest";
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, renderHook, screen, fireEvent, act, within } from "@testing-library/react";
import { ComposerDock } from "../components/ComposerDock";
import { useMentionMenu } from "../components/composer/useMentionMenu";
import { useShellActions } from "../hooks/useShellActions";

const FILES = ["README.md", "src/App.tsx", "src/app-info.ts", "src/my file.ts"];

function prompt(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
}

/** Types as a user does: setting the value puts the caret after the text. */
async function type(text: string) {
  await act(async () => {
    fireEvent.change(prompt(), { target: { value: text } });
  });
}

function renderComposer(attachAsFiles: boolean, onSendMessage = vi.fn()) {
  const loadFiles = vi.fn().mockResolvedValue(FILES);
  render(
    <ComposerDock
      onSendMessage={onSendMessage}
      attachAsFiles={attachAsFiles}
      mentions={{ root: "/w/api", loadFiles }}
    />
  );
  return { loadFiles, onSendMessage };
}

describe("Composer @-mentions", () => {
  it("lists matching workspace files after an @, reading them once", async () => {
    const { loadFiles } = renderComposer(true);

    await type("fix @ap");
    await type("fix @app");

    const menu = within(screen.getByRole("listbox", { name: "Files to mention" }));
    expect(menu.getAllByRole("option").map((o) => o.getAttribute("data-file"))).toEqual(["src/App.tsx", "src/app-info.ts"]);
    expect(loadFiles).toHaveBeenCalledTimes(1);
  });

  it("heads the list with the folder, bolds what matches in a name, and puts the folder under it", async () => {
    renderComposer(true);
    await type("fix @app");

    expect(screen.getByText("Files in api")).toBeDefined();
    const row = screen.getByRole("option", { name: /App\.tsx/ });
    expect([...row.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["App"]);
    expect(within(row).getByText("src").className).toContain("text-caption");

    await type("fix @READ");
    const atRoot = screen.getByRole("option", { name: /README/ });
    expect(atRoot.querySelectorAll("mark")[0]?.textContent).toBe("READ");
    // A file at the root has no folder line: its text column holds only the name, after the file icon.
    expect(atRoot.lastElementChild?.children).toHaveLength(1);
  });

  it("attaches the picked file for an agent that takes files, and drops the @word", async () => {
    const { onSendMessage } = renderComposer(true);
    await type("look at @app");

    fireEvent.keyDown(prompt(), { key: "ArrowDown" });
    fireEvent.keyDown(prompt(), { key: "Enter" });

    expect(prompt().value).toBe("look at ");
    expect(screen.getByText("app-info.ts")).toBeDefined();
    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();
    fireEvent.keyDown(prompt(), { key: "Enter" });
    expect(onSendMessage).toHaveBeenCalledWith("look at", ["/w/api/src/app-info.ts"]);
  });

  it("writes the picked file's path in place for a terminal agent, quoted when it has spaces", async () => {
    renderComposer(false);
    await type("open @my");

    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("option", { name: /my file\.ts/ }));
    });

    expect(prompt().value).toBe('open "/w/api/src/my file.ts" ');
  });

  it("closes the list with Escape, and offers none for an email address", async () => {
    renderComposer(true);
    await type("@app");
    fireEvent.keyDown(prompt(), { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();

    await type("mail me@app");
    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();
  });

  it("keeps a workspace's files when an earlier workspace's list arrives later", async () => {
    let finishA: (files: string[]) => void = () => {};
    const loadA = vi.fn(() => new Promise<string[]>((resolve) => (finishA = resolve)));
    const loadB = vi.fn().mockResolvedValue(["b/bravo.ts"]);
    const { rerender } = render(<ComposerDock onSendMessage={() => {}} mentions={{ root: "/w/a", loadFiles: loadA }} />);
    await type("@a");

    rerender(<ComposerDock onSendMessage={() => {}} mentions={{ root: "/w/b", loadFiles: loadB }} />);
    await type("@br");
    await act(async () => {
      finishA(["a/alpha.ts"]);
    });

    // Without typing again: the late list for A must not hide B's.
    const menu = within(screen.getByRole("listbox", { name: "Files to mention" }));
    expect(menu.getAllByRole("option").map((o) => o.getAttribute("data-file"))).toEqual(["b/bravo.ts"]);
  });

  it("closes the list when the caret leaves the @word, so Enter sends the message", async () => {
    const { onSendMessage } = renderComposer(true);
    await type("@app fix this");
    await act(async () => {
      prompt().setSelectionRange(2, 2);
      fireEvent.keyUp(prompt(), { key: "ArrowLeft" });
    });
    expect(screen.getByRole("listbox", { name: "Files to mention" })).toBeDefined();

    await act(async () => {
      prompt().setSelectionRange(13, 13);
      fireEvent.keyUp(prompt(), { key: "ArrowRight" });
    });
    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();
    fireEvent.keyDown(prompt(), { key: "Enter" });

    expect(onSendMessage).toHaveBeenCalledWith("@app fix this", []);
  });

  it("closes the list when the message is sent with the button", async () => {
    renderComposer(false);
    await type("@app");

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();
  });

  it("replaces the whole @word when a file is picked with the caret inside it", async () => {
    renderComposer(false);
    await type("open @app now");
    await act(async () => {
      prompt().setSelectionRange(7, 7);
      fireEvent.click(prompt());
    });

    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("option", { name: /App\.tsx/ }));
    });

    expect(prompt().value).toBe("open /w/api/src/App.tsx now");
  });
});

const offered = () =>
  within(screen.getByRole("listbox", { name: "Files to mention" }))
    .getAllByRole("option")
    .map((row) => row.getAttribute("data-file"));

describe("the files behind the @ list", () => {
  function renderWith(loadFiles: () => Promise<string[]>) {
    render(
      <ComposerDock
        onSendMessage={() => {}}
        delegationAgents={[{ id: "codex", name: "Codex", status: "ready" }]}
        mentions={{ root: "/w/api", loadFiles }}
      />,
    );
  }

  it("are read again each time the list opens, with the last ones shown meanwhile", async () => {
    let finish: (files: string[]) => void = () => {};
    const loadFiles = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(["src/old.ts"])
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    renderWith(loadFiles);
    await type("@");
    await type("");

    await type("see @");
    expect(loadFiles).toHaveBeenCalledTimes(2);
    expect(offered()).toEqual(["src/old.ts"]);

    await act(async () => finish(["src/new.ts", "src/old.ts"]));
    expect(offered()).toEqual(["src/new.ts", "src/old.ts"]);
  });

  it("stay as they were when a read fails, and are asked for again on the next opening", async () => {
    const loadFiles = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce(["src/a.ts"])
      .mockRejectedValueOnce(new Error("busy"));
    renderWith(loadFiles);
    await type("@");
    expect(screen.queryByRole("listbox", { name: "Files to mention" })).toBeNull();

    await type("");
    await type("@");
    expect(offered()).toEqual(["src/a.ts"]);

    await type("");
    await type("@");
    expect(loadFiles).toHaveBeenCalledTimes(3);
    expect(offered()).toEqual(["src/a.ts"]);
  });

  it("are not replaced by an older answer that arrives late", async () => {
    let finishFirst: (files: string[]) => void = () => {};
    const loadFiles = vi
      .fn<() => Promise<string[]>>()
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce(["src/new.ts"]);
    renderWith(loadFiles);
    await type("@");
    await type("");
    await type("@");

    await act(async () => finishFirst(["src/old.ts"]));

    expect(offered()).toEqual(["src/new.ts"]);
  });

  /** Opens the list on `before`, presses the keys, and then lets the new reading answer `after`. */
  async function refreshUnder(before: string[], keys: string[], after: string[], message = "see @") {
    let finish: (files: string[]) => void = () => {};
    renderWith(
      vi
        .fn<() => Promise<string[]>>()
        .mockResolvedValueOnce(before)
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve))),
    );
    await type("@");
    await type("");
    await type(message);
    for (const key of keys) fireEvent.keyDown(prompt(), { key });
    await act(async () => finish(after));
    expect(offered()).toEqual(after);
  }
  const highlighted = () => screen.getByRole("option", { selected: true }).getAttribute("data-file");

  it("keep the highlight on its file when the new ones move its row", async () => {
    await refreshUnder(["b.ts", "c.ts", "d.ts"], ["ArrowDown"], ["a.ts", "b.ts", "c.ts", "d.ts"]);
    expect(highlighted()).toBe("c.ts");

    fireEvent.keyDown(prompt(), { key: "Enter" });
    expect(prompt().value).toBe("see /w/api/c.ts ");
  });

  it("keep the highlight on the first file too, until the query changes", async () => {
    await refreshUnder(["lib/b.ts", "lib/c.ts"], [], ["b.ts", "lib/b.ts", "lib/c.ts"]);
    expect(highlighted()).toBe("lib/b.ts");

    await type("see @b");
    expect(highlighted()).toBe("b.ts");
  });

  it("keep the highlight on its file, or on the agent, when agents are listed above", async () => {
    await refreshUnder(["b.ts", "c.ts"], ["ArrowDown", "ArrowDown"], ["a.ts", "b.ts", "c.ts"], "@");
    expect(highlighted()).toBe("c.ts");

    cleanup();
    await refreshUnder(["b.ts", "c.ts"], [], ["a.ts", "b.ts", "c.ts"], "@");
    expect(screen.getByRole("option", { selected: true })).toHaveAttribute("data-agent", "codex");
  });

  it("start again at the top when the highlighted file is gone", async () => {
    await refreshUnder(["a.ts", "b.ts", "c.ts"], ["ArrowDown", "ArrowDown"], ["a.ts", "b.ts"]);
    expect(highlighted()).toBe("a.ts");
  });

  it("fail with a notice, and not as an empty folder", async () => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: () => Promise<unknown> } }).__TAURI_INTERNALS__;
    vi.spyOn(internals, "invoke").mockRejectedValue("git is busy");
    const onNotice = vi.fn();
    const { result } = renderHook(() => useShellActions(onNotice));

    await expect(result.current.loadWorkspaceFiles("/w/api")).rejects.toBe("git is busy");
    expect(onNotice).toHaveBeenCalledWith("Could not list the files to mention: git is busy");
    vi.restoreAllMocks();
  });

  it("are matched once for a query, not on every render", async () => {
    const source = { root: "/w/api", loadFiles: () => Promise.resolve(FILES) };
    const { result, rerender } = renderHook(() => useMentionMenu(source));
    await act(async () => result.current.update("@app", 4));
    const matched = result.current.files;
    expect(matched).toEqual(["src/App.tsx", "src/app-info.ts"]);

    rerender();

    expect(result.current.files).toBe(matched);
  });
});

describe("the @ list for the keyboard and a screen reader", () => {
  const AGENTS = [
    { id: "codex", name: "Codex", status: "ready" },
    { id: "kimi-cli", name: "Kimi CLI", status: "not-installed" },
  ] as const;
  const active = () => document.getElementById(prompt().getAttribute("aria-activedescendant") ?? "");

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("scrolls the highlighted agent or file into view", async () => {
    const scrolled: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute("data-agent") ?? this.getAttribute("data-file"));
    };
    render(
      <ComposerDock
        onSendMessage={() => {}}
        delegationAgents={AGENTS}
        mentions={{ root: "/w/api", loadFiles: () => Promise.resolve(FILES) }}
      />,
    );
    await type("@");
    fireEvent.keyDown(prompt(), { key: "ArrowDown" });
    fireEvent.keyDown(prompt(), { key: "ArrowDown" });
    fireEvent.keyDown(prompt(), { key: "ArrowUp" });
    fireEvent.keyDown(prompt(), { key: "ArrowUp" });

    expect(scrolled.slice(-4)).toEqual(["README.md", "src/App.tsx", "README.md", "codex"]);
  });

  it("names the row Enter takes and says how many there are", async () => {
    render(
      <ComposerDock
        onSendMessage={() => {}}
        delegationAgents={AGENTS}
        mentions={{ root: "/w/api", loadFiles: () => Promise.resolve(FILES) }}
      />,
    );
    await type("@");

    const lists = [screen.getByRole("listbox", { name: "Agents to delegate to" }), screen.getByRole("listbox", { name: "Files to mention" })];
    expect(prompt().getAttribute("aria-controls")?.split(" ").map((id) => document.getElementById(id))).toEqual(lists);
    expect(active()).toHaveAttribute("data-agent", "codex");
    expect(screen.getByText("2 agents, 4 files")).toHaveAttribute("aria-live", "polite");

    fireEvent.keyDown(prompt(), { key: "ArrowDown" });
    expect(active()).toHaveAttribute("data-file", "README.md");
    expect(active()).toHaveAttribute("aria-selected", "true");
  });

  it("names no row when no listed agent can be picked", async () => {
    render(<ComposerDock onSendMessage={() => {}} delegationAgents={[AGENTS[1]]} />);
    await type("@");

    expect(screen.getByText("1 agent")).toBeInTheDocument();
    expect(prompt()).toHaveAttribute("aria-controls");
    expect(prompt()).not.toHaveAttribute("aria-activedescendant");
  });
});
