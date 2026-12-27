import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderHook } from "@testing-library/react";
import { useAppShortcuts } from "../hooks/useAppShortcuts";

describe("useAppShortcuts", () => {
  function handlers() {
    return {
      onNewSession: vi.fn(),
      onSearchSessions: vi.fn(),
      onToggleSidebar: vi.fn(),
      onToggleSettings: vi.fn(),
      onCloseSettings: vi.fn(),
      isSettingsOpen: false,
      onBack: vi.fn(),
      onForward: vi.fn(),
      onStopAgent: vi.fn(),
      onToggleInspector: vi.fn(),
    };
  }

  it("leaves the keyboard to a focused terminal, but still opens Settings with Cmd+,", () => {
    const h = handlers();
    renderHook(() => useAppShortcuts(h));

    const terminal = document.createElement("div");
    terminal.setAttribute("data-terminal-view", "");
    const textarea = document.createElement("textarea");
    terminal.appendChild(textarea);
    document.body.appendChild(terminal);

    fireEvent.keyDown(textarea, { key: "k", metaKey: true });
    fireEvent.keyDown(textarea, { key: "n", metaKey: true });
    fireEvent.keyDown(textarea, { key: "b", metaKey: true });
    fireEvent.keyDown(textarea, { key: ".", metaKey: true });

    expect(h.onSearchSessions).not.toHaveBeenCalled();
    expect(h.onNewSession).not.toHaveBeenCalled();
    expect(h.onToggleSidebar).not.toHaveBeenCalled();
    expect(h.onStopAgent).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: ",", metaKey: true });
    expect(h.onToggleSettings).toHaveBeenCalledTimes(1);

    terminal.remove();
  });

  it("does nothing behind a modal dialog, Cmd+, included", () => {
    const h = handlers();
    renderHook(() => useAppShortcuts(h));
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);

    for (const key of ["n", "k", "b", "[", "]", ".", ","]) fireEvent.keyDown(dialog, { key, metaKey: true });
    fireEvent.keyDown(dialog, { key: "i", metaKey: true, shiftKey: true });

    dialog.remove();
    for (const [name, handler] of Object.entries(h)) {
      if (typeof handler === "function") expect(handler, name).not.toHaveBeenCalled();
    }
  });

  it("dispatches core macOS shortcuts and Escape to leave Settings", () => {
    const handlers = {
      onNewSession: vi.fn(),
      onSearchSessions: vi.fn(),
      onToggleSidebar: vi.fn(),
      onToggleSettings: vi.fn(),
      onCloseSettings: vi.fn(),
      isSettingsOpen: false,
      onBack: vi.fn(),
      onForward: vi.fn(),
      onStopAgent: vi.fn(),
      onToggleInspector: vi.fn(),
    };

    const { rerender } = renderHook((props) => useAppShortcuts(props), { initialProps: handlers });

    fireEvent.keyDown(window, { key: "n", metaKey: true });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    fireEvent.keyDown(window, { key: "[", metaKey: true });
    fireEvent.keyDown(window, { key: "]", metaKey: true });
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    fireEvent.keyDown(window, { key: "i", metaKey: true, shiftKey: true });

    expect(handlers.onNewSession).toHaveBeenCalledTimes(1);
    expect(handlers.onSearchSessions).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleSettings).toHaveBeenCalledTimes(1);
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
    expect(handlers.onForward).toHaveBeenCalledTimes(1);
    expect(handlers.onStopAgent).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleInspector).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(handlers.onCloseSettings).not.toHaveBeenCalled();

    rerender({ ...handlers, isSettingsOpen: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(handlers.onCloseSettings).toHaveBeenCalledTimes(1);

    // Shell shortcuts must not silently mutate the hidden shell while Settings is open.
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    fireEvent.keyDown(window, { key: "[", metaKey: true });
    fireEvent.keyDown(window, { key: "]", metaKey: true });
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    fireEvent.keyDown(window, { key: "i", metaKey: true, shiftKey: true });

    expect(handlers.onNewSession).toHaveBeenCalledTimes(1);
    expect(handlers.onSearchSessions).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
    expect(handlers.onForward).toHaveBeenCalledTimes(1);
    expect(handlers.onStopAgent).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleInspector).toHaveBeenCalledTimes(1);

    // Cmd+, still toggles Settings closed while open.
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(handlers.onToggleSettings).toHaveBeenCalledTimes(2);
  });
});
