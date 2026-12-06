import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  formatTerminalPayload,
  TERMINAL_FOCUS,
  TERMINAL_RUN,
  type TerminalFocusDetail,
  type TerminalRunDetail,
} from "../lib/terminal-run";
import type { WorkspaceTerminals } from "./useWorkspaceTerminals";

const NEW_SHELL_OUTPUT_WAIT_MS = 600;
const NEW_SHELL_PASTE_WAIT_MS = 1_500;
const PASTE_FALLBACK_NOTICE = "Copied command — paste it in the terminal to run.";

export interface UseTerminalRunHandlerInput {
  /** Active session's working directory (`session.cwd`), matching `TerminalDrawer`. */
  folderPath: string | undefined;
  terminals: WorkspaceTerminals;
  /** Opens the Inspector and switches to its Terminal tab. */
  openTerminalTab: () => void;
  /** Starts the folder's first shell through the caller's single-flight guard. */
  startFirstShell: (folderPath: string) => Promise<string | null>;
  onNotice: (message: string) => void;
}

/**
 * Listens for chat shell-block Run (`▷`) and Show terminal (`>_`) events in the main window.
 * Reuses the active live shell when idle at its prompt, or opens a fresh shell when none exists
 * or a foreground process is running.
 */
export function useTerminalRunHandler({
  folderPath,
  terminals,
  openTerminalTab,
  startFirstShell,
  onNotice,
}: UseTerminalRunHandlerInput): void {
  const latest = useRef({ folderPath, terminals, openTerminalTab, startFirstShell, onNotice });
  useEffect(() => {
    latest.current = { folderPath, terminals, openTerminalTab, startFirstShell, onNotice };
  }, [folderPath, terminals, openTerminalTab, startFirstShell, onNotice]);

  useEffect(() => {
    const onRun = (event: Event) => {
      const detail = (event as CustomEvent<TerminalRunDetail>).detail;
      if (!detail?.command) return;
      const { folderPath: folder, terminals: terms, openTerminalTab: showTab, startFirstShell: startFirst, onNotice: notify } =
        latest.current;
      if (!folder) return;

      void (async () => {
        showTab();
        const existingTabs = terms.tabsFor(folder);
        const active = terms.activeTabFor(folder);
        let terminalId: string | null = null;
        let isNewShell = false;

        if (active && active.status === "live") {
          const isBusy = await invoke<boolean>("workspace_terminal_is_busy", { id: active.id }).catch(() => true);
          if (!isBusy) terminalId = active.id;
        }

        if (!terminalId) {
          terminalId = existingTabs.length === 0 ? await startFirst(folder) : await terms.open(folder);
          isNewShell = true;
        } else {
          // A job may have started between the check and the send: a shell that is busy now gets a fresh one.
          const isBusyNow = await invoke<boolean>("workspace_terminal_is_busy", { id: terminalId }).catch(() => true);
          if (isBusyNow) {
            terminalId = await terms.open(folder);
            isNewShell = true;
          }
        }
        if (!terminalId) return;

        terms.selectTab(folder, terminalId);
        detail.onLaunched?.(terminalId);

        if (detail.execute) {
          if (isNewShell) await terms.waitForOutput(terminalId, NEW_SHELL_OUTPUT_WAIT_MS);
          terms.send(terminalId, formatTerminalPayload(detail.command, true));
          return;
        }

        const hasPaste =
          terms.hasBracketedPaste(terminalId) ||
          (isNewShell ? await terms.waitForBracketedPaste(terminalId, NEW_SHELL_PASTE_WAIT_MS) : false);
        if (hasPaste) {
          terms.send(terminalId, formatTerminalPayload(detail.command, false));
          return;
        }

        try {
          await navigator?.clipboard?.writeText(detail.command);
        } catch {
          // Best-effort copy; still notify the user.
        }
        notify(PASTE_FALLBACK_NOTICE);
      })();
    };

    const onFocus = (event: Event) => {
      const detail = (event as CustomEvent<TerminalFocusDetail>).detail;
      if (!detail?.terminalId) return;
      const { folderPath: folder, terminals: terms, openTerminalTab: showTab } = latest.current;
      if (!folder) return;
      showTab();
      if (terms.tabsFor(folder).some((tab) => tab.id === detail.terminalId)) {
        terms.selectTab(folder, detail.terminalId);
      }
    };

    window.addEventListener(TERMINAL_RUN, onRun);
    window.addEventListener(TERMINAL_FOCUS, onFocus);
    return () => {
      window.removeEventListener(TERMINAL_RUN, onRun);
      window.removeEventListener(TERMINAL_FOCUS, onFocus);
    };
  }, []);
}
