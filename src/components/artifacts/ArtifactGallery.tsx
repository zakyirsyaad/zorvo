import { useState, type ReactNode } from "react";
import { PanelLeft, Search } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { ToastStack } from "../ui/Toast";
import { TOP_BAR_TRAFFIC_LIGHT_INSET_PX } from "../TopBar";
import { AgentTile } from "../ui/AgentTile";
import { filterGallery, newestVersion, rowTitle, type GalleryRow } from "../../lib/artifacts";
import { canvasCountLabel } from "../../lib/canvas";
import { formatRelativeTime } from "../../lib/relative-time";
import { ArtifactMark, designSystemDetail } from "./ArtifactsPanel";
import { CanvasMenu } from "./CanvasMenu";

export interface ArtifactGalleryProps {
  /** Every session's artifacts, the most recently changed first. */
  rows: readonly GalleryRow[];
  /** Selects the session and shows the artifact in its Artifacts tab. */
  onOpen: (sessionId: string, artifactId: string) => void;
  /** Selects the session and shows the canvas in its Artifacts tab. */
  onOpenCanvas?: (sessionId: string, key: string) => void;
  /** Opens a design system of a session in its Artifacts tab. */
  onOpenDesignSystem?: (sessionId: string, key: string) => void;
  /**
   * Brings the sidebar back; given only while it is hidden. The top bar, which has this button for
   * every other view, is not drawn under the gallery, so without it there would be no way back.
   */
  onShowSidebar?: () => void;
  /** The app's notice, drawn here because the chat that usually shows it is hidden under the gallery. */
  notice?: ReactNode;
  /** Says why a canvas could not be removed. */
  onError?: (message: string) => void;
  /** Whether a half-written comment waits on a session's canvas, which Remove would delete. */
  isWritingOn?: (sessionId: string, key: string) => boolean;
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_minmax(0,200px)_96px] items-center gap-4";
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

function countLine(rows: readonly GalleryRow[]): string {
  const canvases = rows.filter((row) => row.kind === "canvas").length;
  const systems = rows.filter((row) => row.kind === "design-system").length;
  const pages = plural(rows.length - canvases - systems, "page");
  const sessions = plural(new Set(rows.map((row) => row.sessionId)).size, "session");
  const others = [...(canvases > 0 ? [plural(canvases, "canvas", "canvases")] : []), ...(systems > 0 ? [plural(systems, "design system")] : [])];
  return others.length === 0 ? `${pages} in ${sessions}` : `${[pages, ...others].join(" and ")} in ${sessions}`;
}

/** Every page every session's agent showed, in the chat's place: find one again by its title. */
function rowKey(row: GalleryRow): string {
  if (row.kind === "design-system") return row.system.key;
  return row.kind === "canvas" ? row.canvas.key : row.artifact.id;
}

function rowDetail(row: GalleryRow): string {
  if (row.kind === "design-system") return designSystemDetail(row.system);
  return row.kind === "canvas" ? canvasCountLabel(row.canvas.artboards) : `Version ${newestVersion(row.artifact)}`;
}

export function ArtifactGallery({ rows, onOpen, onOpenCanvas, onOpenDesignSystem, onShowSidebar, notice, onError = () => undefined, isWritingOn }: ArtifactGalleryProps) {
  const [query, setQuery] = useState("");
  const shown = filterGallery(rows, query);

  return (
    <section aria-label="Artifact gallery" className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-panel border border-border bg-sheet text-ui text-fg">
      <header
        data-tauri-drag-region
        // With the sidebar hidden the window's own buttons float over this header's left end, as over the top bar's.
        style={onShowSidebar ? { paddingLeft: TOP_BAR_TRAFFIC_LIGHT_INSET_PX } : undefined}
        className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4.5"
      >
        {onShowSidebar && (
          <IconButton label="Show sidebar" tone="secondary" onClick={onShowSidebar}>
            <PanelLeft size={14} />
          </IconButton>
        )}
        <h2 className="text-ui font-semibold text-fg">Artifacts</h2>
        <span className="text-ui-sm text-fg-subtle">{countLine(rows)}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto flex max-w-[880px] flex-col gap-3.5">
          <label className="flex h-8.5 items-center gap-2 rounded-lg border border-border-strong bg-ground px-2.5 text-fg-muted focus-within:border-fg-muted">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search artifacts"
              placeholder="Search artifacts"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-subtle"
            />
          </label>
          {shown.length === 0 ? (
            <p className="px-3 text-ui text-fg-muted">No artifacts match.</p>
          ) : (
            <>
              <div aria-hidden="true" className={`${COLUMNS} mr-7.5 px-3 text-caption text-fg-subtle`}>
                <span>Page and session</span>
                <span>Agent</span>
                <span className="text-right">Updated</span>
              </div>
              <ul aria-label="Artifacts" className="-mt-2 flex flex-col gap-0.5">
                {shown.map((row) => (
                  <li key={`${row.sessionId}/${rowKey(row)}`} className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`${rowTitle(row)}, in ${row.sessionName}`}
                      onClick={() =>
                        row.kind === "design-system"
                          ? onOpenDesignSystem?.(row.sessionId, row.system.key)
                          : row.kind === "canvas"
                            ? onOpenCanvas?.(row.sessionId, row.canvas.key)
                            : onOpen(row.sessionId, row.artifact.id)
                      }
                      className={`${COLUMNS} focus-ring min-w-0 flex-1 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-surface-hover`}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <ArtifactMark kind={row.kind} />
                        <span className="flex min-w-0 flex-col">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-medium text-fg">{rowTitle(row)}</span>
                            {row.isArchived && <span className="shrink-0 rounded bg-chip px-1.5 text-caption text-fg-muted">Archived</span>}
                          </span>
                          <span className="truncate text-caption text-fg-subtle">
                            {`${row.sessionName} · ${rowDetail(row)}`}
                          </span>
                        </span>
                      </span>
                      <span className="flex min-w-0 items-center gap-2 text-ui-sm text-fg-secondary">
                        <AgentTile profileId={row.profileId} name={row.agentName} size={16} />
                        <span className="truncate">{row.agentName}</span>
                      </span>
                      <span className="text-right text-ui-sm text-fg-subtle">{formatRelativeTime(row.at)}</span>
                    </button>
                    {/* Pages keep the menu's place, so every row's columns line up. */}
                    {row.kind === "canvas" ? (
                      <CanvasMenu sessionId={row.sessionId} canvasKey={row.canvas.key} title={row.canvas.title} commentCount={row.commentCount + (isWritingOn?.(row.sessionId, row.canvas.key) ? 1 : 0)} onError={onError} />
                    ) : (
                      <span aria-hidden="true" className="size-6.5 shrink-0" />
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="mt-2 px-3 text-ui-sm text-fg-subtle">Pages stay on this Mac. Deleting a session deletes its pages.</p>
        </div>
      </div>
      {notice && <ToastStack>{notice}</ToastStack>}
    </section>
  );
}
