import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderHook } from "@testing-library/react";
import { useAppShortcuts } from "../hooks/useAppShortcuts";

describe("useAppShortcuts", () => {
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
