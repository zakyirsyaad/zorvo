import { useRef, useState } from 'react';
import type { WorkspaceTerminals } from './useWorkspaceTerminals';

export interface TerminalDrawerState {
  /** The folder whose shell is starting right now, when it is the one the top bar names. */
  startingFor: string | null;
  /**
   * Starts a shell in a folder unless one is already starting there. Resolves to
   * the new tab's id, or null when none was started (a start is in flight, or
   * opening failed and the user was told).
   */
  startShell: (folderPath: string) => Promise<string | null>;
  /** Starts the folder's first shell when it has none; for the moment the Terminal tab shows. */
  ensureShell: (folderPath: string) => void;
}

/**
 * The shells behind the inspector's Terminal tab. Showing the tab on a folder
 * without a shell starts one. That happens in the click handler and not in an
 * effect, because StrictMode runs effects twice; a folder whose shell is still
 * starting gets no second one, however the start was asked for.
 */
export function useTerminalDrawer(
  folderPath: string | undefined,
  terminals: Pick<WorkspaceTerminals, 'tabsFor' | 'open'>,
): TerminalDrawerState {
  const [starting, setStarting] = useState<readonly string[]>([]);
  // The state lags a click; this is what the next call sees. A second call for the same
  // folder shares the start already under way instead of getting null and doing nothing:
  // showing the Terminal tab starts a shell, and Run then asks for that same shell.
  const inFlight = useRef<Map<string, Promise<string | null>>>(new Map());

  const startShell = (folder: string): Promise<string | null> => {
    const running = inFlight.current.get(folder);
    if (running) return running;
    setStarting((current) => (current.includes(folder) ? current : [...current, folder]));
    // A failed open is a null id, never a rejection: callers only show that nothing started.
    const start = terminals.open(folder).catch(() => null);
    inFlight.current.set(folder, start);
    void start.then(() => {
      setStarting((current) => current.filter((candidate) => candidate !== folder));
      // One tick later, so a caller arriving as this settles still shares it.
      setTimeout(() => {
        if (inFlight.current.get(folder) === start) inFlight.current.delete(folder);
      }, 0);
    });
    return start;
  };

  const ensureShell = (folder: string) => {
    if (terminals.tabsFor(folder).length === 0) void startShell(folder);
  };

  return {
    startingFor: folderPath && starting.includes(folderPath) ? folderPath : null,
    startShell,
    ensureShell,
  };
}
