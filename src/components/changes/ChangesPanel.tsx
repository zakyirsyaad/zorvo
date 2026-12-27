import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Maximize2, RefreshCw, Undo2 } from "lucide-react";
import { formatLineCount, type DiffTargets, type FileStat } from "../../lib/diff-stats";
import { CHANGES_NOT_READ, NO_COMMIT, commitBlockedReason, commitPathsOf, stillChanged, type ChangeKind, type CommitDraft, type CommitEnd, type CommitState, type FileChange } from "../../lib/git-changes";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { FileDiff } from "./FileDiff";
import { LineCounts } from "./LineCounts";
import { ReviewCommentsBar } from "./ReviewCommentsBar";
import { DIFF_NOT_LOADED, useFileReviews } from "../../hooks/useFileReviews";
import type { ReviewComments } from "../../hooks/useReviewComments";
import type { AddReview } from "../../hooks/useReviewWiring";
import { PullRequestList } from "./PullRequestList";
import type { PullRequestSummary } from "../../hooks/useRepoPullRequests";

export interface ChangesPanelProps {
  /** The folder the session works in; its whole repository's changes are listed. */
  rootPath: string;
  rootName: string;
  /** null while the first list is read. */
  changes: FileChange[] | null;
  /** There is no list because the read failed; the notice that came with it says why. */
  changesFailed?: boolean;
  /** Goes up with every list read; open diffs read again then. */
  version: number;
  onReload: () => void;
  /** Where each folder's commit message, unticked files and running commit are kept while this panel is not on screen. */
  drafts?: Map<string, CommitDraft>;
  /** The user's pull requests in this repository, newest first; none shown when null (gh missing, not on GitHub). */
  pullRequests?: PullRequestSummary[] | null;
  onOpenPullRequest?: (url: string) => void;
  /** Why the pull requests cannot be read: the GitHub CLI is missing, or the user is not connected. */
  githubProblem?: "not-installed" | "signed-out";
  /** Opens the GitHub section of Settings, where the user fixes `githubProblem`. */
  onOpenGithubSettings?: () => void;
  /** Lines added and removed against HEAD; **Open the diff** shows when there are any. */
  diffStats?: { added: number; removed: number };
  onOpenDiff?: () => void;
  /** Each file's counts against HEAD, shown on its card. */
  stats?: readonly FileStat[];
  /** The comments of the session on screen; lines take comments only with them, as in the full review. */
  review?: ReviewComments;
  /** Puts this session's comments in the message. */
  addReview?: AddReview;
  /** The repository's root and the folder's prefix, read by the inspector; a comment's path is worded from them. */
  targets?: DiffTargets;
  /** The last read of `targets` failed. */
  targetsFailed?: boolean;
  /** The last read of `stats` failed, so comments cannot be checked or added. */
  statsFailed?: boolean;
}

/** The Changes tab lists what Commit would take, so its comments are always on the diff against HEAD. */
const TARGET = "head";
const ONLY_HEAD = [TARGET] as const;
/** Until the inspector has read them: no root, so Add waits. */
const NO_TARGETS: DiffTargets = { base: null, root: "", prefix: "" };
const noop = () => {};

const KIND_LABEL: Record<ChangeKind, { letter: string; name: string; style: string }> = {
  modified: { letter: "M", name: "Modified", style: "text-fg-muted" },
  added: { letter: "A", name: "Added", style: "text-status-running" },
  untracked: { letter: "U", name: "Untracked", style: "text-status-running" },
  deleted: { letter: "D", name: "Deleted", style: "text-danger" },
  renamed: { letter: "R", name: "Renamed", style: "text-fg-secondary" },
  conflicted: { letter: "!", name: "Conflicted", style: "text-danger" },
};

/** How long Discard/Delete waits for its confirming second click. */
const CONFIRM_DISCARD_MS = 4000;

type DiscardNotice = { tone: "status" | "alert"; text: string };

/**
 * Discards one file's uncommitted changes (or deletes an untracked/added file)
 * in two clicks, matching Rewind's confirm-then-act pattern.
 */
function DiscardFileButton({
  change,
  disabled,
  onDiscard,
}: {
  change: FileChange;
  disabled: boolean;
  onDiscard: () => void;
}) {
  const [isConfirming, setIsConfirming] = useState(false);

  useEffect(() => {
    if (!isConfirming) return;
    const timer = setTimeout(() => setIsConfirming(false), CONFIRM_DISCARD_MS);
    return () => clearTimeout(timer);
  }, [isConfirming]);

  if (commitBlockedReason(change)) return null;

  const isRemoval = change.kind === "untracked" || change.kind === "added";
  const idleLabel = isRemoval ? `Delete ${change.path}` : `Discard changes to ${change.path}`;
  const confirmWord = isRemoval ? "Delete?" : "Discard?";
  const confirmLabel = isRemoval ? `Confirm delete ${change.path}` : `Confirm discard ${change.path}`;
  const confirmTitle = isRemoval
    ? `Permanently delete ${change.path}`
    : `Discard uncommitted changes to ${change.path}`;

  // One button for both steps, so keyboard focus stays on it when it asks to confirm and after.
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={isConfirming ? confirmLabel : idleLabel}
      title={isConfirming ? confirmTitle : idleLabel}
      onClick={() => {
        if (!isConfirming) {
          setIsConfirming(true);
          return;
        }
        setIsConfirming(false);
        onDiscard();
      }}
      onKeyDown={(e) => {
        if (isConfirming && e.key === "Escape") {
          e.stopPropagation();
          setIsConfirming(false);
        }
      }}
      className={
        isConfirming
          ? "relative z-10 shrink-0 cursor-pointer rounded-sm bg-danger-surface px-1.5 py-0.5 text-micro font-medium text-danger focus-ring disabled:cursor-not-allowed disabled:opacity-40"
          : "relative z-10 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-danger focus-ring disabled:cursor-not-allowed disabled:opacity-40"
      }
    >
      {isConfirming ? confirmWord : <Undo2 size={12} aria-hidden="true" />}
    </button>
  );
}

function ChangeCard({ change, stat, commentCount, isChecked, isOpen, isDiscardDisabled, onCheck, onOpen, onDiscard, children }: {
  change: FileChange;
  /** The file's counts against HEAD, once read. */
  stat: FileStat | undefined;
  /** How many of the session's comments are on this file. */
  commentCount: number;
  isChecked: boolean;
  isOpen: boolean;
  isDiscardDisabled: boolean;
  onCheck: (isChecked: boolean) => void;
  onOpen: () => void;
  onDiscard: () => void;
  /** The file's diff, while it is open. */
  children?: ReactNode;
}) {
  const kind = KIND_LABEL[change.kind];
  const blockedReason = commitBlockedReason(change);
  const reasonId = useId();
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <li className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface-2">
      {/* The opener's hit area covers the whole row, so the counts and the chevron at its end toggle the card too. */}
      <div className={`relative flex items-center gap-2 px-2.5 py-2 ${isOpen ? "border-b border-border" : ""}`}>
        <input
          type="checkbox"
          checked={isChecked && !blockedReason}
          disabled={blockedReason !== null}
          onChange={(e) => onCheck(e.target.checked)}
          aria-label={`Include ${change.path} in the commit`}
          aria-describedby={blockedReason ? reasonId : undefined}
          className="relative z-10 size-3.5 shrink-0 accent-primary focus-ring disabled:cursor-not-allowed disabled:opacity-40"
        />
        <button
          type="button"
          onClick={onOpen}
          aria-expanded={isOpen}
          title={change.oldPath ? `${change.oldPath} → ${change.path}` : change.path}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-ring after:absolute after:inset-0 after:content-['']"
        >
          {/* The kind leads, as drawn; its color still tells added from deleted at a glance. */}
          <span title={kind.name} aria-label={kind.name} className={`w-2.5 shrink-0 text-center font-mono text-caption ${kind.style}`}>
            {kind.letter}
          </span>
          <span className={`min-w-0 flex-1 truncate font-mono text-caption ${isOpen ? "text-fg" : "text-fg-secondary"}`}>{change.path}</span>
        </button>
        {commentCount > 0 && (
          <span className="shrink-0 text-caption text-fg-muted">
            {commentCount} {commentCount === 1 ? "comment" : "comments"}
          </span>
        )}
        {stat && !stat.isBinary && <LineCounts added={stat.added} removed={stat.removed} />}
        <DiscardFileButton change={change} disabled={isDiscardDisabled} onDiscard={onDiscard} />
        <Chevron size={12} aria-hidden="true" className="shrink-0 text-fg-muted" />
      </div>
      {blockedReason && (
        <p id={reasonId} className={`px-2.5 text-caption text-fg-muted ${isOpen ? "border-b border-border py-2" : "pb-2"}`}>
          {blockedReason}
        </p>
      )}
      {/* A long line scrolls here, never widening the inspector. */}
      {isOpen && <div className="overflow-x-auto">{children}</div>}
    </li>
  );
}

/**
 * What changed in a session's repository since the last commit: each file's
 * diff, committing a chosen set of files, and discarding single-file changes.
 */
export function ChangesPanel({
  rootPath,
  rootName,
  changes,
  changesFailed = false,
  version,
  onReload,
  drafts,
  pullRequests,
  onOpenPullRequest,
  githubProblem,
  onOpenGithubSettings,
  diffStats,
  onOpenDiff,
  stats,
  review,
  addReview,
  targets = NO_TARGETS,
  targetsFailed = false,
  statsFailed = false,
}: ChangesPanelProps) {
  // Files left out of the commit; any new change is included by default.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => drafts?.get(rootPath)?.excluded ?? new Set());
  const [fileFilter, setFileFilter] = useState("");
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [message, setMessage] = useState(() => drafts?.get(rootPath)?.message ?? "");
  const [commit, setCommit] = useState<CommitState>(() => drafts?.get(rootPath)?.commit ?? NO_COMMIT);
  const [lastChanges, setLastChanges] = useState<FileChange[] | null>(null);
  if (lastChanges !== changes) {
    setLastChanges(changes);
    // A commit hook can put the files it leaves out aside for a moment: a list read meanwhile does not count.
    if (commit.status !== "committing") setExcluded(stillChanged(excluded, changes));
  }
  useEffect(() => {
    // How a commit ended is said once: a panel opened later starts without it.
    drafts?.set(rootPath, { message, excluded, commit: commit.status === "committing" ? commit : NO_COMMIT });
  }, [drafts, rootPath, message, excluded, commit]);
  // A commit can outlive the panel that began it, so the panel on screen when it ends says how it went.
  useEffect(() => {
    if (commit.status !== "committing") return;
    let isGone = false;
    void commit.ended.then((end) => {
      if (isGone) return;
      setCommit(end);
      if (end.status !== "done") return;
      setMessage("");
      setOpenPath(null);
    });
    return () => {
      isGone = true;
    };
  }, [commit]);
  const [discardingPath, setDiscardingPath] = useState<string | null>(null);
  const [discardNotice, setDiscardNotice] = useState<DiscardNotice | null>(null);

  const messageId = useId();
  const hiddenNoteId = useId();
  const statOf = useMemo(() => new Map((stats ?? []).map((stat) => [stat.path, stat])), [stats]);
  const panel = useRef<HTMLElement>(null);
  const focusPanel = () => panel.current?.focus({ preventScroll: true });
  const { checked, reads, adder, fileReviewFor } = useFileReviews({
    rootPath,
    review,
    addReview,
    target: TARGET,
    targets,
    stats: stats ?? null,
    refreshes: version,
    blockedReason: targetsFailed || statsFailed ? DIFF_NOT_LOADED : undefined,
    onFocusLost: focusPanel,
  });
  // Another target's comments belong to the full review, which can show that target.
  const onHead = useMemo(() => checked.filter(({ comment }) => comment.target === TARGET), [checked]);
  const list = changes ?? [];
  const isChosen = (change: FileChange) => !excluded.has(change.path) && commitBlockedReason(change) === null;
  const chosen = list.filter(isChosen);
  const query = fileFilter.trim().toLowerCase();
  const shown = list.filter((change) => change.path.toLowerCase().includes(query));
  const shownCommittable = shown.filter((change) => commitBlockedReason(change) === null);
  const shownChosenCount = shownCommittable.filter(isChosen).length;
  const isEveryShownChosen = shownCommittable.length > 0 && shownChosenCount === shownCommittable.length;
  const hiddenChosenCount = chosen.length - shownChosenCount;
  const isBusy = commit.status === "committing" || discardingPath !== null;
  const canCommit = chosen.length > 0 && message.trim() !== "" && !isBusy;

  const setIncluded = (path: string, isIncluded: boolean) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (isIncluded) next.delete(path);
      else next.add(path);
      return next;
    });

  /** Ticks or unticks the files the filter shows; the ones it hides stay as they are. */
  const setShownIncluded = (isIncluded: boolean) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const { path } of shownCommittable) {
        if (isIncluded) next.delete(path);
        else next.add(path);
      }
      return next;
    });

  const handleCommit = () => {
    if (!canCommit) return;
    setDiscardNotice(null);
    const ended = invoke<string>("commit_session_changes", {
      path: rootPath,
      files: commitPathsOf(chosen),
      message: message.trim(),
    }).then(
      (hash): CommitEnd => ({ status: "done", hash }),
      (error): CommitEnd => ({ status: "failed", error: String(error) }),
    );
    setCommit({ status: "committing", ended });
    void ended.then((end) => {
      // Kept for the next panel when none is on screen; one that is writes over it.
      const draft = drafts?.get(rootPath);
      if (draft) drafts?.set(rootPath, { ...draft, message: end.status === "done" ? "" : draft.message, commit: end });
      onReload();
    });
  };

  const handleDiscard = async (change: FileChange) => {
    if (isBusy) return;
    setCommit({ status: "idle" });
    setDiscardNotice(null);
    setDiscardingPath(change.path);
    try {
      await invoke<void>("discard_session_change", { path: rootPath, file: change.path });
      if (openPath === change.path) setOpenPath(null);
      setExcluded((prev) => {
        if (!prev.has(change.path)) return prev;
        const next = new Set(prev);
        next.delete(change.path);
        return next;
      });
      const isRemoval = change.kind === "untracked" || change.kind === "added";
      setDiscardNotice({
        tone: "status",
        text: isRemoval ? `Deleted ${change.path}.` : `Discarded changes to ${change.path}.`,
      });
    } catch (error) {
      setDiscardNotice({ tone: "alert", text: String(error) });
    } finally {
      setDiscardingPath(null);
    }
    onReload();
  };

  return (
    <aside
      ref={panel}
      aria-label="Changes panel"
      tabIndex={review ? -1 : undefined}
      className={`flex h-full min-h-0 flex-1 flex-col text-ui text-fg-secondary select-none${review ? " focus-ring-inset" : ""}`}
    >
      {pullRequests && onOpenPullRequest && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto">
          <PullRequestList pullRequests={pullRequests} onOpen={onOpenPullRequest} />
        </div>
      )}
      {!pullRequests && githubProblem && onOpenGithubSettings && (
        <section aria-label="Pull requests" className="border-b border-border px-3 py-2">
          <p className="text-caption text-fg-subtle">
            {githubProblem === "not-installed"
              ? "Pull requests need the GitHub CLI, which is not installed."
              : "Pull requests need you to be connected to GitHub."}
          </p>
          <Button variant="ghost" onClick={onOpenGithubSettings} size="sm" className="mt-1">
            Open GitHub settings
          </Button>
        </section>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
        <div className="flex items-center gap-2">
          <p className={changes !== null && list.length > 0 ? "font-semibold text-fg" : "text-fg-subtle"}>
            {changes === null
              ? changesFailed
                ? CHANGES_NOT_READ
                : "Reading the changes…"
              : list.length === 0
                ? "No uncommitted changes."
                : `${list.length} ${list.length === 1 ? "file" : "files"} changed`}
          </p>
          {changes === null && changesFailed && (
            <Button size="row" onClick={onReload}>
              Try again
            </Button>
          )}
          {diffStats && <LineCounts added={diffStats.added} removed={diffStats.removed} />}
          <span className="flex-1" />
          {diffStats && (diffStats.added > 0 || diffStats.removed > 0) && onOpenDiff && (
            <Button
              variant="ghost"
              size="row"
              aria-label={`${formatLineCount(diffStats.added)} lines added, ${formatLineCount(diffStats.removed)} removed. Open the diff`}
              icon={<Maximize2 size={12} aria-hidden="true" />}
              onClick={onOpenDiff}
            >
              Open the diff
            </Button>
          )}
          <IconButton label="Refresh changes" size="row" onClick={onReload}>
            <RefreshCw size={14} />
          </IconButton>
        </div>
        {(list.length > 1 || fileFilter !== "") && (
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-fg-muted hover:text-fg">
              <input
                type="checkbox"
                checked={isEveryShownChosen}
                disabled={shownCommittable.length === 0}
                onChange={() => setShownIncluded(!isEveryShownChosen)}
                className="focus-ring accent-fg"
              />
              <span>{isEveryShownChosen ? "Deselect all" : "Select all"}</span>
            </label>
            {(list.length > 3 || fileFilter !== "") && (
              <input
                type="search"
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && fileFilter) {
                    e.preventDefault();
                    setFileFilter("");
                  }
                }}
                aria-label="Filter changed files"
                placeholder="Filter files…"
                className="h-6.5 w-36 rounded-md border border-border bg-ground px-2 text-caption text-fg placeholder-fg-subtle focus-ring"
              />
            )}
          </div>
        )}
        <ul aria-label={`Changes in ${rootName}`} className="flex flex-col gap-2.5">
          {shown.map((change) => {
            const fileReview = fileReviewFor(change.path);
            return (
            <ChangeCard
              key={change.path}
              change={change}
              stat={statOf.get(change.path)}
              commentCount={fileReview?.checked.length ?? 0}
              isChecked={!excluded.has(change.path)}
              isOpen={openPath === change.path}
              isDiscardDisabled={isBusy}
              onCheck={(isChecked) => setIncluded(change.path, isChecked)}
              onOpen={() => setOpenPath((current) => (current === change.path ? null : change.path))}
              onDiscard={() => void handleDiscard(change)}
            >
              <FileDiff
                rootPath={rootPath}
                change={change}
                version={version}
                target={TARGET}
                density="card"
                review={fileReview}
                takesComments={!change.path.endsWith("/")}
              />
            </ChangeCard>
            );
          })}
        </ul>
        {/* At the bottom of the scroll area, as drawn: it rides under the last card. */}
        {review && (
          <ReviewCommentsBar
            variant="card"
            review={review}
            adder={adder}
            checked={onHead}
            target={TARGET}
            targets={targets}
            options={ONLY_HEAD}
            reads={reads}
            listed={stats ?? null}
            onTargetChange={noop}
            onFocusLost={focusPanel}
          />
        )}
      </div>

      {list.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border px-3.5 pt-3 pb-3.5">
          <label htmlFor={messageId} className="sr-only">
            Commit message
          </label>
          <textarea
            id={messageId}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canCommit) {
                e.preventDefault();
                handleCommit();
              }
            }}
            rows={2}
            placeholder="Commit message"
            className="w-full resize-none rounded-lg border border-border-strong bg-ground px-2.5 py-2 text-ui text-fg placeholder-fg-subtle focus-ring"
          />
          {hiddenChosenCount > 0 && (
            <p id={hiddenNoteId} className="text-caption text-fg-muted">
              {`Includes ${hiddenChosenCount} ${hiddenChosenCount === 1 ? "file" : "files"} hidden by the filter.`}
            </p>
          )}
          <Button
            variant="primary"
            onClick={handleCommit}
            disabled={!canCommit}
            aria-describedby={hiddenChosenCount > 0 ? hiddenNoteId : undefined}
            className="w-full"
          >
            {commit.status === "committing"
              ? "Committing…"
              : `Commit ${chosen.length} file${chosen.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      )}
      {commit.status === "done" && (
        <p role="status" className="border-t border-border px-4 py-1.5 text-caption text-status-running">
          Committed {commit.hash}.
        </p>
      )}
      {commit.status === "failed" && (
        <p role="alert" className="border-t border-border px-4 py-1.5 text-caption text-danger">
          {commit.error}
        </p>
      )}
      {discardNotice && (
        <p
          role={discardNotice.tone}
          className={`border-t border-border px-4 py-1.5 text-caption ${discardNotice.tone === "status" ? "text-status-running" : "text-danger"}`}
        >
          {discardNotice.text}
        </p>
      )}
    </aside>
  );
}
