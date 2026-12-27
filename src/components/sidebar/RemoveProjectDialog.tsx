import { useEffect, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { Button } from "../ui/Button";

export interface PendingProjectRemoval {
  path: string;
  name: string;
  activeCount: number;
  pinnedCount: number;
  archivedCount: number;
  totalCount: number;
}

export interface RemoveProjectDialogProps {
  project: PendingProjectRemoval;
  /** Why the sessions cannot be deleted now, or null. */
  blockedReason?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirms permanently deleting a project's saved Zorvo sessions, transcripts, and clean worktrees
 * while reassuring the user that repository files on disk stay untouched.
 */
export function RemoveProjectDialog({
  project,
  blockedReason = null,
  onCancel,
  onConfirm,
}: RemoveProjectDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  const counts = [
    project.activeCount > 0 && `${project.activeCount} active`,
    project.pinnedCount > 0 && `${project.pinnedCount} pinned`,
    project.archivedCount > 0 && `${project.archivedCount} archived`,
  ].filter((item): item is string => Boolean(item));

  const deleteLabel = `Delete ${project.totalCount} ${project.totalCount === 1 ? "session" : "sessions"}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4 motion-safe:animate-appear"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-project-title"
        aria-describedby="remove-project-desc"
        tabIndex={-1}
        className="w-full max-w-md rounded-xl border border-border bg-surface-3 p-5 shadow-dialog outline-none motion-safe:animate-menu-in"
      >
        <h2 id="remove-project-title" className="text-body font-semibold text-fg text-balance">
          Remove {project.name} from Zorvo?
        </h2>
        <p id="remove-project-desc" className="mt-1.5 text-ui-sm text-fg-muted text-pretty">
          This permanently deletes Zorvo&apos;s saved sessions, transcripts, and worktrees for this project. A
          worktree with uncommitted changes is kept. Your repository files on disk stay untouched.
        </p>
        {counts.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {counts.map((label) => (
              <span
                key={label}
                className="rounded-md border border-border bg-chip px-2 py-0.5 text-caption tabular-nums text-fg-secondary"
              >
                {label}
              </span>
            ))}
          </div>
        )}
        <div role="status">
          {blockedReason && (
            <p id="remove-project-blocked" className="mt-3 text-ui-sm text-fg-secondary text-pretty">
              {blockedReason}
            </p>
          )}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={blockedReason !== null}
            aria-describedby={blockedReason ? "remove-project-blocked" : undefined}
            onClick={onConfirm}
          >
            {deleteLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
