import "@testing-library/jest-dom/vitest";
import { useState, type ReactNode } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Popover, PopoverHeader, PopoverList, PopoverOption } from "../components/ui/Popover";
import { Highlighted } from "../components/ui/Highlighted";
import { Toast, ToastStack } from "../components/ui/Toast";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { StatusLine } from "../components/ui/StatusLine";
import { BlockerCard } from "../components/ui/BlockerCard";
import { Chip } from "../components/ui/Chip";
import { Tabs, tabIds, type TabItem } from "../components/ui/Tabs";

describe("primitive sizes from the canvas", () => {
  it("Button is 28px with 12px text by default, 24px small and 32px large with 13px text", () => {
    const { rerender } = render(<Button>Go</Button>);
    const md = screen.getByRole("button", { name: "Go" });
    expect(md).toHaveClass("h-7", "text-ui-sm");
    expect(md).not.toHaveClass("text-ui");

    rerender(<Button size="sm">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("h-6", "text-ui-sm");

    rerender(<Button size="lg">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("h-8", "text-ui");
  });

  it("Button text is weight 400 for outline and ghost, 500 for primary and danger", () => {
    const { rerender } = render(<Button variant="outline">Go</Button>);
    const weightOf = () => screen.getByRole("button", { name: "Go" });
    expect(weightOf()).toHaveClass("font-normal");
    expect(weightOf()).not.toHaveClass("font-medium");

    rerender(<Button variant="ghost">Go</Button>);
    expect(weightOf()).toHaveClass("font-normal");
    expect(weightOf()).not.toHaveClass("font-medium");

    rerender(<Button variant="primary">Go</Button>);
    expect(weightOf()).toHaveClass("font-medium");
    expect(weightOf()).not.toHaveClass("font-normal");

    rerender(<Button variant="danger">Go</Button>);
    expect(weightOf()).toHaveClass("font-medium");
    expect(weightOf()).not.toHaveClass("font-normal");
  });

  it("the weight follows the variant at every size, except that a large lead action is always 500", () => {
    const { rerender } = render(<Button size="sm" variant="outline">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("font-normal");

    rerender(<Button size="row" variant="ghost">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("font-normal");

    // The sidebar's New session: an outline button the canvas draws at 13px and weight 500.
    rerender(<Button size="lg" variant="outline">Go</Button>);
    const lead = screen.getByRole("button", { name: "Go" });
    expect(lead).toHaveClass("font-medium");
    expect(lead).not.toHaveClass("font-normal");
  });

  it.each([
    ["primary", "sm", "font-medium"],
    ["primary", "row", "font-medium"],
    ["primary", "md", "font-medium"],
    ["primary", "lg", "font-medium"],
    ["danger", "sm", "font-medium"],
    ["danger", "md", "font-medium"],
    ["danger", "lg", "font-medium"],
    ["outline", "sm", "font-normal"],
    ["outline", "row", "font-normal"],
    ["outline", "md", "font-normal"],
    ["outline", "lg", "font-medium"],
    ["ghost", "sm", "font-normal"],
    ["ghost", "row", "font-normal"],
    ["ghost", "md", "font-normal"],
    ["ghost", "lg", "font-medium"],
    ["primary", "field", "font-medium"],
    ["danger", "field", "font-medium"],
    ["outline", "field", "font-normal"],
    ["ghost", "field", "font-normal"],
  ] as const)("a %s %s Button carries exactly one weight class, %s", (variant, size, expected) => {
    render(<Button variant={variant} size={size}>Go</Button>);
    const button = screen.getByRole("button", { name: "Go" });
    const weights = ["font-normal", "font-medium"].filter((name) => button.classList.contains(name));
    expect(weights).toEqual([expected]);
  });

  it("Button's `lg` is the 13px lead action and `field` is a 32px button with 12px text", () => {
    const { rerender } = render(<Button size="lg">Go</Button>);
    const lead = screen.getByRole("button", { name: "Go" });
    expect(lead).toHaveClass("h-8", "px-3", "text-ui", "font-medium");
    expect(lead).not.toHaveClass("text-ui-sm");

    // Settings → Agents' Check again: 32px to sit beside the search field, drawn like any other outline button.
    rerender(<Button size="field">Go</Button>);
    const beside = screen.getByRole("button", { name: "Go" });
    expect(beside).toHaveClass("h-8", "px-3", "text-ui-sm", "font-normal");
    expect(beside).not.toHaveClass("text-ui");
    expect(beside).not.toHaveClass("font-medium");

    rerender(<Button size="field" variant="primary">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("h-8", "text-ui-sm", "font-medium");
  });

  it("Button has a 26px size, and a ghost one can take the secondary text colour", () => {
    render(<Button size="row" variant="ghost" tone="secondary">Files</Button>);
    const back = screen.getByRole("button", { name: "Files" });
    expect(back).toHaveClass("h-6.5", "text-ui-sm", "text-fg-secondary");
    expect(back).not.toHaveClass("text-fg-muted");
  });

  it("IconButton has a terminal variant that stays light on the dark strip", () => {
    render(<IconButton label="New terminal" variant="terminal" size="sm">x</IconButton>);
    const add = screen.getByRole("button", { name: "New terminal" });
    expect(add).toHaveClass("text-terminal-fg-muted", "enabled:hover:bg-terminal-surface");
    expect(add).not.toHaveClass("text-fg-muted");
  });

  it("IconButton has a 26px size for the inspector's bars", () => {
    render(<IconButton label="Refresh" size="row">x</IconButton>);
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveClass("h-6.5", "w-6.5");
  });

  it("IconButton comes in 22, 24 and 28px, muted or secondary", () => {
    const { rerender } = render(<IconButton label="Stop">x</IconButton>);
    expect(screen.getByRole("button", { name: "Stop" })).toHaveClass("h-7", "w-7", "text-fg-muted");

    rerender(<IconButton label="Stop" size="xs" tone="secondary">x</IconButton>);
    const small = screen.getByRole("button", { name: "Stop" });
    expect(small).toHaveClass("h-5.5", "w-5.5", "text-fg-secondary");
    expect(small).not.toHaveClass("h-7");

    rerender(<IconButton label="Stop" size="sm">x</IconButton>);
    expect(screen.getByRole("button", { name: "Stop" })).toHaveClass("h-6", "w-6");
  });

  it("an open Chip or IconButton gets the open fill", () => {
    render(
      <>
        <Chip onClick={() => {}} aria-expanded>
          Plan
        </Chip>
        <IconButton label="More" aria-expanded="true">
          x
        </IconButton>
      </>,
    );

    expect(screen.getByRole("button", { name: "Plan" }).className).toContain("aria-expanded:bg-surface-hover");
    expect(screen.getByRole("button", { name: "Plan" }).className).toContain("aria-expanded:border-border-strong");
    expect(screen.getByRole("button", { name: "More" }).className).toContain("aria-expanded:bg-surface-hover");
  });

  it("a Popover with panelClassName places its panel there, anchored to the nearest positioned box", () => {
    const { container } = render(
      <Popover isOpen onClose={() => {}} label="Agents" trigger={<button type="button">Agents</button>} panelClassName="left-2 right-2 bottom-[60px]">
        <p>Inside</p>
      </Popover>,
    );

    const panel = screen.getByRole("menu", { name: "Agents" });
    expect(panel).toHaveClass("left-2", "right-2", "bottom-[60px]");
    expect(panel).not.toHaveClass("left-0");
    expect(panel).not.toHaveClass("right-0");
    expect(panel).not.toHaveClass("top-full");
    expect(container.firstElementChild).not.toHaveClass("relative");
  });
});

describe("Button", () => {
  it("defaults to type button and does not submit a form", () => {
    const submit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const { rerender } = render(
      <form onSubmit={submit}>
        <Button>Go</Button>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(submit).not.toHaveBeenCalled();

    rerender(
      <form onSubmit={submit}>
        <Button type="submit">Go</Button>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("variants use their tokens", () => {
    render(
      <>
        <Button variant="primary">P</Button>
        <Button variant="outline">O</Button>
        <Button variant="ghost">G</Button>
        <Button variant="danger">D</Button>
        <Button>Default</Button>
      </>,
    );
    const primary = screen.getByRole("button", { name: "P" });
    expect(primary).toHaveClass("bg-primary", "text-on-primary");
    expect(primary).toHaveClass("enabled:hover:bg-primary-hover");
    expect(primary).not.toHaveClass("hover:bg-primary-hover");
    expect(screen.getByRole("button", { name: "O" })).toHaveClass("border-border-strong");
    expect(screen.getByRole("button", { name: "G" })).toHaveClass("text-fg-muted");
    expect(screen.getByRole("button", { name: "D" })).toHaveClass(
      "bg-danger-surface",
      "text-danger",
    );
    expect(screen.getByRole("button", { name: "Default" })).toHaveClass("border-border-strong");
  });

  it("gives every variant a 1px border so rows align, outline keeping the visible one", () => {
    render(
      <>
        <Button variant="primary">P</Button>
        <Button variant="outline">O</Button>
        <Button variant="ghost">G</Button>
        <Button variant="danger">D</Button>
      </>,
    );
    for (const name of ["P", "G", "D"]) {
      const b = screen.getByRole("button", { name });
      expect(b).toHaveClass("border", "border-transparent");
    }
    const outline = screen.getByRole("button", { name: "O" });
    expect(outline).toHaveClass("border", "border-border-strong", "text-fg-secondary");
    expect(outline).not.toHaveClass("border-transparent");
  });

  it("renders its icon before the label", () => {
    render(<Button icon={<svg data-testid="icon" />}>Label</Button>);
    const button = screen.getByRole("button", { name: "Label" });
    expect(button.firstElementChild).toBe(screen.getByTestId("icon"));
    expect(button.lastChild?.textContent).toBe("Label");
  });

  it("disabled Button does not fire onClick", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Off
      </Button>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("appends className", () => {
    render(
      <Button variant="primary" className="ml-2">
        X
      </Button>,
    );
    expect(screen.getByRole("button", { name: "X" })).toHaveClass("ml-2", "bg-primary");
  });
});

describe("IconButton", () => {
  it("exposes its label", () => {
    render(
      <IconButton label="Close">
        <svg />
      </IconButton>,
    );
    expect(screen.getByRole("button", { name: "Close" })).toHaveAttribute("title", "Close");
  });

  it("primary uses primary tokens, ghost uses muted", () => {
    render(
      <>
        <IconButton label="P" variant="primary">
          <svg />
        </IconButton>
        <IconButton label="G">
          <svg />
        </IconButton>
      </>,
    );
    expect(screen.getByRole("button", { name: "P" })).toHaveClass("bg-primary", "rounded-lg");
    expect(screen.getByRole("button", { name: "G" })).toHaveClass("rounded-md", "text-fg-muted");
  });
});

describe("BlockerCard", () => {
  it("is a region named by its label, with the logo, heading, body, actions and footer", () => {
    render(
      <BlockerCard
        label="Install Codex"
        profileId="codex-acp"
        title="Codex isn't installed yet"
        action={<Button>Install Codex</Button>}
        footer={<p>Footer line</p>}
      >
        Codex needs Node.js before it can start.
      </BlockerCard>,
    );

    const card = screen.getByRole("region", { name: "Install Codex" });
    // Padded 16px with no shadow of its own, as drawn.
    expect(card).toHaveClass("rounded-xl", "border", "bg-surface-2", "p-4", "gap-3.5");
    expect(card).not.toHaveClass("shadow-popover");
    const heading = screen.getByRole("heading", { level: 2, name: "Codex isn't installed yet" });
    expect(heading).toHaveClass("font-semibold");
    expect(screen.getByText("Codex needs Node.js before it can start.")).toHaveClass("text-ui", "text-fg-muted");
    expect(screen.getByRole("button", { name: "Install Codex" })).toBeInTheDocument();
    const footer = screen.getByText("Footer line").parentElement;
    expect(footer).toHaveClass("border-t", "pt-3");
    expect(footer).not.toHaveClass("mt-3");
    // Codex's official logo is a decorative img: the heading already names the agent.
    expect(card.querySelector("img[alt='']")).not.toBeNull();
  });

  it("puts its logo in a 28px agent tile", () => {
    render(
      <BlockerCard label="Install Codex" profileId="codex-acp" title="Codex isn't installed yet">
        Body
      </BlockerCard>,
    );

    const tile = screen.getByRole("region", { name: "Install Codex" }).querySelector("img[alt='']")?.parentElement;
    expect(tile).toHaveClass("size-7", "rounded-lg", "bg-chip");
  });

  it("puts the main button at the header's right, and a bar across the card under the header", () => {
    render(
      <BlockerCard
        label="Install Codex"
        title="Codex isn't installed yet"
        action={<Button>Install Codex</Button>}
        below={<progress aria-label="Codex download" />}
      >
        Body
      </BlockerCard>,
    );

    const card = screen.getByRole("region", { name: "Install Codex" });
    const head = card.querySelector("[data-blocker-head]") as HTMLElement;
    expect(head).toHaveClass("flex", "items-center", "gap-3");
    const slot = screen.getByRole("button", { name: "Install Codex" }).parentElement as HTMLElement;
    expect(slot).toHaveClass("shrink-0");
    expect(slot.parentElement).toBe(head);
    expect(head.lastElementChild).toBe(slot);
    // The bar is the header's sibling, as wide as the card.
    expect(screen.getByRole("progressbar", { name: "Codex download" }).parentElement).toBe(card);
    expect(head.nextElementSibling).toBe(screen.getByRole("progressbar", { name: "Codex download" }));
  });

  it("tops its header out when there is no button beside a longer body", () => {
    render(
      <BlockerCard label="Sign in to Codex" title="Sign in to Codex">
        A longer body.
      </BlockerCard>,
    );
    expect(screen.getByRole("region", { name: "Sign in to Codex" }).querySelector("[data-blocker-head]")).toHaveClass("items-start");
  });

  it("leaves out the logo, actions and footer it is not given", () => {
    render(
      <BlockerCard label="Note" title="Something">
        Body
      </BlockerCard>,
    );

    const card = screen.getByRole("region", { name: "Note" });
    expect(card.querySelector("img, svg, [aria-hidden]")).toBeNull();
    expect(card.querySelector(".border-t")).toBeNull();
  });
});

describe("StatusLine", () => {
  const dotOf = (text: string) => screen.getByText(text).closest("span")?.querySelector('[aria-hidden="true"]');

  it("puts the word next to a dot in the status color", () => {
    render(<StatusLine status="attention">Waiting for you</StatusLine>);
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(dotOf("Waiting for you")).toHaveClass("rounded-full", "size-1.5", "bg-status-attention");
  });

  it("maps every status to its token", () => {
    render(
      <>
        <StatusLine status="running">Working</StatusLine>
        <StatusLine status="unread">Finished, unread</StatusLine>
        <StatusLine status="merged">Merged</StatusLine>
        <StatusLine status="danger">Failed</StatusLine>
      </>,
    );
    expect(dotOf("Working")).toHaveClass("bg-status-running");
    expect(dotOf("Finished, unread")).toHaveClass("bg-status-unread");
    expect(dotOf("Merged")).toHaveClass("bg-status-merged");
    expect(dotOf("Failed")).toHaveClass("bg-danger");
  });

  it("pulses only while running, and only when motion is allowed", () => {
    render(
      <>
        <StatusLine status="running">Working</StatusLine>
        <StatusLine status="attention">Waiting for you</StatusLine>
      </>,
    );
    expect(dotOf("Working")).toHaveClass("motion-safe:animate-pulse");
    expect(dotOf("Waiting for you")).not.toHaveClass("motion-safe:animate-pulse");
  });

  it("shows no dot when idle", () => {
    const { container } = render(<StatusLine status="idle">2 h ago</StatusLine>);
    expect(screen.getByText("2 h ago")).toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });
});

describe("Chip", () => {
  it("is a button only when it has an action", () => {
    const onClick = vi.fn();
    const { rerender, container } = render(<Chip onClick={onClick}>Plan 3/7</Chip>);
    const button = screen.getByRole("button", { name: "Plan 3/7" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("focus-ring");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<Chip>main</Chip>);
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector("[tabindex], button, a")).toBeNull();
  });

  it("uses the chip size and radius", () => {
    render(<Chip>main</Chip>);
    expect(screen.getByText("main").closest(".h-6")).toHaveClass("h-6", "text-caption", "rounded-md");
  });

  it("draws a border only in the outline variant", () => {
    render(
      <>
        <Chip>Outline</Chip>
        <Chip variant="plain">Plain</Chip>
      </>,
    );
    expect(screen.getByText("Outline").closest(".h-6")).toHaveClass("border-border");
    expect(screen.getByText("Plain").closest(".h-6")).toHaveClass("border-transparent");
  });

  it("hides its icon from assistive tech", () => {
    render(<Chip icon={<svg data-testid="icon" />}>#134 Open</Chip>);
    expect(screen.getByTestId("icon").parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("names itself with label when the text is not enough", () => {
    render(
      <Chip onClick={() => {}} label="42 lines added, 11 removed. Open changes">
        +42 −11
      </Chip>,
    );
    expect(screen.getByRole("button", { name: "42 lines added, 11 removed. Open changes" })).toBeInTheDocument();
  });
});

describe("Tabs", () => {
  type Id = "changes" | "activity" | "files";
  const TABS: readonly TabItem<Id>[] = [
    { id: "changes", label: "Changes", count: 3 },
    { id: "activity", label: "Activity" },
    { id: "files", label: "Files", count: 0 },
  ];
  const renderTabs = (selected: Id, onSelect = vi.fn()) =>
    render(<Tabs tabs={TABS} selected={selected} onSelect={onSelect} label="Inspector" idPrefix="insp" />);

  it("marks the selected tab", () => {
    renderTabs("changes");
    const list = screen.getByRole("tablist", { name: "Inspector" });
    expect(list).toHaveClass("inline-flex", "gap-0.5", "rounded-lg", "bg-chip", "p-0.5");
    const changes = screen.getByRole("tab", { name: /Changes/ });
    expect(changes).toHaveAttribute("aria-selected", "true");
    expect(changes).toHaveAttribute("tabindex", "0");
    expect(changes).toHaveClass("h-6.5", "rounded-md", "px-2.5", "text-ui-sm", "bg-surface-hover", "text-fg");
    expect(changes).not.toHaveClass("border-b-2");
    expect(changes).toHaveAttribute("aria-controls", tabIds("insp", "changes").panel);
    expect(changes).toHaveAttribute("id", tabIds("insp", "changes").tab);
    const activity = screen.getByRole("tab", { name: "Activity" });
    expect(activity).toHaveAttribute("aria-selected", "false");
    expect(activity).toHaveAttribute("tabindex", "-1");
    expect(activity).toHaveClass("text-fg-muted");
  });

  it("moves focus with the arrow keys, wrapping, and picks nothing on the way", () => {
    const onSelect = vi.fn();
    renderTabs("files", onSelect);
    screen.getByRole("tab", { name: "Files" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /Changes/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Activity" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Files" })).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();

    // Return and Space press the button that has focus.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.click(document.activeElement!);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("changes");
  });

  it("jumps with Home and End", () => {
    const onSelect = vi.fn();
    renderTabs("activity", onSelect);
    screen.getByRole("tab", { name: "Activity" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { name: "Files" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("tab", { name: /Changes/ })).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows a count only when it is above zero", () => {
    renderTabs("changes");
    expect(screen.getByRole("tab", { name: /Changes/ })).toHaveTextContent("3");
    expect(screen.getByRole("tab", { name: "Files" })).toHaveTextContent(/^Files$/);
  });
});

describe("Popover focus after a choice that moves it", () => {
  function RenameHarness() {
    const [isOpen, setOpen] = useState(true);
    const [isRenaming, setRenaming] = useState(false);
    return (
      <>
        <Popover
          isOpen={isOpen}
          onClose={() => setOpen(false)}
          label="More options"
          trigger={
            <button type="button" onClick={() => setOpen((wasOpen) => !wasOpen)}>
              More options
            </button>
          }
        >
          <PopoverOption
            onSelect={() => {
              setOpen(false);
              setRenaming(true);
            }}
          >
            Rename
          </PopoverOption>
        </Popover>
        {isRenaming && <input aria-label="Rename" autoFocus />}
      </>
    );
  }

  it("leaves focus where the choice put it, rather than on the trigger", () => {
    render(<RenameHarness />);
    const rename = screen.getByRole("menuitem", { name: "Rename" });
    // A keyboard user: focus is inside the menu when the item is chosen.
    rename.focus();
    fireEvent.click(rename);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Rename" }));
  });
});

describe("Popover", () => {
  interface HarnessProps {
    role?: "menu" | "listbox" | "dialog";
    side?: "bottom" | "top";
    onClose?: () => void;
    children?: ReactNode;
  }

  function Harness({ role, side, onClose = () => {}, children }: HarnessProps) {
    const [isOpen, setOpen] = useState(false);
    return (
      <Popover
        isOpen={isOpen}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        trigger={
          <button type="button" onClick={() => setOpen((wasOpen) => !wasOpen)}>
            Mode
          </button>
        }
        label="Mode menu"
        role={role}
        side={side}
      >
        {children ?? (
          <>
            <PopoverHeader>Mode</PopoverHeader>
            <PopoverOption selected onSelect={() => {}}>
              Ask
            </PopoverOption>
            <PopoverOption onSelect={() => {}} description="Edits files without asking">
              Auto
            </PopoverOption>
          </>
        )}
      </Popover>
    );
  }

  const open = () => fireEvent.click(screen.getByRole("button", { name: "Mode" }));

  it("renders its panel only while open, named by label", () => {
    render(<Harness />);
    expect(screen.queryByRole("menu")).toBeNull();
    open();
    expect(screen.getByRole("menu", { name: "Mode menu" })).toHaveClass("bg-surface-3", "shadow-popover", "rounded-panel", "p-1");
  });

  it("closes on Escape and gives focus back to the trigger", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    open();
    const option = screen.getByRole("menuitem", { name: /Auto/ });
    option.focus();
    fireEvent.keyDown(option, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "Mode" })).toHaveFocus();
  });

  it("closes on a click outside but not inside", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    open();
    fireEvent.mouseDown(screen.getByRole("menuitem", { name: /Ask/ }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens above the trigger when side is top", () => {
    render(<Harness side="top" />);
    open();
    expect(screen.getByRole("menu")).toHaveClass("bottom-full", "mb-1");
  });

  it("marks the selected option", () => {
    const { unmount } = render(<Harness role="listbox" />);
    open();
    const selected = screen.getByRole("option", { name: /Ask/ });
    expect(selected).toHaveAttribute("aria-selected", "true");
    expect(selected).toHaveClass("bg-surface-hover");
    expect(selected.querySelector("svg")).not.toBeNull();
    const other = screen.getByRole("option", { name: /Auto/ });
    expect(other).toHaveAttribute("aria-selected", "false");
    expect(other.querySelector("svg")).toBeNull();
    unmount();

    render(<Harness />);
    open();
    expect(screen.getByRole("menuitem", { name: /Ask/ })).not.toHaveAttribute("aria-selected");
  });

  it("does not select a disabled option", () => {
    const onSelect = vi.fn();
    render(
      <Harness>
        <PopoverOption disabled onSelect={onSelect}>
          Plan
        </PopoverOption>
      </Harness>,
    );
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "Plan" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("makes radio items of a menu's options, checked when selected", () => {
    render(
      <Harness>
        <PopoverOption isRadio selected onSelect={() => {}}>
          High
        </PopoverOption>
        <PopoverOption isRadio onSelect={() => {}}>
          Low
        </PopoverOption>
      </Harness>,
    );
    open();
    expect(screen.getByRole("menuitemradio", { checked: true })).toHaveTextContent("High");
    expect(screen.getByRole("menuitemradio", { checked: false })).toHaveTextContent("Low");
  });

  it("holds a listbox of options inside a dialog, beside a search field", () => {
    render(
      <Harness role="dialog">
        <input aria-label="Search models" />
        <PopoverList label="Models">
          <PopoverOption selected onSelect={() => {}}>
            Sonnet
          </PopoverOption>
        </PopoverList>
      </Harness>,
    );
    open();
    const list = screen.getByRole("listbox", { name: "Models" });
    expect(screen.getByRole("dialog", { name: "Mode menu" })).toContainElement(list);
    expect(screen.getByRole("option", { name: "Sonnet" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Highlighted", () => {
  it("marks every match of the query, in any case", () => {
    const { container } = render(<Highlighted text="ReadMe me.md" query="ME" />);
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["Me", "me"]);
    expect(container).toHaveTextContent("ReadMe me.md");
  });
});

describe("Toast", () => {
  it("takes the panel radius", () => {
    render(<Toast message="Saved." onDismiss={() => {}} />);
    expect(screen.getByRole("status")).toHaveClass("rounded-panel", "bg-surface-3", "shadow-popover");
  });

  it("brings a new notice into view once, so one that appears in a column scrolled away from it is seen", () => {
    const reveal = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = reveal;
    try {
      const { rerender } = render(<Toast message="Could not create a worktree." onDismiss={() => {}} />);
      expect(reveal).toHaveBeenCalledTimes(1);
      expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
      expect(reveal.mock.contexts[0]).toBe(screen.getByRole("status"));

      rerender(<Toast message="Could not create a worktree." onDismiss={() => {}} />);
      expect(reveal).toHaveBeenCalledTimes(1);

      rerender(<Toast message="Could not save." onDismiss={() => {}} />);
      expect(reveal).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("shows the message with a dismiss button", () => {
    const onDismiss = vi.fn();
    render(<Toast message="Could not open the link." onDismiss={onDismiss} />);
    expect(screen.getByText("Could not open the link.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("speaks errors as alerts and the rest as status", () => {
    render(
      <>
        <Toast tone="error" message="Failed" onDismiss={() => {}} />
        <Toast tone="warning" message="Careful" onDismiss={() => {}} />
        <Toast tone="info" message="Heads up" onDismiss={() => {}} />
      </>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Failed");
    expect(alert).toHaveClass("border-danger");
    const statuses = screen.getAllByRole("status");
    expect(statuses.map((status) => status.textContent)).toEqual(["Careful", "Heads up"]);
  });

  it("draws a warning with the circle-alert icon, off the danger border, and leaves an error as it was", () => {
    render(
      <>
        <Toast tone="warning" message="Careful" onDismiss={() => {}} />
        <Toast tone="error" message="Failed" onDismiss={() => {}} />
      </>,
    );
    const warning = screen.getByRole("status");
    expect(warning).not.toHaveClass("border-danger");
    expect(warning.querySelector(".lucide-circle-alert")?.getAttribute("class")).toContain("text-status-attention");
    expect(within(warning).getByText("Careful")).toHaveClass("text-fg-secondary");
    expect(within(warning).getByRole("button", { name: "Dismiss notice" })).toHaveClass("h-5.5", "w-5.5");

    const error = screen.getByRole("alert");
    expect(error).toHaveClass("border-danger");
    expect(error.querySelector(".lucide-circle-alert")?.getAttribute("class")).toContain("text-danger");
    expect(within(error).getByText("Failed")).toHaveClass("text-fg");
  });

  it("runs its action", () => {
    const onClick = vi.fn();
    render(<Toast tone="error" message="Failed" action={{ label: "Try again", onClick }} onDismiss={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("wraps a long message inside the card", () => {
    const message = "/Users/someone/".repeat(20);
    render(<Toast message={message} onDismiss={() => {}} />);
    expect(screen.getByRole("status")).toHaveClass("w-[340px]");
    // As wide as the card, and broken anywhere: a path has no spaces, and in a column that starts its
    // items at the left a paragraph is otherwise as wide as its longest word, past the card's edge.
    const text = screen.getByText(message);
    expect(text).toHaveClass("w-full", "min-w-0", "[overflow-wrap:anywhere]");
    // `break-words` sets the same property to a value that does not shrink the paragraph, and would win.
    expect(text).not.toHaveClass("break-words");
  });

  it("stacks toasts in the corner", () => {
    render(
      <ToastStack>
        <Toast message="One" onDismiss={() => {}} />
      </ToastStack>,
    );
    expect(screen.getByRole("status").parentElement).toHaveClass("absolute", "right-6", "bottom-6", "z-40");
  });
});
