import type { ReactNode } from "react";
import { reloadWindow, type ReloadOptions } from "../lib/window-mode";
import { Button } from "./ui/Button";
import { ErrorBoundary } from "./ui/ErrorBoundary";

type OnReload = (options: ReloadOptions) => void;

function Problem({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center overflow-y-auto p-6 text-center">
      <div className="flex max-w-[400px] flex-col items-center gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">{title}</h1>
          <p className="text-ui text-fg-muted">{children}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">{actions}</div>
      </div>
    </div>
  );
}

/** In the whole window's place: its code did not load, or it threw where nothing smaller could catch it. */
export function WindowProblem({ isPopout = false, onReload = reloadWindow }: { isPopout?: boolean; onReload?: OnReload }) {
  return (
    <main className="flex h-screen w-screen bg-sheet">
      <Problem
        title="Zorvo could not draw this window"
        actions={
          <>
            <Button variant="primary" size="lg" onClick={() => onReload({ opensNewSession: false })}>
              Reload
            </Button>
            {/* The newest session opens on a reload: when that is what cannot be drawn, this is the way past it. */}
            {!isPopout && (
              <Button variant="outline" size="lg" onClick={() => onReload({ opensNewSession: true })}>
                Reload to a new session
              </Button>
            )}
          </>
        }
      >
        {isPopout
          ? "The session goes on in Zorvo's main window."
          : "What the agents write from now on is not saved. Reload to go on. Reloading ends the agents that are working now."}
      </Problem>
    </main>
  );
}

export function WindowBoundary({ children, ...problem }: { children: ReactNode; isPopout?: boolean; onReload?: OnReload }) {
  return <ErrorBoundary fallback={() => <WindowProblem {...problem} />}>{children}</ErrorBoundary>;
}

/** In the session's place, beside a sidebar that still works. */
export function SessionProblem() {
  return (
    <Problem
      title="Zorvo could not draw this session"
      actions={
        <Button variant="outline" size="lg" onClick={() => reloadWindow({ opensNewSession: false })}>
          Reload
        </Button>
      }
    >
      It is saved. Pick another session in the sidebar, or reload. Reloading ends the agents that are working now.
    </Problem>
  );
}
