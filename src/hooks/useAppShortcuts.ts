import { useEffect, useRef } from "react";

export interface AppShortcutHandlers {
  /** Disable shortcuts while onboarding blocks the main shell; a modal dialog on screen does so by itself. */
  disabled?: boolean;
  onNewSession: () => void;
  onSearchSessions: () => void;
  onToggleSidebar: () => void;
  onToggleSettings: () => void;
  onCloseSettings?: () => void;
  isSettingsOpen: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onStopAgent?: () => void;
  onToggleInspector?: () => void;
}

/**
 * macOS desktop keyboard shortcuts for the main Zorvo shell:
 * - Cmd+N: new session
 * - Cmd+K: search sessions
 * - Cmd+B: toggle sidebar
 * - Cmd+,: toggle settings (and Escape to close Settings when no dialog/menu is open)
 * - Cmd+[ / Cmd+]: back / forward in session history
 * - Cmd+.: stop active agent turn
 * - Cmd+Shift+I: toggle inspector
 */
export function useAppShortcuts(handlers: AppShortcutHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  }, [handlers]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const h = latest.current;
      if (h.disabled || event.defaultPrevented) return;

      if (event.key === "Escape" && h.isSettingsOpen && h.onCloseSettings) {
        const hasOpenPopup = Boolean(document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]'));
        if (!hasOpenPopup) {
          event.preventDefault();
          h.onCloseSettings();
        }
        return;
      }

      if (!event.metaKey || event.ctrlKey || event.altKey) return;
      // A modal holds the window: nothing behind it may move, nor Settings open or close under it.
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      const key = event.key.toLowerCase();
      // A terminal owns its keyboard: Cmd+K clears it, Cmd+N opens a shell tab, Cmd+. is typed at the prompt.
      const isInTerminal =
        event.target instanceof Element && event.target.closest("[data-terminal-view]") !== null;

      if (!event.shiftKey && key === ",") {
        event.preventDefault();
        h.onToggleSettings();
        return;
      }

      if (isInTerminal) return;

      // Shell shortcuts must not silently mutate the hidden workspace while Settings covers it.
      if (h.isSettingsOpen) return;

      if (!event.shiftKey && key === "n") {
        event.preventDefault();
        h.onNewSession();
      } else if (!event.shiftKey && key === "k") {
        event.preventDefault();
        h.onSearchSessions();
      } else if (!event.shiftKey && key === "b") {
        event.preventDefault();
        h.onToggleSidebar();
      } else if (!event.shiftKey && event.key === "[" && h.onBack) {
        event.preventDefault();
        h.onBack();
      } else if (!event.shiftKey && event.key === "]" && h.onForward) {
        event.preventDefault();
        h.onForward();
      } else if (!event.shiftKey && event.key === "." && h.onStopAgent) {
        event.preventDefault();
        h.onStopAgent();
      } else if (event.shiftKey && key === "i" && h.onToggleInspector) {
        event.preventDefault();
        h.onToggleInspector();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
