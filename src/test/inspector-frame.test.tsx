import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { Inspector } from "../components/inspector/Inspector";

function renderInspector() {
  return render(
    <Inspector tab="changes" tabs={["changes", "activity", "files", "terminal"]} width={380} onSelect={() => {}} onResize={() => {}} onClose={() => {}}>
      <p>panel</p>
    </Inspector>,
  );
}

describe("the Browser tab's room", () => {
  it("widens past 720px by keyboard when the window has room", () => {
    const onResize = vi.fn();
    render(
      <Inspector tab="browser" tabs={["browser"]} width={712} maxWidth={1400} onSelect={() => {}} onResize={onResize} onClose={() => {}}>
        <p>page</p>
      </Inspector>,
    );
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize inspector" }), { key: "ArrowLeft" });
    expect(onResize).toHaveBeenCalledWith(728);
  });

  it("fills the stage with no resize edge while expanded", () => {
    render(
      <Inspector tab="browser" tabs={["browser"]} width={560} isExpanded onSelect={() => {}} onResize={() => {}} onClose={() => {}}>
        <p>page</p>
      </Inspector>,
    );
    const inspector = screen.getByRole("region", { name: "Inspector" });
    expect(inspector).toHaveClass("flex-1");
    expect(inspector.style.width).toBe("");
    expect(screen.queryByRole("separator", { name: "Resize inspector" })).toBeNull();
  });
});

describe("the inspector's frame as drawn", () => {
  it("the tab strip is 48px with the canvas padding", () => {
    renderInspector();
    const strip = screen.getByRole("tablist", { name: "Inspector" }).parentElement!;
    expect(strip).toHaveClass("h-12", "pl-3", "pr-2");
    // The segmented track keeps its own 30px height, centred in the strip, not stretched to it.
    expect(screen.getByRole("tablist", { name: "Inspector" })).toHaveClass("self-center");
  });

  it("draws a flush sheet with a hairline divider and keeps the resize handle outside the clip", () => {
    renderInspector();
    const region = screen.getByRole("region", { name: "Inspector" });
    const sheet = region.querySelector('[data-sheet="inspector"]') as HTMLElement;
    expect(sheet).toHaveClass("border-l", "border-border", "bg-sheet", "overflow-hidden");
    expect(sheet).not.toHaveClass("rounded-panel");
    expect(region).not.toHaveClass("border-l", "bg-surface-1", "overflow-hidden");
    const handle = screen.getByRole("separator", { name: "Resize inspector" });
    expect(sheet.contains(handle)).toBe(false);
    expect(handle).toHaveClass("-left-[5px]", "w-[10px]");
  });

  it("close is a 24px icon button", () => {
    renderInspector();
    expect(screen.getByRole("button", { name: "Close inspector" })).toHaveClass("h-6", "w-6");
  });

  it("the section sets the 13/18 base text", () => {
    renderInspector();
    expect(screen.getByRole("region", { name: "Inspector" })).toHaveClass("text-ui", "text-fg");
  });

  it("the resize edge shows its line and grip while dragged", () => {
    renderInspector();
    const edge = screen.getByRole("separator", { name: "Resize inspector" });
    const [line, grip] = [...edge.querySelectorAll("[aria-hidden='true']")];
    expect(line).toHaveClass("w-[3px]", "bg-border-strong");
    expect(grip).toHaveClass("h-9", "w-2.5", "rounded-[5px]", "bg-border-strong");

    expect(edge).not.toHaveAttribute("data-dragging");
    fireEvent.pointerDown(edge, { clientX: 100 });
    expect(edge).toHaveAttribute("data-dragging");
    fireEvent.pointerUp(window);
    expect(edge).not.toHaveAttribute("data-dragging");
  });

  it("a drag ends when the pointer is cancelled or the window loses focus, and only the main button starts one", () => {
    renderInspector();
    const edge = screen.getByRole("separator", { name: "Resize inspector" });

    fireEvent.pointerDown(edge, { clientX: 100, button: 2 });
    expect(edge).not.toHaveAttribute("data-dragging");

    fireEvent.pointerDown(edge, { clientX: 100, button: 0 });
    fireEvent.pointerCancel(window);
    expect(edge).not.toHaveAttribute("data-dragging");

    fireEvent.pointerDown(edge, { clientX: 100, button: 0 });
    // A mouse released outside the window sends no pointerup here; the window losing focus ends it instead.
    fireEvent.blur(window);
    expect(edge).not.toHaveAttribute("data-dragging");
  });
});
