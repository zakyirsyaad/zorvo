import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Inspector } from "../components/inspector/Inspector";
import { MessageActionBar } from "../components/MessageActionBar";
import { UserMessageBar } from "../components/chat/UserMessageBar";
import { RemoveProjectDialog } from "../components/sidebar/RemoveProjectDialog";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { ToolDetails } from "../components/chat/ToolDetails";

const ROOT = join(__dirname, "..", "..");

describe("Wave 1 UI, motion, and tactile polish", () => {
  it("applies macOS font smoothing, base pointer cursor, and thin scrollbar in globals.css, with zero transition-all in hot cards", () => {
    const css = readFileSync(join(ROOT, "src/styles/globals.css"), "utf8");
    expect(css).toContain("-webkit-font-smoothing: antialiased");
    expect(css).toMatch(/cursor:\s*pointer/);
    expect(css).toContain("scrollbar-width: thin");

    for (const rel of [
      "src/components/ComposerDock.tsx",
      "src/components/ActionCard.tsx",
      "src/components/chat/ElicitationCard.tsx",
    ]) {
      expect(readFileSync(join(ROOT, rel), "utf8"), rel).not.toContain("transition-all");
    }
  });

  it("gives Button and IconButton tactile active press states and a hover state on Button danger", () => {
    render(
      <div>
        <Button variant="danger">Delete</Button>
        <IconButton label="Close">×</IconButton>
      </div>,
    );
    const danger = screen.getByRole("button", { name: "Delete" });
    expect(danger.className).toContain("enabled:active:scale-[0.98]");
    expect(danger.className).toMatch(/enabled:hover:/);

    const icon = screen.getByRole("button", { name: "Close" });
    expect(icon.className).toContain("enabled:active:scale-[0.96]");
  });

  it("renders a single checkmark and valid dialog->listbox ARIA in Inspector's All inspector tabs menu", () => {
    render(
      <Inspector
        tab="changes"
        tabs={["changes", "activity", "files", "artifacts", "terminal"]}
        width={380}
        counts={{ changes: 3 }}
        onSelect={vi.fn()}
        onResize={vi.fn()}
        onClose={vi.fn()}
      >
        <div>Body</div>
      </Inspector>,
    );

    fireEvent.click(screen.getByRole("button", { name: "All inspector tabs" }));
    const dialog = screen.getByRole("dialog", { name: "All inspector tabs" });
    const listbox = within(dialog).getByRole("listbox", { name: "All inspector tabs" });
    const selectedOption = within(listbox).getByRole("option", { name: /Changes/ });
    expect(selectedOption.querySelectorAll("svg")).toHaveLength(1);
    expect(within(selectedOption).getByText("3")).toHaveClass("tabular-nums");
  });

  it("keeps MessageActionBar visible while speaking or copied and announces Copied", () => {
    const { container, rerender } = render(
      <MessageActionBar copied={false} onCopy={vi.fn()} readAloud={{ speaking: true, onToggle: vi.fn() }} />,
    );
    const bar = container.querySelector("[data-message-actions]") as HTMLElement;
    expect(bar.className.split(" ")).toContain("opacity-100");
    expect(bar.className.split(" ")).not.toContain("opacity-0");

    rerender(<MessageActionBar copied onCopy={vi.fn()} readAloud={{ speaking: false, onToggle: vi.fn() }} />);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("keeps UserMessageBar visible while confirming rewind", () => {
    const { container } = render(<UserMessageBar copied={false} onCopy={vi.fn()} onRewind={vi.fn()} />);
    const bar = container.querySelector("[data-message-actions]") as HTMLElement;
    expect(bar.className.split(" ")).toContain("opacity-0");

    fireEvent.click(screen.getByRole("button", { name: "Rewind to here" }));
    expect(bar.className.split(" ")).toContain("opacity-100");
    expect(bar.className.split(" ")).not.toContain("opacity-0");
  });

  it("focuses RemoveProjectDialog on mount, uses valid typography, animates entrance, and uses tabular-nums on counts", () => {
    render(
      <RemoveProjectDialog
        project={{ path: "/tmp/p", name: "zorvo", activeCount: 2, pinnedCount: 0, archivedCount: 1, totalCount: 3 }}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    expect(dialog.className).toContain("animate-menu-in");
    const heading = within(dialog).getByRole("heading", { name: "Remove zorvo from Zorvo?" });
    expect(heading.className).not.toContain("text-heading");
    expect(within(dialog).getByText("2 active")).toHaveClass("tabular-nums");
  });

  it("wraps ToolDetails diff rows in min-w-full w-max so horizontal scroll preserves backgrounds", () => {
    const { container } = render(
      <ToolDetails
        details={[
          {
            kind: "diff",
            path: "src/app.ts",
            isNewFile: false,
            rows: [{ kind: "added", text: "const veryLongLine = 1;" }],
          },
        ]}
      />,
    );
    const addedLine = container.querySelector('[data-line="added"]') as HTMLElement;
    expect(addedLine.parentElement).toHaveClass("min-w-full", "w-max");
  });

  it("uses singular cookie grammar in BrowserToolbar and valid text-caption in BrowserTools", () => {
    const toolbarSrc = readFileSync(join(ROOT, "src/components/browser/BrowserToolbar.tsx"), "utf8");
    expect(toolbarSrc).toMatch(/cookieCount === 1 \? ["']1 cookie in use["']/);
    const toolsSrc = readFileSync(join(ROOT, "src/components/browser/BrowserTools.tsx"), "utf8");
    expect(toolsSrc).not.toContain("text-code");
  });

  it("wraps long unbroken URLs and inline code paths inside list items without overflowing the user bubble or ChatCanvas", async () => {
    const { MessageRow } = await import("../components/chat/MessageRow");
    const { ChatCanvas } = await import("../components/ChatCanvas");
    const longUrl = "file:///Users/mac/Downloads/1.%20Titan%20Global%20Macro%20Enhanced%20strategy_Performance%20Report_As%20of%20November.pdf";
    const userMsg = {
      id: "u-overflow",
      role: "user" as const,
      content: `1. cek ini\n2. ${longUrl}\n3. \`/private/var/folders/very/long/path/without/spaces/fund-report-p2.pdf\``,
      timestamp: Date.now(),
    };
    const agentMsg = {
      id: "a-overflow",
      role: "agent" as const,
      content: `Path: \`/private/var/folders/very/long/path/without/spaces/fund-report-p2.pdf\``,
      timestamp: Date.now(),
      isComplete: true,
    };

    const { container } = render(<ChatCanvas messages={[userMsg, agentMsg]} agentName="OpenCode" />);

    const canvas = screen.getByTestId("chat-canvas-container");
    expect(canvas).toHaveClass("overflow-x-hidden");

    const userRow = screen.getByTestId("chat-message-u-overflow");
    const userBubble = userRow.querySelector("[data-selectable-text]") as HTMLElement;
    expect(userBubble).toHaveClass("min-w-0", "[overflow-wrap:anywhere]");

    const ol = userBubble.querySelector("ol") as HTMLElement;
    expect(ol).toHaveClass("[overflow-wrap:anywhere]");

    const inlineCode = userBubble.querySelector("code") as HTMLElement;
    expect(inlineCode).toHaveClass("[overflow-wrap:anywhere]");

    const agentRow = screen.getByTestId("chat-message-a-overflow");
    const agentBody = agentRow.querySelector("[data-message-body]") as HTMLElement;
    expect(agentBody).toHaveClass("min-w-0");

    // Verify MessageRow export usage
    expect(MessageRow).toBeDefined();
    expect(container).toBeTruthy();
  });
});
