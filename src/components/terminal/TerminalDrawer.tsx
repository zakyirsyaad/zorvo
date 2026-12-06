import { useEffect, useRef, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { TerminalView, type TerminalViewHandle } from "../TerminalView";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { tabLabel } from "../../lib/terminal-labels";
import { TERMINAL_FOCUS, type TerminalFocusDetail } from "../../lib/terminal-run";
import type { WorkspaceTerminals, WorkspaceTerminalTab } from "../../hooks/useWorkspaceTerminals";

export interface TerminalDrawerProps {
  folderPath: string;
  folderName: string;
  terminals: WorkspaceTerminals;
  /** The folder whose first shell is starting, if any: the drawer says so and focuses that shell once it is there. */
  startingFor: string | null;
  /** Starts a shell through the caller's guard against a second start in the same folder. */
  onStartShell: (folderPath: string) => Promise<string | null>;
  /** Shows a Hide terminal button; inside the inspector the inspector closes it. */
  onHide?: () => void;
  /** Whether the tab holding this drawer is the one on screen; coming back to it takes focus. */
  isShown?: boolean;
}

/**
 * The shells of one folder, filling the inspector's Terminal tab. The caller keys
 * nothing on the folder: switching sessions only changes `folderPath`.
 */
export function TerminalDrawer({
  folderPath,
  folderName,
  terminals,
  startingFor,
  onStartShell,
  onHide,
  isShown = true,
}: TerminalDrawerProps) {
  const tabs = terminals.tabsFor(folderPath);
  // Each shell's size as xterm last fit it, for the strip's readout: none until a fit.
  const [sizes, setSizes] = useState<Record<string, { cols: number; rows: number }>>({});
  const activeTab = terminals.activeTabFor(folderPath) ?? pickActive(tabs, undefined);
  // The tab whose view takes keyboard focus when it mounts: set by an action in
  // the drawer (opening it, New terminal, picking a tab, Start a new shell),
  // never by a session switch. The view reads it only on mount.
  const [focusTabId, setFocusTabId] = useState<string | null>(() => (terminals.activeTabFor(folderPath) ?? pickActive(tabs, undefined))?.id ?? null);
  // The folder whose first shell was starting when the drawer last looked: that
  // shell is not in the list yet, so its tab takes focus when it appears.
  const isStarting = startingFor === folderPath && tabs.length === 0;
  const [awaitingFirst, setAwaitingFirst] = useState<string | null>(null);
  if (isStarting && awaitingFirst !== folderPath) setAwaitingFirst(folderPath);
  const focusFirst = awaitingFirst === folderPath && activeTab !== undefined;
  // After a close, focus has nowhere to stay: it goes to the tab strip, or to New terminal.
  const [restoreFocus, setRestoreFocus] = useState(false);
  const viewRef = useRef<TerminalViewHandle>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A request for a tab this folder never shows is dropped after this long; Run's own tab may
  // simply not be rendered yet when the request arrives.
  const missingFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const emptyActionRef = useRef<HTMLButtonElement>(null);
  const folderRef = useRef(folderPath);
  useEffect(() => {
    folderRef.current = folderPath;
  }, [folderPath]);
  useEffect(() => {
    if (!focusTabId || activeTab?.id !== focusTabId) return;
    // Cleared now, so a later mount keeps its own choice; the focus lands once React has shown this tab.
    setFocusTabId(null);
    // Hidden behind another tab: showing it takes focus through `isShown` above.
    if (!isShown) return;
    if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      focusTimerRef.current = null;
      viewRef.current?.focus();
    }, 0);
  }, [focusTabId, activeTab?.id, isShown]);
  useEffect(
    () => () => {
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
      if (missingFocusTimerRef.current !== null) clearTimeout(missingFocusTimerRef.current);
    },
    [],
  );
  // Coming back to the tab (the drawer stays mounted while another one shows) takes focus again.
  const wasShownRef = useRef(isShown);
  const shownActiveId = activeTab?.id;
  useEffect(() => {
    const wasShown = wasShownRef.current;
    wasShownRef.current = isShown;
    if (isShown && !wasShown && shownActiveId) setFocusTabId(shownActiveId);
  }, [isShown, shownActiveId]);
  // A request for a tab this folder does not have (one from another folder) is not kept forever.
  useEffect(() => {
    if (!focusTabId || activeTab?.id === focusTabId) return;
    if (tabs.some((tab) => tab.id === focusTabId)) return;
    if (missingFocusTimerRef.current !== null) clearTimeout(missingFocusTimerRef.current);
    missingFocusTimerRef.current = setTimeout(() => {
      missingFocusTimerRef.current = null;
      setFocusTabId((current) => (current === focusTabId ? null : current));
    }, 1000);
  }, [focusTabId, activeTab?.id, tabs]);
  // Chat's Run and Show terminal ask for a tab's focus; it may be mounted already, or come back on screen.
  // The tab can also be one the drawer has not rendered yet (Run just opened it), so the id is not checked here.
  useEffect(() => {
    const onFocusRequest = (event: Event) => {
      const id = (event as CustomEvent<TerminalFocusDetail>).detail?.terminalId;
      if (id) setFocusTabId(id);
    };
    window.addEventListener(TERMINAL_FOCUS, onFocusRequest);
    return () => window.removeEventListener(TERMINAL_FOCUS, onFocusRequest);
  }, []);
  useEffect(() => {
    // Done once the tab is there, or when the start ended without one or you left the folder.
    if (awaitingFirst && (focusFirst || awaitingFirst !== folderPath || (!isStarting && tabs.length === 0))) {
      setAwaitingFirst(null);
    }
  }, [awaitingFirst, focusFirst, folderPath, isStarting, tabs.length]);
  useEffect(() => {
    if (!restoreFocus) return;
    const selected = tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    (selected ?? emptyActionRef.current)?.focus();
    setRestoreFocus(false);
  }, [restoreFocus]);

  const labelOf = (tab: WorkspaceTerminalTab) => tabLabel(tab.shell, tab.number);
  const activeSize = activeTab ? sizes[activeTab.id] : undefined;

  const resizeTab = (id: string, cols: number, rows: number) => {
    setSizes((current) => (current[id]?.cols === cols && current[id]?.rows === rows ? current : { ...current, [id]: { cols, rows } }));
    terminals.resize(id, cols, rows);
  };

  const select = (id: string) => {
    terminals.selectTab(folderPath, id);
    if (id === activeTab?.id) {
      // The view in front is already mounted: focus it now, and drop a focus a mount was about to make.
      if (focusTimerRef.current !== null) {
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      viewRef.current?.focus();
    } else {
      setFocusTabId(id);
    }
  };

  const closeTab = (id: string) => {
    terminals.close(id);
    // Ids never come back, so a closed shell's size would only sit in memory.
    setSizes((current) => {
      if (!(id in current)) return current;
      const { [id]: _closed, ...rest } = current;
      return rest;
    });
    const remaining = tabs.filter((tab) => tab.id !== id);
    const next = pickActive(remaining, undefined);
    if (id === activeTab?.id && next) setFocusTabId(next.id);
    else setRestoreFocus(true);
  };

  const openWith = async (open: (folderPath: string) => Promise<string | null>) => {
    const forFolder = folderPath;
    const id = await open(forFolder);
    if (!id) return;
    terminals.selectTab(forFolder, id);
    // Opened for a folder you have left since: it shows without taking focus.
    if (folderRef.current === forFolder) setFocusTabId(id);
  };

  // New terminal beside the tabs may be pressed twice in a row for two shells; the
  // folder's first shell, and a restart, go through the caller's guard.
  const addShell = () => openWith(terminals.open);
  const startShell = () => openWith(onStartShell);

  // As drawn, the drawer is the terminal's own dark in both themes while it holds shells. The empty and starting
  // states are not a terminal: they keep the theme's surface, so their text and button read in light mode.
  const hasTabs = tabs.length > 0;
  return (
    <section aria-label="Terminal" className={`flex min-h-0 flex-1 flex-col${hasTabs ? " bg-terminal-bg" : ""}`}>
      {(hasTabs || onHide) && (
        // The theme's focus ring turns dark in light mode, which would vanish on this strip: it takes the terminal's fixed grey.
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-terminal-surface bg-terminal-bg pr-2 pl-3 [--color-focus-ring:var(--color-terminal-fg-muted)]">
          <div ref={tabListRef} role="tablist" aria-label="Terminals" className="flex min-w-0 flex-initial items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => (
              <TabItem
                key={tab.id}
                label={labelOf(tab)}
                folderName={folderName}
                selected={tab.id === activeTab?.id}
                onSelect={() => select(tab.id)}
                onClose={() => closeTab(tab.id)}
              />
            ))}
          </div>
          {/* After the tablist, not in it: a tablist owns only tabs. */}
          {activeTab && (
            <IconButton label="New terminal" variant="terminal" size="sm" onClick={addShell}>
              <Plus size={12} aria-hidden />
            </IconButton>
          )}
          <span className="flex-1" />
          {activeSize && (
            <span className="shrink-0 text-caption tabular-nums text-terminal-fg-subtle">
              {activeSize.cols} × {activeSize.rows}
            </span>
          )}
          {onHide && (
            <IconButton label="Hide terminal" variant="terminal" size="sm" onClick={onHide}>
              <ChevronDown size={12} aria-hidden />
            </IconButton>
          )}
        </div>
      )}
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
        {activeTab ? (
          <>
            <TerminalView
              key={activeTab.id}
              ref={viewRef}
              sessionId={activeTab.id}
              output={terminals.output}
              isLive={activeTab.status === "live"}
              onInput={(data) => terminals.send(activeTab.id, data)}
              onResize={(cols, rows) => resizeTab(activeTab.id, cols, rows)}
              autoFocus={activeTab.id === focusTabId || focusFirst}
              label={`${labelOf(activeTab)} · ${folderName}`}
            />
            {activeTab.status === "exited" && (
              <div data-terminal-exited="" className="flex items-center gap-3 border-t border-border bg-sheet px-3 py-2 text-ui-sm text-fg-muted">
                <span>The shell exited.</span>
                <Button onClick={startShell}>Start a new shell</Button>
              </div>
            )}
          </>
        ) : isStarting ? (
          <div className="flex flex-1 items-center justify-center text-ui-sm text-fg-muted">
            <p role="status">Starting a shell…</p>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-ui-sm text-fg-muted">
            <p>No terminal in {folderName}.</p>
            <Button ref={emptyActionRef} onClick={startShell}>
              New terminal
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** The tab you picked for the folder, else its newest one. */
function pickActive(tabs: WorkspaceTerminalTab[], pickedId: string | undefined): WorkspaceTerminalTab | undefined {
  return tabs.find((tab) => tab.id === pickedId) ?? tabs.at(-1);
}

interface TabItemProps {
  label: string;
  /** Shown on the selected tab, in mono, as drawn; every tab of the strip is in this folder. */
  folderName: string;
  selected: boolean;
  onSelect: () => void;
  onClose: () => void;
}

function TabItem({ label, folderName, selected, onSelect, onClose }: TabItemProps) {
  return (
    <div className="flex shrink-0 items-center">
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        onClick={onSelect}
        className={`focus-ring flex h-6 items-center gap-1.5 rounded-md px-2.5 text-ui-sm ${
          selected ? "bg-terminal-surface text-terminal-fg-strong" : "text-terminal-fg-muted hover:text-terminal-fg-strong"
        }`}
      >
        {label}
        {/* Seen, not read: the folder is the same for every tab here, and the terminal's own name says it. */}
        {selected && (
          // terminal-fg-muted: -subtle is about 4.4:1 on the selected tab's fill, under 4.5 for 11px text.
          <span aria-hidden="true" className="font-mono text-caption text-terminal-fg-muted">
            {folderName}
          </span>
        )}
      </button>
      <IconButton label={`Close ${label}`} variant="terminal" size="xs" onClick={onClose}>
        <X size={12} aria-hidden />
      </IconButton>
    </div>
  );
}

