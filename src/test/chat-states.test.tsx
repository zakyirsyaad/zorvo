import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { FailedTurnBanner } from "../components/FailedTurnBanner";
import { BackgroundTasksLine, WorkingIndicator } from "../components/chat/ReplyExtras";
import { AgentStallNotice } from "../components/chat/AgentStallNotice";

describe("the failed turn, as drawn", () => {
  it("is one danger row: the icon, the words in fg, and Try again on the right before Details and Dismiss", () => {
    render(
      <FailedTurnBanner
        agentName="Claude Code"
        error="Request timed out\nat line 1"
        isBusy={false}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const alert = screen.getByRole("alert");
    const row = alert.firstElementChild as HTMLElement;
    expect(row).toHaveClass("flex", "items-center", "gap-3");
    expect(alert).toHaveClass("py-3", "pr-3", "pl-4", "rounded-xl", "border-danger", "bg-danger-surface");
    expect(row.querySelector(".lucide-circle-alert")?.getAttribute("class")).toContain("text-danger");
    expect(row.querySelector("p")).toHaveClass("text-ui", "flex-col");
    expect(row.querySelector("[data-notice-title]")).toHaveClass("font-semibold", "text-fg");
    const tryAgain = within(row).getByRole("button", { name: "Try again" });
    expect(tryAgain).toHaveClass("h-7", "border-border-strong");
    expect(within(tryAgain).getByText("Try again")).toHaveClass("text-fg");
    const names = within(row).getAllByRole("button").map((button) => button.textContent || button.getAttribute("aria-label"));
    expect(names[0]).toBe("Try again");
    expect(names.at(-1)).toBe("Dismiss notice");
  });
});

describe("the working line, as drawn", () => {
  it("is the Zorvo symbol at work, the words in fg-secondary and the time in fg-subtle", () => {
    render(<WorkingIndicator agentName="Claude Code" since={Date.now() - 72_000} />);
    const line = screen.getByTestId("agent-working");
    const logo = line.querySelector("[data-working-logo]") as HTMLElement;
    const svg = logo.querySelector("svg") as SVGElement;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveClass("size-3.5");
    // The chevrons light in turn and the cursor blinks, each only with motion allowed.
    const paths = [...svg.querySelectorAll("path")].map((path) => path.getAttribute("class"));
    expect(paths).toEqual([
      "motion-safe:animate-working-chevron",
      "motion-safe:animate-working-chevron-late",
      "motion-safe:animate-working-cursor",
    ]);
    expect(logo.parentElement).toHaveClass("gap-2.5");
    expect(line).toHaveTextContent(/^Claude Code is working/);
    expect(within(line).getByText("Claude Code is working")).toHaveClass("text-ui", "text-fg-secondary");
    const time = within(line).getByText("1m 12s");
    expect(time).toHaveClass("text-caption", "text-fg-subtle", "tabular-nums");
    expect(time).toHaveAttribute("aria-hidden", "true");
  });

  it("shows Starting <Agent>… while starting", () => {
    render(<WorkingIndicator agentName="OpenCode" since={Date.now() - 3_000} isStarting />);
    const line = screen.getByTestId("agent-working");
    expect(within(line).getByText("Starting OpenCode…")).toHaveClass("text-ui", "text-fg-secondary");
  });
});

describe("the background tasks status line", () => {
  it("shows singular/plural count with a status-running dot and a View button", () => {
    const onView = vi.fn();
    const { rerender } = render(<BackgroundTasksLine count={1} onView={onView} />);
    const line = screen.getByTestId("background-tasks-line");
    expect(line).toHaveTextContent("1 background task running");
    expect(line.querySelector(".bg-status-running")).not.toBeNull();
    const viewBtn = within(line).getByRole("button", { name: "View" });
    expect(viewBtn).toHaveClass("focus-ring");
    fireEvent.click(viewBtn);
    expect(onView).toHaveBeenCalledTimes(1);

    rerender(<BackgroundTasksLine count={2} />);
    expect(screen.getByTestId("background-tasks-line")).toHaveTextContent("2 background tasks running");
    expect(within(screen.getByTestId("background-tasks-line")).queryByRole("button", { name: "View" })).toBeNull();
  });
});

describe("the stall notice, as drawn", () => {
  it("leads with a clock in attention, reads as a title over a muted sentence, and offers a 28px Stop with a square", () => {
    render(
      <AgentStallNotice
        agentName="Qwen Code"
        messages={[]}
        failures={{ count: 3, source: "qwen-lifecycle" }}
        onStop={vi.fn()}
      />,
    );
    const notice = screen.getByRole("status");
    expect(notice).toHaveClass("flex", "items-center", "gap-3", "py-3", "pr-3", "pl-4", "rounded-xl", "border-border", "bg-surface-2");
    expect(notice.querySelector(".lucide-clock")?.getAttribute("class")).toContain("text-status-attention");
    expect(notice.querySelector("[data-notice-title]")).toHaveClass("font-semibold", "text-fg");
    expect(notice.querySelector("[data-notice-title]")).toHaveTextContent("Qwen Code's requests failed 3 times in a row.");
    expect(notice.querySelector("[data-notice-body]")).toBeNull();
    const stop = within(notice).getByRole("button", { name: "Stop" });
    expect(stop).toHaveClass("h-7");
    expect(stop.querySelector(".lucide-square")).not.toBeNull();
  });
});
