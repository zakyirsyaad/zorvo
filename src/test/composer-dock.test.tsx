import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { createRef, type ComponentProps } from "react";
import { ComposerDock, type ComposerHandle } from "../components/ComposerDock";
import type { ComposerControls } from "../lib/composer-controls";
import type { BranchControl } from "../components/composer/FolderPicker";

function prompt(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
}

function controls(overrides: Partial<ComposerControls> = {}): ComposerControls {
  return {
    permission: {
      options: [
        { value: "default", label: "Default" },
        { value: "yolo", label: "YOLO" },
      ],
      selected: "default",
      onChange: vi.fn(),
    },
    model: {
      options: [
        { value: undefined, label: "Default model" },
        { value: "opus", label: "opus" },
      ],
      selected: undefined,
      onChange: vi.fn(),
    },
    ...overrides,
  };
}

describe("ComposerDock", () => {
  it("renders no usage banner, Upgrade or voice controls (no data source exists for them)", () => {
    render(<ComposerDock controls={controls()} onSendMessage={() => {}} />);

    expect(screen.queryByText(/usage limit/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /upgrade/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /voice dictation/i })).toBeNull();
  });

  it("turns off macOS smart substitutions and autocorrection in the prompt", () => {
    render(<ComposerDock controls={controls()} onSendMessage={() => {}} />);
    const box = prompt();

    expect(box.getAttribute("autocorrect")).toBe("off");
    expect(box.getAttribute("autocapitalize")).toBe("off");
    expect(box.getAttribute("spellcheck")).toBe("false");
  });

  describe("sending", () => {
    it("submits on Enter without Shift and clears the input", () => {
      const onSendMessage = vi.fn();
      render(<ComposerDock onSendMessage={onSendMessage} />);

      fireEvent.change(prompt(), { target: { value: "  fix the build  " } });
      fireEvent.keyDown(prompt(), { key: "Enter" });

      expect(onSendMessage).toHaveBeenCalledWith("fix the build");
      expect(prompt().value).toBe("");
    });

    it("keeps Shift+Enter for a newline instead of sending", () => {
      const onSendMessage = vi.fn();
      render(<ComposerDock onSendMessage={onSendMessage} />);

      fireEvent.change(prompt(), { target: { value: "line one" } });
      fireEvent.keyDown(prompt(), { key: "Enter", shiftKey: true });

      expect(onSendMessage).not.toHaveBeenCalled();
    });

    it("sends with the Send button and ignores whitespace-only input", () => {
      const onSendMessage = vi.fn();
      render(<ComposerDock onSendMessage={onSendMessage} />);

      fireEvent.change(prompt(), { target: { value: "   " } });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      expect(onSendMessage).not.toHaveBeenCalled();

      fireEvent.change(prompt(), { target: { value: "run tests" } });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      expect(onSendMessage).toHaveBeenCalledWith("run tests");
    });

    it("with sendDisabled, keeps the prompt and attach usable but does not send", () => {
      const onSendMessage = vi.fn();
      render(<ComposerDock onSendMessage={onSendMessage} onAttach={async () => []} sendDisabled />);

      expect(prompt().disabled).toBe(false);
      expect((screen.getByRole("button", { name: "Add attachment" }) as HTMLButtonElement).disabled).toBe(false);
      fireEvent.change(prompt(), { target: { value: "fix the build" } });
      expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.keyDown(prompt(), { key: "Enter" });

      expect(onSendMessage).not.toHaveBeenCalled();
      expect(prompt().value).toBe("fix the build");
    });
  });

  describe("controls", () => {
    it("shows the given permission choices and reports a pick", () => {
      const c = controls();
      render(<ComposerDock controls={c} onSendMessage={() => {}} />);

      fireEvent.click(screen.getByRole("button", { name: /permission mode: default/i }));
      fireEvent.click(screen.getByRole("option", { name: /YOLO/ }));

      expect(c.permission?.onChange).toHaveBeenCalledWith("yolo");
    });

    it("warns visually when a risky mode is selected", () => {
      const c = controls();
      const { rerender } = render(<ComposerDock controls={c} onSendMessage={() => {}} />);
      expect(screen.queryByTestId("risky-permission-icon")).toBeNull();

      rerender(
        <ComposerDock
          controls={{ ...c, permission: { ...c.permission!, selected: "yolo" } }}
          onSendMessage={() => {}}
        />
      );
      expect(screen.getByTestId("risky-permission-icon")).toBeDefined();
    });

    it("reports a model pick, including the default that passes no flag", () => {
      const c = controls();
      render(<ComposerDock controls={c} onSendMessage={() => {}} />);

      fireEvent.click(screen.getByRole("button", { name: /model: default model/i }));
      fireEvent.click(screen.getByRole("option", { name: "opus" }));

      expect(c.model?.onChange).toHaveBeenCalledWith("opus");
    });

    describe("that do not fit", () => {
      const collaboration = {
        id: "collaboration_mode",
        label: "Collaboration",
        options: [
          { value: "default", label: "Default" },
          { value: "plan", label: "Plan" },
        ],
        selected: "default",
        onChange: vi.fn(),
      };
      const effort = {
        options: [
          { value: "low", label: "Low" },
          { value: "high", label: "High" },
        ],
        selected: "high",
        onChange: vi.fn(),
      };
      const chipNames = () =>
        screen
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label") ?? "")
          .filter((name) => /^(Model|Permission mode|Effort|Collaboration):/.test(name))
          .map((name) => name.split(":")[0]);

      it("keeps model, mode and effort as chips and puts the agent's other controls in a menu", () => {
        render(<ComposerDock controls={controls({ effort, extras: [collaboration] })} onSendMessage={() => {}} />);

        expect(chipNames()).toEqual(["Model", "Permission mode", "Effort"]);
        fireEvent.click(screen.getByRole("button", { name: "More options" }));
        const group = screen.getByRole("group", { name: "Collaboration" });
        expect(group).toBeDefined();
        expect(screen.getByRole("menuitemradio", { name: "Default", checked: true })).toBeDefined();
      });

      it("picks from the menu and closes it", () => {
        const onChange = vi.fn();
        render(
          <ComposerDock controls={controls({ effort, extras: [{ ...collaboration, onChange }] })} onSendMessage={() => {}} />,
        );

        fireEvent.click(screen.getByRole("button", { name: "More options" }));
        fireEvent.click(screen.getByRole("menuitemradio", { name: "Plan" }));
        expect(onChange).toHaveBeenCalledWith("plan");
        expect(screen.queryByRole("menu", { name: "More options" })).toBeNull();
      });

      it("gives focus back to More options when Escape closes the menu", () => {
        render(<ComposerDock controls={controls({ effort, extras: [collaboration] })} onSendMessage={() => {}} />);

        const more = screen.getByRole("button", { name: "More options" });
        fireEvent.click(more);
        const item = screen.getByRole("menuitemradio", { name: "Plan" });
        item.focus();
        fireEvent.keyDown(item, { key: "Escape" });
        expect(screen.queryByRole("menu", { name: "More options" })).toBeNull();
        expect(more).toHaveFocus();
      });

      it("says what the hidden controls are set to on More options", () => {
        render(
          <ComposerDock
            controls={controls({ effort, extras: [{ ...collaboration, selected: "plan" }] })}
            onSendMessage={() => {}}
          />,
        );

        expect(screen.getByRole("button", { name: "More options" })).toHaveAccessibleDescription("Collaboration: Plan");
      });

      it("shows no menu while every control fits", () => {
        render(<ComposerDock controls={controls({ effort })} onSendMessage={() => {}} />);

        expect(chipNames()).toEqual(["Model", "Permission mode", "Effort"]);
        expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
      });
    });

    it("renders only the controls it is given", () => {
      render(<ComposerDock controls={{ model: controls().model }} onSendMessage={() => {}} />);

      expect(screen.queryByRole("button", { name: /permission mode/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /^effort:/i })).toBeNull();
      expect(screen.getByRole("button", { name: /^model:/i })).toBeDefined();
    });
  });

  describe("while the agent works", () => {
    it("shows a Stop button in place of Send; the working indicator lives in the conversation", () => {
      const onStop = vi.fn();
      render(<ComposerDock isThinking onStop={onStop} onSendMessage={() => {}} />);

      expect(screen.queryByTestId("thinking-indicator-ring")).toBeNull();
      expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Stop agent" }));
      expect(onStop).toHaveBeenCalledTimes(1);
    });

    it("shows no Stop when idle", () => {
      render(<ComposerDock onStop={() => {}} onSendMessage={() => {}} />);

      expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
    });

    it("draws Stop as an outline, since Send is the view's one primary", () => {
      render(<ComposerDock isThinking onStop={() => {}} onSendMessage={() => {}} />);

      const stop = screen.getByRole("button", { name: "Stop agent" });
      expect(stop).toHaveClass("border");
      expect(stop).not.toHaveClass("bg-primary");
    });
  });

  describe("the card", () => {
    it("writes the prompt in body text and the note in caption text", () => {
      render(<ComposerDock note="Loading Codex's models…" onSendMessage={() => {}} />);

      expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveClass("text-body");
      expect(screen.getByText("Loading Codex's models…")).toHaveClass("text-caption");
    });

    it("words Send with sendLabel, as a text button that sends", () => {
      const onSendMessage = vi.fn();
      render(<ComposerDock sendLabel="Start 2 sessions" onSendMessage={onSendMessage} />);

      expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
      const start = screen.getByRole("button", { name: "Start 2 sessions" });
      expect(start).toBeDisabled();
      fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), { target: { value: "fix the tests" } });
      fireEvent.click(start);
      expect(onSendMessage).toHaveBeenCalledWith("fix the tests");
    });

    it("points a worded Send at the note that says why it is blocked", () => {
      render(<ComposerDock sendLabel="Start 2 sessions" sendDisabled note="Install Codex first." onSendMessage={() => {}} />);

      const start = screen.getByRole("button", { name: "Start 2 sessions" });
      expect(document.getElementById(start.getAttribute("aria-describedby") ?? "")).toHaveTextContent("Install Codex first.");
    });
  });

  describe("context usage", () => {
    it("shows how much of the agent's context window is used", () => {
      render(<ComposerDock onSendMessage={() => {}} contextUsage={{ used: 74_485, size: 1_000_000 }} />);

      const meter = screen.getByRole("meter", { name: "Context used" });
      expect(meter.getAttribute("aria-valuenow")).toBe("7");
      expect(meter.textContent).toContain("7%");
      expect(meter.getAttribute("title")).toContain("74,485 of 1,000,000 tokens");
    });

    it("draws its ring with a known window, and just the token count, with no ring, when the size is unknown", () => {
      const { container, rerender } = render(
        <ComposerDock onSendMessage={() => {}} contextUsage={{ used: 2_000, size: 1_000_000 }} />
      );
      expect(container.querySelector("[role=meter] svg")).not.toBeNull();

      rerender(<ComposerDock onSendMessage={() => {}} contextUsage={{ used: 180_000, size: 0 }} />);
      expect(screen.queryByRole("meter", { name: "Context used" })).toBeNull();
      // Named, but not a live region: usage updates are not announced one by one.
      const fallback = screen.getByRole("img", { name: "Context used: 180K tokens" });
      expect(fallback.textContent).toBe("180K tokens");
      expect(container.querySelector("[data-context-ring]")).toBeNull();
    });

    it("hides the meter until the agent reports usage", () => {
      render(<ComposerDock onSendMessage={() => {}} />);

      expect(screen.queryByRole("meter", { name: "Context used" })).toBeNull();
    });
  });

  it("inserts picked attachment paths into the prompt, quoting paths with spaces", async () => {
    const onAttach = vi.fn().mockResolvedValue(["/repo/src/app.ts", "/repo/my notes.md"]);
    render(<ComposerDock onSendMessage={() => {}} onAttach={onAttach} />);

    fireEvent.change(prompt(), { target: { value: "review" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add attachment" }));
    });

    expect(prompt().value).toBe('review /repo/src/app.ts "/repo/my notes.md" ');
  });

  it("hides the attachment button when no picker is wired", () => {
    render(<ComposerDock onSendMessage={() => {}} />);

    expect(screen.queryByRole("button", { name: "Add attachment" })).toBeNull();
  });

  it("reopens the folder list unfiltered after it was dismissed with a search typed", () => {
    const folders = [
      { name: "api", path: "/w/api" },
      { name: "web", path: "/w/web" },
    ];
    render(<ComposerDock onSendMessage={() => {}} folder={{ folders, selectedPath: "/w/api", onSelect: () => {} }} />);
    const chip = screen.getByRole("button", { name: "Folder: api" });

    fireEvent.click(chip);
    fireEvent.change(screen.getByRole("textbox", { name: "Search folders" }), { target: { value: "xyz" } });
    expect(screen.getByText("No folder matches.")).toBeDefined();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Choose a folder" })).toBeNull();
    fireEvent.click(chip);

    expect((screen.getByRole("textbox", { name: "Search folders" }) as HTMLInputElement).value).toBe("");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["api", "web"]);
  });

  describe("branch picker", () => {
    const folders = [{ name: "api", path: "/w/api" }];
    const branchControl = (overrides: Partial<BranchControl> = {}): BranchControl => ({
      current: "main",
      checkedOut: "main",
      branches: ["feature/login", "main", "release"],
      onOpen: vi.fn(),
      onPick: vi.fn(),
      ...overrides,
    });
    const renderWith = (branch?: BranchControl) =>
      render(
        <ComposerDock onSendMessage={() => {}} folder={{ folders, selectedPath: "/w/api", onSelect: () => {}, branch }} />,
      );

    it("has no Branch row outside a repository", () => {
      renderWith(undefined);

      expect(screen.queryByRole("button", { name: /^Branch/ })).toBeNull();
    });

    it("names the current branch and lists the branches when opened", () => {
      const branch = branchControl();
      renderWith(branch);

      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));

      expect(branch.onOpen).toHaveBeenCalled();
      const options = screen.getAllByRole("option", { name: /feature|main|release/ });
      expect(options.map((o) => o.querySelector(".font-mono")?.textContent)).toEqual(["feature/login", "main", "release"]);
      expect(screen.getByRole("option", { name: /^main/ }).getAttribute("aria-selected")).toBe("true");
    });

    it("says the branches are loading until they arrive", () => {
      renderWith(branchControl({ branches: null }));

      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));

      expect(screen.getByText("Loading branches…")).toBeDefined();
    });

    it("filters the branches as you type and picks the first match with Enter", () => {
      const branch = branchControl();
      renderWith(branch);
      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));

      const search = screen.getByRole("textbox", { name: "Search branches" });
      fireEvent.change(search, { target: { value: "rel" } });
      expect(screen.getAllByRole("option", { name: /feature|main|release/ }).map((o) => o.textContent)).toEqual([
        "release",
      ]);
      fireEvent.keyDown(search, { key: "Enter" });

      expect(branch.onPick).toHaveBeenCalledWith("release");
      expect(screen.queryByRole("dialog", { name: "Choose a branch" })).toBeNull();
    });

    it("picks a branch by clicking it and closes the list", () => {
      const branch = branchControl();
      renderWith(branch);
      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));

      fireEvent.click(screen.getByRole("option", { name: "feature/login" }));

      expect(branch.onPick).toHaveBeenCalledWith("feature/login");
      expect(screen.queryByRole("dialog", { name: "Choose a branch" })).toBeNull();
    });

    it("says when no branch matches", () => {
      renderWith(branchControl());
      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));

      fireEvent.change(screen.getByRole("textbox", { name: "Search branches" }), { target: { value: "zzz" } });

      expect(screen.getByText("No branch matches.")).toBeDefined();
    });
  });

  it("says a new worktree on the branch chip and leaves the folder chip as it is", () => {
    const folder = (isOn: boolean) => ({
      folders: [{ name: "api", path: "/w/api" }],
      selectedPath: "/w/api",
      onSelect: () => {},
      worktree: { isOn, onChange: () => {} },
    });
    const { rerender } = render(<ComposerDock onSendMessage={() => {}} folder={folder(false)} />);
    const folderChip = screen.getByRole("button", { name: "Folder: api" });
    const folderText = folderChip.textContent;

    rerender(<ComposerDock onSendMessage={() => {}} folder={folder(true)} />);

    expect(screen.getByRole("button", { name: "Folder: api" }).textContent).toBe(folderText);
    expect(screen.getByRole("button", { name: /in a new worktree$/ })).toHaveTextContent("new worktree");
  });

  it("closes an open dropdown with Escape", () => {
    render(<ComposerDock onSendMessage={() => {}} controls={controls()} />);

    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getByRole("listbox", { name: "Model" })).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("listbox", { name: "Model" })).toBeNull();
  });

  it("shows a model's own name on the chip and its row, its provider as the list's group and in the tooltips", () => {
    render(
      <ComposerDock
        onSendMessage={() => {}}
        controls={controls({
          model: {
            options: [
              { value: "a", label: "[ModelStudio Token Plan] qwen3.8-max" },
              { value: "b", label: "[ModelStudio Token Plan] qwen3-coder" },
            ],
            selected: "a",
            onChange: vi.fn(),
          },
        })}
      />
    );

    const chip = screen.getByRole("button", { name: /^Model:/ });
    expect(chip.textContent).toBe("qwen3.8-max");
    expect(chip.getAttribute("title")).toBe("[ModelStudio Token Plan] qwen3.8-max");
    fireEvent.click(chip);
    const coder = within(screen.getByRole("group", { name: "ModelStudio Token Plan" })).getByRole("option", { name: "qwen3-coder" });
    expect(coder.getAttribute("title")).toBe("[ModelStudio Token Plan] qwen3-coder");
  });
});

describe("ComposerDock restored message", () => {
  function renderWithHandle() {
    const handle = createRef<ComposerHandle>();
    render(<ComposerDock handleRef={handle} onSendMessage={() => {}} />);
    return handle;
  }

  it("holds the restored message until the user changes it", () => {
    const handle = renderWithHandle();

    act(() => handle.current?.restore("hi"));
    expect(handle.current?.holdsRestored()).toBe(true);

    fireEvent.change(prompt(), { target: { value: "hi!" } });
    expect(handle.current?.holdsRestored()).toBe(false);
  });

  it("says whether what it holds is a given message: one composer serves every session", () => {
    const handle = renderWithHandle();
    act(() => handle.current?.restore("hi"));

    expect(handle.current?.holdsRestored({ text: "hi" })).toBe(true);
    expect(handle.current?.holdsRestored({ text: "hello" })).toBe(false);
  });

  it("tells two messages of the same text apart by their attachments", () => {
    const handle = createRef<ComposerHandle>();
    render(<ComposerDock handleRef={handle} onSendMessage={() => {}} attachAsFiles />);
    act(() => handle.current?.restore("hi", ["/wt/1/a.ts"]));

    expect(handle.current?.holdsRestored({ text: "hi", attachments: ["/wt/1/a.ts"] })).toBe(true);
    expect(handle.current?.holdsRestored({ text: "hi", attachments: ["/wt/2/a.ts"] })).toBe(false);
    expect(handle.current?.holdsRestored({ text: "hi" })).toBe(false);
  });

  it("replaces what was typed when a message is restored, as a rewind does", () => {
    const handle = renderWithHandle();
    fireEvent.change(prompt(), { target: { value: "a stale draft" } });

    act(() => handle.current?.restore("fix the login"));

    expect(prompt().value).toBe("fix the login");
  });

  it("keeps what was typed after a message that is given back, so a failed send never wipes a new draft", () => {
    const handle = renderWithHandle();
    fireEvent.change(prompt(), { target: { value: "and then the linter" } });

    act(() => handle.current?.giveBack("please run the tests"));

    expect(prompt().value).toBe("please run the tests\n\nand then the linter");
  });

  it("keeps the files already attached and adds the given back ones once", () => {
    const handle = createRef<ComposerHandle>();
    const onSendMessage = vi.fn();
    render(<ComposerDock handleRef={handle} onSendMessage={onSendMessage} attachAsFiles />);
    act(() => handle.current?.insertPaths(["/a/new.png", "/a/shared.md"]));

    act(() => handle.current?.giveBack("look", ["/a/shared.md", "/a/old.ts"]));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(onSendMessage).toHaveBeenCalledWith("look", ["/a/shared.md", "/a/old.ts", "/a/new.png"]);
  });

  it("keeps a message that comes back while it is being sent, once, with its files", () => {
    const handle = createRef<ComposerHandle>();
    render(
      <ComposerDock
        handleRef={handle}
        onSendMessage={(text, attachments) => handle.current?.giveBack(text, attachments)}
        attachAsFiles
      />,
    );
    act(() => handle.current?.insertPaths(["/a/plan.md"]));
    fireEvent.change(prompt(), { target: { value: "read this " } });

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(prompt().value).toBe("read this");
    expect(handle.current?.holdsRestored({ text: "read this", attachments: ["/a/plan.md"] })).toBe(true);
  });

  it("keeps both of two messages given back at once", () => {
    const handle = createRef<ComposerHandle>();
    render(<ComposerDock handleRef={handle} onSendMessage={() => {}} attachAsFiles />);

    act(() => {
      handle.current?.giveBack("first message", ["/a/1.png"]);
      handle.current?.giveBack("second message", ["/a/2.png"]);
    });

    const text = "second message\n\nfirst message";
    expect(prompt().value).toBe(text);
    expect(handle.current?.holdsRestored({ text, attachments: ["/a/2.png", "/a/1.png"] })).toBe(true);
  });

  it("adds no blank lines before what was typed when only files are given back", () => {
    const handle = createRef<ComposerHandle>();
    render(<ComposerDock handleRef={handle} onSendMessage={() => {}} attachAsFiles />);
    fireEvent.change(prompt(), { target: { value: "a note" } });

    act(() => handle.current?.giveBack("", ["/a/shot.png"]));

    expect(prompt().value).toBe("a note");
  });

  it("does not repeat a message it already holds", () => {
    const handle = renderWithHandle();
    act(() => handle.current?.giveBack("hi"));

    act(() => handle.current?.giveBack("hi"));

    expect(prompt().value).toBe("hi");
  });

  it("is emptied by clear and then holds nothing restored", () => {
    const handle = renderWithHandle();
    act(() => handle.current?.restore("hi"));

    act(() => handle.current?.clear());

    expect(prompt().value).toBe("");
    expect(handle.current?.holdsRestored()).toBe(false);
  });
});

describe("why Send is blocked", () => {
  const reason = "Sign in to Qwen Code to send a message.";
  const send = () => screen.getByRole("button", { name: "Send message" });

  it("keeps the reason on screen while the user types, and describes the disabled Send with it", () => {
    render(<ComposerDock onSendMessage={vi.fn()} sendDisabled note={reason} placeholder={reason} />);
    expect(screen.getByText(reason, { selector: "p" })).toBeInTheDocument();

    fireEvent.change(prompt(), { target: { value: "hello" } });

    // The placeholder is gone with the typed text; the note is not.
    expect(screen.getByText(reason, { selector: "p" })).toBeInTheDocument();
    expect(send()).toBeDisabled();
    expect(send()).toHaveAccessibleDescription(reason);
  });

  it("does the same for an agent that must be installed first", () => {
    const install = "Install Qwen Code to start a session.";
    render(<ComposerDock onSendMessage={vi.fn()} sendDisabled note={install} />);
    fireEvent.change(prompt(), { target: { value: "hello" } });

    expect(screen.getByText(install)).toBeInTheDocument();
    expect(send()).toHaveAccessibleDescription(install);
  });

  it("shows the reason instead of a slash command's hint", () => {
    render(<ComposerDock onSendMessage={vi.fn()} sendDisabled note={reason} commands={[{ name: "review", description: "Review the changes" }]} />);

    fireEvent.change(prompt(), { target: { value: "/review" } });

    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(send()).toHaveAccessibleDescription(reason);
  });

  it("describes nothing while Send is not blocked, and still shows the note", () => {
    render(<ComposerDock onSendMessage={vi.fn()} note="Loading Qwen Code's models and commands…" />);

    expect(screen.getByText("Loading Qwen Code's models and commands…")).toBeInTheDocument();
    expect(send()).not.toHaveAttribute("aria-describedby");
  });
});

describe("ComposerDock review comments", () => {
  function renderDock(props: Partial<ComponentProps<typeof ComposerDock>> = {}) {
    const handle = createRef<ComposerHandle>();
    render(<ComposerDock handleRef={handle} onSendMessage={() => {}} {...props} />);
    return handle;
  }

  it("insertText appends after a blank line and grows the box", () => {
    const handle = renderDock();
    fireEvent.change(prompt(), { target: { value: "Please look at this" } });
    vi.spyOn(prompt(), "scrollHeight", "get").mockReturnValue(120);

    act(() => handle.current?.insertText("src/a.ts:1\n> line\nFix it."));

    expect(prompt().value).toBe("Please look at this\n\nsrc/a.ts:1\n> line\nFix it.");
    expect(prompt().style.height).toBe("120px");
    expect(document.activeElement).toBe(prompt());
  });

  it("insertText into an empty box adds no blank line", () => {
    const handle = renderDock();

    act(() => handle.current?.insertText("src/a.ts:1"));

    expect(prompt().value).toBe("src/a.ts:1");
  });

  it("insertText stops growing the box at its limit", () => {
    const handle = renderDock();
    vi.spyOn(prompt(), "scrollHeight", "get").mockReturnValue(900);

    act(() => handle.current?.insertText("a long message"));

    expect(prompt().style.height).toBe("180px");
  });

  it("reports its text on clear, restore and Send", () => {
    const onTextChange = vi.fn();
    const handle = renderDock({ onTextChange });
    fireEvent.change(prompt(), { target: { value: "typed" } });
    expect(onTextChange).toHaveBeenLastCalledWith("typed");

    act(() => handle.current?.clear());
    expect(onTextChange).toHaveBeenLastCalledWith("");

    act(() => handle.current?.restore("back again"));
    expect(onTextChange).toHaveBeenLastCalledWith("back again");

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(onTextChange).toHaveBeenLastCalledWith("");
  });

  it("does not report the same text again when it only redraws", () => {
    const onTextChange = vi.fn();
    const { rerender } = render(<ComposerDock onSendMessage={() => {}} onTextChange={onTextChange} />);
    fireEvent.change(prompt(), { target: { value: "typed" } });
    onTextChange.mockClear();

    rerender(<ComposerDock onSendMessage={() => {}} onTextChange={() => onTextChange()} />);

    expect(onTextChange).not.toHaveBeenCalled();
  });

  it("calls onRestored when restore runs, even for the text it already holds", () => {
    const onRestored = vi.fn();
    const handle = renderDock({ onRestored });
    fireEvent.change(prompt(), { target: { value: "same" } });

    act(() => handle.current?.restore("same"));

    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith("same");
  });

  it("gives back the returned text to onGivenBack, not what it became", () => {
    const onGivenBack = vi.fn();
    const onRestored = vi.fn();
    const handle = renderDock({ onGivenBack, onRestored });
    fireEvent.change(prompt(), { target: { value: "typed since" } });

    act(() => handle.current?.giveBack("the message"));

    expect(onGivenBack).toHaveBeenCalledWith("the message");
    expect(onRestored).not.toHaveBeenCalled();
    expect(prompt()).toHaveValue("the message\n\ntyped since");
  });

  it("does not call onRestored on clear or insertText", () => {
    const onRestored = vi.fn();
    const handle = renderDock({ onRestored });

    act(() => handle.current?.insertText("text"));
    act(() => handle.current?.clear());

    expect(onRestored).not.toHaveBeenCalled();
  });

  it("points the disabled Send at the reason, while the message stays editable", () => {
    const handle = renderDock({ sendDisabled: true, note: "These review comments are for Alpha." });

    act(() => handle.current?.insertText("src/a.ts:1"));

    const send = screen.getByRole("button", { name: "Send message" });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription("These review comments are for Alpha.");
    expect(prompt()).toBeEnabled();
  });
});

describe("the composer while another agent is picked", () => {
  const targets = [
    { id: "qwen-code", name: "Qwen Code", isSource: true, status: "ready" as const, word: "This session", isDisabled: false },
    { id: "claude-acp", name: "Claude Code", isSource: false, status: "ready" as const, word: "Ready", isDisabled: false },
  ];

  it("the switch note shows above the card with Keep", () => {
    const onKeep = vi.fn();
    render(
      <ComposerDock
        onSendMessage={() => {}}
        agentPicker={{ targets, pickedId: "claude-acp", isPrivate: false, onPick: vi.fn() }}
        switchNote={{ text: "Your message starts a new Claude Code session that continues this one.", keepLabel: "Keep Qwen Code", onKeep }}
      />,
    );

    expect(screen.getAllByText("Your message starts a new Claude Code session that continues this one.")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Keep Qwen Code" }));
    expect(onKeep).toHaveBeenCalled();
  });

  it("the picker replaces the agent label in a running session", () => {
    const { container } = render(
      <ComposerDock
        onSendMessage={() => {}}
        sessionAgent={{ profileId: "qwen-code", name: "Qwen Code" }}
        agentPicker={{ targets, pickedId: "claude-acp", isPrivate: false, onPick: vi.fn() }}
      />,
    );

    expect(container.querySelector("[data-agent-chip]")).toBeNull();
    expect(screen.getByRole("button", { name: "Agent: Claude Code" })).toBeInTheDocument();
  });

  it("Send is named for the new session", () => {
    render(<ComposerDock onSendMessage={() => {}} sendName="Send to Claude Code in a new session" />);

    expect(screen.getByRole("button", { name: "Send to Claude Code in a new session" })).toBeInTheDocument();
  });

  it("a composer with no agent picker has no switch live region", () => {
    render(<ComposerDock onSendMessage={() => {}} />);

    expect(document.querySelector("[data-switch-status]")).toBeNull();
  });

  it("keeps the switch note's live region mounted before there is a note", () => {
    const picker = { targets, pickedId: "qwen-code", isPrivate: false, onPick: vi.fn() };
    const { rerender } = render(<ComposerDock onSendMessage={() => {}} agentPicker={picker} />);
    const region = document.querySelector("[data-switch-status]");
    expect(region).not.toBeNull();
    expect(region?.textContent).toBe("");

    rerender(
      <ComposerDock
        onSendMessage={() => {}}
        agentPicker={picker}
        switchNote={{ text: "Starts a new session.", keepLabel: "Keep Qwen Code", onKeep: vi.fn() }}
      />,
    );

    expect(document.querySelector("[data-switch-status]")).toBe(region);
    expect(region?.textContent).toBe("Starts a new session.");
  });
});
