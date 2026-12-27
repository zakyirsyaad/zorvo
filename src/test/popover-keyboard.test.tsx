import "@testing-library/jest-dom/vitest";
import { describe, expect, it } from "vitest";
import { useState, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Popover, PopoverOption, PopoverSearch } from "../components/ui/Popover";

const item = (name: string) => screen.getByRole("menuitem", { name });
const trigger = () => screen.getByRole("button", { name: "More" });
/** A browser's click carries the number of presses; one made by Return, Space or VoiceOver carries none. */
const openWithKeyboard = () => {
  trigger().focus();
  fireEvent.click(trigger(), { detail: 0 });
};
const openWithMouse = () => fireEvent.click(trigger(), { detail: 1 });

function Menu({ role, children }: { role?: "menu" | "dialog"; children?: (close: () => void) => ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  return (
    <>
      <Popover
        isOpen={isOpen}
        onClose={close}
        label="More"
        role={role}
        trigger={<button type="button" onClick={() => setIsOpen((open) => !open)}>More</button>}
      >
        {children?.(close) ?? (
          <>
            <PopoverOption onSelect={close} disabled>Rename</PopoverOption>
            <PopoverOption onSelect={close}>Pin</PopoverOption>
            <PopoverOption onSelect={close}>Archive</PopoverOption>
            <PopoverOption onSelect={close}>Delete</PopoverOption>
          </>
        )}
      </Popover>
    </>
  );
}

const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

describe("a menu from the keyboard", () => {
  it("puts focus on its first item that can be picked", () => {
    render(<Menu />);
    openWithKeyboard();
    expect(item("Pin")).toHaveFocus();
  });

  it("moves with the arrow keys, round the ends, and with Home and End", () => {
    render(<Menu />);
    openWithKeyboard();

    press("ArrowDown");
    expect(item("Archive")).toHaveFocus();
    press("End");
    expect(item("Delete")).toHaveFocus();
    press("ArrowDown");
    expect(item("Pin")).toHaveFocus();
    press("ArrowUp");
    expect(item("Delete")).toHaveFocus();
    press("Home");
    expect(item("Pin")).toHaveFocus();
  });

  it.each([
    ["Escape", () => press("Escape")],
    ["a pick", () => fireEvent.click(item("Archive"))],
  ])("gives focus back to its button on %s", (_name, end) => {
    render(<Menu />);
    openWithKeyboard();
    end();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("leaves focus where it is when opened with the mouse, and Down still goes into it", () => {
    render(<Menu />);
    trigger().focus();
    openWithMouse();
    expect(trigger()).toHaveFocus();
    press("ArrowDown");
    expect(item("Pin")).toHaveFocus();
  });

  it("leaves a panel's own keys and focus alone", () => {
    render(
      <Menu role="dialog">
        {() => (
          <>
            <PopoverSearch value="" onChange={() => {}} placeholder="Search branches" autoFocus />
            <PopoverOption onSelect={() => {}}>main</PopoverOption>
          </>
        )}
      </Menu>,
    );
    openWithKeyboard();
    const field = screen.getByRole("textbox", { name: "Search branches" });
    expect(field).toHaveFocus();
    press("ArrowDown");
    expect(field).toHaveFocus();
  });
});
