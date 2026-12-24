/** Shown in place of a list of changes that git could not give. */
export const CHANGES_NOT_READ = 'The changes could not be read.';

/** How a file differs from the last commit, as the backend's `ChangeKind`. */
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

/** How a commit ended. */
export type CommitEnd = { status: 'done'; hash: string } | { status: 'failed'; error: string };

/** A folder's commit; `ended` never rejects. */
export type CommitState = { status: 'idle' } | { status: 'committing'; ended: Promise<CommitEnd> } | CommitEnd;

export const NO_COMMIT: CommitState = { status: 'idle' };

/** What the user has prepared for the next commit in one folder. */
export interface CommitDraft {
  message: string;
  /** Paths left out of the commit. */
  excluded: ReadonlySet<string>;
  /** The commit under way, or one that ended with no panel on screen to say so. */
  commit: CommitState;
}

/** One uncommitted change; paths are relative to the repository's root. */
export interface FileChange {
  path: string;
  /** Where a renamed file came from. */
  oldPath: string | null;
  kind: ChangeKind;
}

/** Why a listed change cannot be part of a commit from here, or null when it can. */
export function commitBlockedReason(change: FileChange): string | null {
  // git lists a repository inside this one as its folder, never as its files.
  if (change.path.endsWith('/')) return 'This is another git repository. Commit its files there.';
  return change.kind === 'conflicted' ? 'Resolve the merge conflict before you commit this file.' : null;
}

/**
 * The unticked paths that are still changed. One that was committed or discarded meanwhile is ticked
 * when it changes again, like any new change. An unread list (null) says nothing about them.
 */
export function stillChanged(excluded: ReadonlySet<string>, changes: readonly FileChange[] | null): ReadonlySet<string> {
  if (changes === null) return excluded;
  const listed = new Set(changes.map((change) => change.path));
  const kept = [...excluded].filter((path) => listed.has(path));
  return kept.length === excluded.size ? excluded : new Set(kept);
}

export type UnifiedRowKind = 'added' | 'removed' | 'context' | 'hunk' | 'note';

export interface UnifiedRow {
  kind: UnifiedRowKind;
  text: string;
  /** Line number in the old file; absent on added, hunk and note rows. */
  oldLine?: number;
  /** Line number in the new file; absent on removed, hunk and note rows. */
  newLine?: number;
}

/** Rows rendered at most, so a huge diff cannot freeze the panel. */
const MAX_ROWS = 1500;
/** A hunk header's starting line numbers; an omitted count means one line. */
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
/** git's file header lines, which the panel already shows as the file's name. */
const FILE_HEADER = /^(diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |similarity index |rename (from|to) |old mode |new mode )/;

/** Display rows for git's unified diff: its file header dropped, each line marked. */
export function unifiedDiffRows(diff: string): UnifiedRow[] {
  const lines = diff.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  // The header only comes before the first hunk; inside one, "--- x" is a removed "-- x".
  const firstHunk = lines.findIndex((line) => line.startsWith('@@'));
  let oldLine = 0;
  let newLine = 0;
  const rows = lines
    .filter((line, index) => !(FILE_HEADER.test(line) && (firstHunk < 0 || index < firstHunk)))
    .map((line): UnifiedRow => {
      if (line.startsWith('@@')) {
        const match = HUNK_HEADER.exec(line);
        oldLine = match ? Number(match[1]) : 0;
        newLine = match ? Number(match[2]) : 0;
        return { kind: 'hunk', text: line };
      }
      if (line.startsWith('+')) return { kind: 'added', text: line.slice(1), newLine: newLine++ };
      if (line.startsWith('-')) return { kind: 'removed', text: line.slice(1), oldLine: oldLine++ };
      if (line.startsWith(' ')) return { kind: 'context', text: line.slice(1), oldLine: oldLine++, newLine: newLine++ };
      // "\ No newline at end of file", "Binary files … differ", a cut notice.
      return { kind: 'note', text: line };
    });
  if (rows.length <= MAX_ROWS) return rows;
  const left = rows.length - MAX_ROWS;
  return [...rows.slice(0, MAX_ROWS), { kind: 'note', text: `${left} more lines not shown` }];
}

/** The diff ends in a cut note: the backend's size limit or this file's row limit. */
export function isCutDiff(rows: readonly UnifiedRow[]): boolean {
  const last = rows[rows.length - 1];
  return last?.kind === 'note' && (last.text.startsWith('… diff cut') || last.text.endsWith('more lines not shown'));
}

/** A symbolic link's diff shows the link's target, not lines of code, so it takes no comments. */
export function isCommentableFile(rows: readonly UnifiedRow[]): boolean {
  return !rows.some((row) => row.kind === 'note' && row.text.startsWith('\\ Symbolic link'));
}

/** Added, removed and context rows have a line to comment on; hunk headers and notes do not. */
export function isCommentableRow(row: UnifiedRow): boolean {
  return row.kind === 'added' || row.kind === 'removed' || row.kind === 'context';
}

/** The paths a commit of these changes takes: a rename's old path too. */
export function commitPathsOf(changes: readonly FileChange[]): string[] {
  return changes.flatMap((change) => (change.oldPath ? [change.path, change.oldPath] : [change.path]));
}
