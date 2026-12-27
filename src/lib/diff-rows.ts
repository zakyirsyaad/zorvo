import { diffLines } from 'diff';
import type { DiffRow, ToolDetail } from '../types';

export type { DiffRow, DiffRowKind } from '../types';

/** Unchanged lines kept on each side of a change; longer unchanged runs are folded. */
const CONTEXT_LINES = 3;

function linesOf(value: string): string[] {
  const lines = value.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Folds the middle of an unchanged run, keeping context next to the changes around it. */
function foldContext(lines: string[], isFirst: boolean, isLast: boolean): DiffRow[] {
  const keepBefore = isFirst ? 0 : CONTEXT_LINES;
  const keepAfter = isLast ? 0 : CONTEXT_LINES;
  if (lines.length <= keepBefore + keepAfter + 1) return lines.map((text) => ({ kind: 'context', text }));
  const folded = lines.length - keepBefore - keepAfter;
  return [
    ...lines.slice(0, keepBefore).map((text): DiffRow => ({ kind: 'context', text })),
    { kind: 'skipped', text: `${folded} unchanged line${folded === 1 ? '' : 's'}` },
    ...lines.slice(lines.length - keepAfter).map((text): DiffRow => ({ kind: 'context', text })),
  ];
}

/** The most added and removed lines looked for: about 1,200 rewritten ones, so a source file rewritten whole keeps its rows. */
const MAX_CHANGED_LINES = 2_400;

/**
 * The search costs the changed lines times the lines of the shorter side (at most the changed lines),
 * and runs on the UI thread: a rewrite of 4,000 lines froze the page for seconds. A new file, or a
 * short one written over with a long one, stays cheap at any length. A bound on lines, not on time,
 * gives the same rows on every machine.
 */
function changedLinesLimit(oldText: string, newText: string): number {
  const shorter = Math.min(linesOf(oldText).length, linesOf(newText).length);
  return Math.max(MAX_CHANGED_LINES, MAX_CHANGED_LINES ** 2 / (2 * shorter));
}

/** Line-by-line rows for a file change; `oldText` null means a new file. Undefined when too much changed to work them out. */
export function diffRows(oldText: string | null, newText: string): DiffRow[] | undefined {
  const before = oldText ?? '';
  const parts = diffLines(before, newText, { maxEditLength: changedLinesLimit(before, newText) });
  return parts?.flatMap((part, index) => {
    const lines = linesOf(part.value);
    if (part.added) return lines.map((text): DiffRow => ({ kind: 'added', text }));
    if (part.removed) return lines.map((text): DiffRow => ({ kind: 'removed', text }));
    return foldContext(lines, index === 0, index === parts.length - 1);
  });
}

/**
 * A file change as a tool's detail keeps it: the rows it shows, never the whole file. One that changed
 * too much is named without its lines, as a diff too large to keep is.
 */
export function diffDetail(
  path: string,
  oldText: string | null,
  newText: string,
): Extract<ToolDetail, { kind: 'diff' | 'changed' }> {
  const rows = diffRows(oldText, newText);
  return rows ? { kind: 'diff', path, isNewFile: oldText === null, rows } : { kind: 'changed', path };
}

export function countChanges(rows: readonly DiffRow[]): { added: number; removed: number } {
  return {
    added: rows.filter((r) => r.kind === 'added').length,
    removed: rows.filter((r) => r.kind === 'removed').length,
  };
}
