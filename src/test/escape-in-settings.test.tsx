import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { PrivateDialog } from "../components/private/PrivateDialog";
import { DelegateDialog } from "../components/delegation/DelegateDialog";
import { TerminalSignInDialog } from "../components/TerminalSignInDialog";
import { Popover, PopoverOption } from "../components/ui/Popover";
import { useAppShortcuts } from "../hooks/useAppShortcuts";
import { createPtyOutputStore } from "../lib/pty-output-store";

vi.mock("../components/TerminalView", () => ({ TerminalView: () => null }));

/** What a page in Settings opens: it closes itself, and Escape must go no further. */
type Opened = (close: () => void) => ReactNode;

function Settings({ onCloseSettings, opened }: { onCloseSettings: () => void; opened: Opened }) {
  const [isOpen, setIsOpen] = useState(true);
  useAppShortcuts({
    onNewSession: () => {},
    onSearchSessions: () => {},
    onToggleSidebar: () => {},
    onToggleSettings: () => {},
    onCloseSettings,
    isSettingsOpen: true,
  });
  return isOpen ? opened(() => setIsOpen(false)) : <p>Settings page</p>;
}

/**
 * A browser runs microtasks between two listeners of one key press, so React has already removed what the first
 * listener closed when the second one looks. An event dispatched from a script has no such gap: this makes it.
 */
let removeGap = () => {};
function pressEscapeAsBrowserDoes() {
  const flush = () => flushSync(() => {});
  document.addEventListener("keydown", flush);
  removeGap = () => document.removeEventListener("keydown", flush);
  fireEvent.keyDown(document.body, { key: "Escape" });
}

afterEach(() => {
  removeGap();
});

describe("Escape in something open over Settings", () => {
  const cases: [string, Opened][] = [
    [
      "a menu",
      (close) => (
        <Popover isOpen onClose={close} label="More" trigger={<button type="button">More</button>}>
          <PopoverOption onSelect={() => {}}>Remove</PopoverOption>
        </Popover>
      ),
    ],
    ["a Private mode dialog", (close) => <PrivateDialog title="Use your own key" footer={null} onEscape={close}>Key</PrivateDialog>],
    [
      "the delegate dialog, back with a refused task",
      (close) => (
        <DelegateDialog
          agents={[]}
          sourceAgentName="Claude Code"
          isSourceRunning
          controlsFor={() => ({ agentName: "Codex", onOpen: () => {} })}
          onDelegate={() => {}}
          onCancel={close}
        />
      ),
    ],
    [
      "the sign-in dialog",
      (close) => (
        <TerminalSignInDialog
          state={{ terminalId: "signin-1", agentName: "Codex", methodName: "ChatGPT", phase: "failed" }}
          output={createPtyOutputStore()}
          onClose={close}
          onInput={() => {}}
          onResize={() => {}}
        />
      ),
    ],
  ];

  it.each(cases)("closes %s and leaves Settings open", (_name, opened) => {
    const onCloseSettings = vi.fn();
    render(<Settings onCloseSettings={onCloseSettings} opened={opened} />);

    pressEscapeAsBrowserDoes();

    expect(screen.getByText("Settings page")).toBeInTheDocument();
    expect(onCloseSettings).not.toHaveBeenCalled();
  });
});
