import { invoke } from '@tauri-apps/api/core';
import { activityOf } from './activity';
import type { ChatMessage, ToolDetail } from '../types';

const CHECKPOINT_SHA = /^[0-9a-f]{40,64}$/;

/** True when `value` matches a git object SHA-1 or SHA-256 hash. */
export function isValidCheckpoint(value: unknown): value is string {
  return typeof value === 'string' && CHECKPOINT_SHA.test(value);
}

/** Captures a git tree snapshot before a turn starts; returns null outside a git repo or on failure. */
export async function createTurnCheckpoint(path: string): Promise<string | null> {
  try {
    const raw = await invoke<string | null>('create_turn_checkpoint', { path });
    return isValidCheckpoint(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** A file the agent reported changing, as its first change to it was. */
export interface ReportedFile {
  /** Absolute, or relative to the session's folder. */
  path: string;
  /** The checkpoint before the turn that first changed it; null when none could be taken. */
  firstCheckpoint: string | null;
  /** False when that change was to a file that was already there; null when the agent's report does not say. */
  isNewFile: boolean | null;
  /** Where that change moved the file from, unless the agent had made it: deleting it then needs its source back. */
  movedFrom?: string;
}

export interface RestoredFiles {
  /** How many files were deleted or rewritten. */
  changed: number;
  /** Files the checkpoint lacks that were left alone, since they may be the user's. */
  kept: readonly string[];
}

/**
 * Restores `files` (the files the agent reported changing) to their content in `checkpoint`. No other
 * file in the repository is touched, and a file nothing shows the agent made is kept, not deleted.
 */
export function restoreTurnCheckpoint(
  path: string,
  checkpoint: string,
  files: readonly ReportedFile[],
): Promise<RestoredFiles> {
  return invoke<RestoredFiles>('restore_turn_checkpoint', { path, checkpoint, files });
}

type FileDetail = Exclude<ToolDetail, { kind: 'text' }>;

/** The file changes the finished tools of `message` reported, in order. */
const finishedChanges = (message: ChatMessage): FileDetail[] =>
  (message.tools ?? [])
    .filter((tool) => tool.status === 'completed')
    .flatMap((tool) => tool.details ?? [])
    .filter((detail): detail is FileDetail => detail.kind !== 'text');

/** Whether `change` made its file, when it says. */
function madeFile(change: FileDetail | undefined): boolean | null {
  if (!change) return null;
  if (change.isNewFile) return true;
  // The lines of a moved or copied file were there before, but at its old path.
  if (change.operation === 'move' || change.operation === 'copy') return null;
  // Some agents send an empty old text for a new file, so only a line that was there says it is not one.
  return change.kind === 'diff' && change.rows.every((row) => row.kind === 'added') ? null : false;
}

/** The files the agent reported changing in `messages`, each once, in the order first reported. */
export function changedFilesOf(messages: readonly ChatMessage[]): ReportedFile[] {
  const files = new Map<string, ReportedFile>();
  let firstCheckpoint: string | null = null;
  for (const message of messages) {
    if (message.role === 'user') firstCheckpoint = message.checkpoint ?? null;
    const changes = finishedChanges(message);
    for (const entry of activityOf([message]).entries) {
      // Only a finished change: a refused, failed or still-running edit changed nothing,
      // and restoring its file would overwrite work the agent never touched.
      const isChange =
        entry.kind === 'file' && entry.isNamed && entry.action !== 'read' && !entry.isSearch && entry.status === 'completed';
      if (!isChange || files.has(entry.path)) continue;
      const change = changes.find((item) => item.path === entry.path);
      const source = change?.operation === 'move' ? change.oldPath : undefined;
      const movedFrom = source && !files.get(source)?.isNewFile ? { movedFrom: source } : {};
      files.set(entry.path, { path: entry.path, firstCheckpoint, isNewFile: madeFile(change), ...movedFrom });
    }
    // A move also took the file from its old path, which the tool may not name.
    for (const { operation, oldPath } of changes) {
      if (operation === 'move' && oldPath && !files.has(oldPath)) files.set(oldPath, { path: oldPath, firstCheckpoint, isNewFile: null });
    }
  }
  return [...files.values()];
}

/** How many kept files a notice names. */
const MAX_NAMED_FILES = 3;

/** What a rewind says about the files it restored and the ones it kept. */
export function restoredNotice({ changed, kept }: RestoredFiles): string {
  const restored = changed > 0 ? `Rewound chat and restored ${changed} ${changed === 1 ? 'file' : 'files'}.` : 'Rewound chat.';
  if (kept.length === 0) return changed > 0 ? restored : `${restored} No file changes needed restoring.`;
  const more = kept.length - MAX_NAMED_FILES;
  const names = more > 0 ? [...kept.slice(0, MAX_NAMED_FILES), `${more} more`] : [...kept];
  const named = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const why = kept.length === 1 ? 'it is not in the checkpoint' : 'they are not in the checkpoint';
  return `${restored} Kept ${named}: ${why} and may be yours.`;
}
