import { useMemo, useState } from "react";
import type { DiffRow, TerminalState, ToolDetail } from "../../types";
import { countChanges, type DiffRowKind } from "../../lib/diff-rows";
import { terminalOutputText } from "../../lib/terminal-output";
import { outputText } from "../../lib/tool-titles";
import { escapeVisible, escapeVisibleLines } from "../../lib/visible-text";
import { PathText } from "../ui/PathText";

const ROW_STYLE: Record<DiffRowKind, string> = {
  added: "bg-diff-added text-fg",
  removed: "bg-diff-removed text-fg",
  context: "text-fg-muted",
  skipped: "text-fg-subtle italic",
};

const ROW_SIGN: Record<DiffRowKind, string> = { added: "+", removed: "-", context: " ", skipped: "⋯" };

/** Rows of a diff, or lines of an output, rendered before offering the rest. */
const MAX_DETAIL_ROWS = 400;

function ShowAllButton({
  count,
  expanded,
  onToggle,
  tone = "default",
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
  tone?: "default" | "terminal";
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={
        tone === "terminal"
          ? "focus-ring-inset w-full border-t border-terminal-surface px-2.5 py-1 text-left text-[11px] text-terminal-fg-muted transition-colors hover:bg-terminal-surface hover:text-terminal-fg-strong"
          : "focus-ring-inset w-full border-t border-border px-2.5 py-1 text-left text-[11px] text-fg-muted transition-colors hover:bg-surface-hover"
      }
    >
      {expanded ? "Show fewer lines" : `Show all ${count} lines`}
    </button>
  );
}

const OPERATION_WORD: Readonly<Record<string, string>> = {
  add: "Added",
  delete: "Deleted",
  modify: "Changed",
  move: "Moved",
  copy: "Copied",
};

function operationLabel(operation?: string, isNewFile?: boolean): string {
  const word = operation ? OPERATION_WORD[operation] : undefined;
  if (word) return word;
  return isNewFile ? "New file" : "Changed";
}

function FileHeader({
  path,
  label,
  oldPath,
  fileType,
  trailing,
}: {
  path: string;
  label: string;
  oldPath?: string;
  fileType?: string;
  trailing?: React.ReactNode;
}) {
  const from = oldPath && (label === "Moved" || label === "Copied") ? ` from ${oldPath}` : "";
  return (
    <header className="flex items-center gap-2 border-b border-border bg-surface-2 px-2.5 py-1 text-[11px]">
      {/* Cut at its start, as the row above it: agents send absolute paths, and the file's name is the part to keep. */}
      <PathText path={path} className="text-fg-secondary" />
      <span className="min-w-0 shrink-0 truncate text-fg-muted" title={oldPath ? `${label}${from}` : label}>
        {label}
        {from}
      </span>
      {fileType === "binary" && <span className="rounded bg-surface-hover px-1.5 text-fg-muted">Binary</span>}
      {trailing}
    </header>
  );
}

/** A file change with no renderable patch: the file stays named with its operation and kind. */
function ChangedFileRow({
  path,
  isNewFile,
  operation,
  oldPath,
  fileType,
}: {
  path: string;
  isNewFile?: boolean;
  operation?: string;
  oldPath?: string;
  fileType?: string;
}) {
  return (
    <section aria-label={`Changes to ${path}`} className="overflow-hidden rounded-md border border-border">
      <FileHeader path={path} label={operationLabel(operation, isNewFile)} oldPath={oldPath} fileType={fileType} />
    </section>
  );
}

function DiffView({
  path,
  isNewFile,
  rows,
  operation,
  oldPath,
  fileType,
}: {
  path: string;
  isNewFile: boolean;
  rows: DiffRow[];
  operation?: string;
  oldPath?: string;
  fileType?: string;
}) {
  const { added, removed } = useMemo(() => countChanges(rows), [rows]);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? rows : rows.slice(0, MAX_DETAIL_ROWS);
  const label = operationLabel(operation, isNewFile);
  return (
    <section aria-label={`Changes to ${path}`} className="overflow-hidden rounded-md border border-border">
      <FileHeader
        path={path}
        label={label}
        oldPath={oldPath}
        fileType={fileType}
        trailing={
          <>
            <span className="ml-auto shrink-0 font-mono tabular-nums text-status-running">+{added}</span>
            {removed > 0 && <span className="shrink-0 font-mono tabular-nums text-danger">-{removed}</span>}
          </>
        }
      />
      <div className="max-h-80 overflow-auto py-1 font-mono text-[11px] leading-5">
        <div className="min-w-full w-max">
          {shown.map((row, index) => (
            <div key={index} data-line={row.kind} className={`flex whitespace-pre px-2.5 ${ROW_STYLE[row.kind]}`}>
              <span aria-hidden="true" className="w-4 shrink-0 select-none opacity-60">
                {ROW_SIGN[row.kind]}
              </span>
              <span>{row.text}</span>
            </div>
          ))}
        </div>
      </div>
      {rows.length > MAX_DETAIL_ROWS && (
        <ShowAllButton
          count={rows.length}
          expanded={showAll}
          onToggle={() => setShowAll((open) => !open)}
        />
      )}
    </section>
  );
}

/** How a command ended, when it is worth a line: a clean exit is what the row's Done says. */
function endingOf(state: TerminalState): string | undefined {
  const { signal, exitCode } = state.exitStatus ?? {};
  if (signal) return `Ended by ${escapeVisible(signal)}`;
  return exitCode ? `Exit ${exitCode}` : undefined;
}

/** What a command printed in the terminal its agent ran it in. */
function TerminalOutput({ state }: { state: TerminalState }) {
  const output = useMemo(() => terminalOutputText(state.output), [state.output]);
  const ending = endingOf(state);
  return (
    <div className="space-y-1">
      {state.truncated && <p className="text-caption text-fg-subtle">Earlier output was left out.</p>}
      {output.trim() ? (
        <TextOutput text={output} keeps="end" />
      ) : (
        <p className="text-caption text-fg-subtle">{state.exitStatus ? "No output." : "No output yet."}</p>
      )}
      {ending && <p className="text-caption tabular-nums text-danger">{ending}</p>}
    </div>
  );
}

/** A command that does not fit its row, whole, over what it printed. */
function CommandText({ command }: { command: string }) {
  return (
    <pre
      aria-label="Command"
      className="max-h-40 select-text overflow-auto whitespace-pre-wrap rounded-md border border-border px-2.5 py-2 font-mono text-caption leading-[17px] text-fg-secondary [overflow-wrap:anywhere]"
    >
      {escapeVisibleLines(command)}
    </pre>
  );
}

/** A long output shows its first lines; what a command printed shows its last, where the error or the result is. */
function TextOutput({ text, keeps = "start" }: { text: string; keeps?: "start" | "end" }) {
  const lines = useMemo(() => {
    const split = text.split("\n");
    if (split[split.length - 1] === "") split.pop();
    return split;
  }, [text]);
  const [showAll, setShowAll] = useState(false);
  const cut = keeps === "end" ? lines.slice(-MAX_DETAIL_ROWS) : lines.slice(0, MAX_DETAIL_ROWS);
  const shown = showAll ? lines : cut;
  return (
    // No edge: the output sits on the terminal's own dark ground, as the canvas draws it.
    <div className="overflow-hidden rounded-md bg-terminal-bg">
      <pre aria-label="Output" className="max-h-60 select-text overflow-auto whitespace-pre-wrap bg-terminal-bg px-2.5 py-2 font-mono text-caption leading-[17px] text-terminal-fg">
        {shown.join("\n")}
      </pre>
      {lines.length > MAX_DETAIL_ROWS && (
        <ShowAllButton
          count={lines.length}
          expanded={showAll}
          tone="terminal"
          onToggle={() => setShowAll((open) => !open)}
        />
      )}
    </div>
  );
}

export interface ToolDetailsProps {
  details: ToolDetail[];
  /** The command, when its row shows only the start of it. */
  command?: string;
  terminal?: TerminalState;
}

/** What a tool produced: file diffs, text output and what its terminal printed. */
export function ToolDetails({ details, command, terminal }: ToolDetailsProps) {
  return (
    <div className="space-y-2">
      {command && <CommandText command={command} />}
      {details.map((detail, index) =>
        detail.kind === "diff" ? (
          <DiffView
            key={index}
            path={detail.path}
            isNewFile={detail.isNewFile}
            rows={detail.rows}
            operation={detail.operation}
            oldPath={detail.oldPath}
            fileType={detail.fileType}
          />
        ) : detail.kind === "changed" && !detail.operation && !detail.oldPath && !detail.fileType ? (
          <TextOutput key={index} text={`Changed ${detail.path} (too large to show)`} />
        ) : detail.kind === "changed" ? (
          <ChangedFileRow
            key={index}
            path={detail.path}
            isNewFile={detail.isNewFile}
            operation={detail.operation}
            oldPath={detail.oldPath}
            fileType={detail.fileType}
          />
        ) : (
          <TextOutput key={index} text={outputText(detail.text)} />
        ),
      )}
      {terminal && <TerminalOutput state={terminal} />}
    </div>
  );
}
