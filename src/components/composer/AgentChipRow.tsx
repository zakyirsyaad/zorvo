import { useState, type ReactNode } from "react";
import { ChevronDown, Columns2, Plus, X } from "lucide-react";
import { AgentTile } from "../ui/AgentTile";
import { Button } from "../ui/Button";
import { AgentMultiPicker } from "./AgentMultiPicker";
import type { AgentChoice } from "../../lib/composer-controls";

export interface AgentChipRowProps {
  options: readonly AgentChoice[];
  /** Picked agent ids, in the order they were ticked. */
  selected: readonly string[];
  /** False where there is no repository: one agent at a time, no compare toggle. */
  canTick: boolean;
  /** The model picker for a picked agent, placed beside the agent trigger. */
  modelOf?: (agentId: string) => ReactNode;
  /** Opens and closes the All agents menu (one dropdown at a time in the composer). */
  isOpen: boolean;
  onToggle: () => void;
  onClose?: () => void;
  onChange: (agentId: string) => void;
  onPick: (agentId: string) => void;
  /** Present while Private mode locks the row to one agent. */
  lockedTo?: { agentId: string; reason: string };
}

/**
 * Option A draft agent bar:
 * - Normal mode: one clean Agent dropdown + separate Model picker on the left, explicit Compare toggle on the right.
 * - Compare mode (2+ agents or toggled): removable agent pills + Add agent picker on the left, Exit compare on the right.
 */
export function AgentChipRow({
  options,
  selected,
  canTick,
  modelOf,
  isOpen,
  onToggle,
  onClose,
  onChange,
  onPick,
  lockedTo,
}: AgentChipRowProps) {
  const [compareMode, setCompareMode] = useState(false);
  const lockedReason = lockedTo?.reason;
  const isComparing = !lockedTo && canTick && (selected.length > 1 || compareMode);
  const activeOption =
    (lockedTo ? options.find((o) => o.value === lockedTo.agentId) : undefined) ??
    options.find((o) => o.value === selected[0]) ??
    options[0];

  const pickAndClose = (id: string) => {
    onPick(id);
    onClose?.();
  };

  const enterCompare = () => {
    setCompareMode(true);
    if (!isOpen) onToggle();
  };

  const exitCompare = () => {
    setCompareMode(false);
    if (selected.length > 1 && selected[0]) pickAndClose(selected[0]);
  };

  if (isComparing) {
    const selectedOptions = selected
      .map((id) => options.find((o) => o.value === id))
      .filter((o): o is AgentChoice => o !== undefined);

    return (
      <div
        role="group"
        aria-label="Agents for this task"
        data-agent-chips=""
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {selectedOptions.map((option) => {
            const model = modelOf?.(option.value);
            return (
              <div
                key={option.value}
                data-agent-group={option.value}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-chip pl-2 pr-1 text-ui-sm text-fg"
              >
                <button
                  type="button"
                  data-agent-tile={option.value}
                  aria-pressed="true"
                  onClick={() => onChange(option.value)}
                  className="inline-flex items-center gap-1.5 rounded font-medium focus-ring"
                  title={`Remove ${option.name} from compare`}
                >
                  <AgentTile profileId={option.value} name="" size={16} />
                  <span className="max-w-32 truncate">{option.name}</span>
                  <X size={11} aria-hidden="true" className="text-fg-muted hover:text-fg" />
                </button>
                {model && (
                  <>
                    <span aria-hidden="true" className="h-3.5 w-px bg-border" />
                    <span className="inline-flex items-center">{model}</span>
                  </>
                )}
              </div>
            );
          })}
          <AgentMultiPicker
            options={options}
            selected={selected}
            isOpen={isOpen}
            onToggle={onToggle}
            onClose={onClose}
            onChange={onChange}
            onPick={pickAndClose}
            canTick={canTick}
            align="start"
            triggerClassName="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-2 px-2 text-ui-sm text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-ring"
            triggerContent={
              <>
                <Plus size={12} aria-hidden="true" />
                <span>Add agent</span>
              </>
            }
          />
        </div>
        <Button variant="outline" size="sm" onClick={exitCompare}>
          Exit compare
        </Button>
      </div>
    );
  }

  const model = activeOption ? modelOf?.(activeOption.value) : null;
  const triggerDot =
    activeOption?.blockedBy === "sign-in"
      ? "bg-status-attention"
      : activeOption?.signIn === "ready"
        ? "bg-status-running"
        : undefined;

  return (
    <div
      role="group"
      aria-label="Agents for this task"
      data-agent-chips=""
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2"
    >
      <div
        data-agent-group={activeOption?.value}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <AgentMultiPicker
          options={options}
          selected={selected}
          isOpen={isOpen}
          onToggle={onToggle}
          onClose={onClose}
          onChange={onChange}
          onPick={pickAndClose}
          canTick={canTick}
          align="start"
          disabledReason={lockedReason}
          triggerClassName="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border bg-chip px-2 text-ui-sm font-medium text-fg transition-colors hover:bg-surface-hover focus-ring disabled:cursor-not-allowed disabled:opacity-60"
          triggerContent={
            activeOption ? (
              <>
                <AgentTile profileId={activeOption.value} name="" size={16} />
                {triggerDot && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${triggerDot}`} />}
                <span className="truncate">{activeOption.name}</span>
                {!lockedReason && <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-fg-muted" />}
              </>
            ) : (
              <>
                <span>Choose agent</span>
                <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-fg-muted" />
              </>
            )
          }
        />
        {model && (
          <div data-agent-model={activeOption?.value} className="inline-flex min-w-0 items-center">
            {model}
          </div>
        )}
      </div>

      {canTick && !lockedReason && options.length > 1 && (
        <Button variant="ghost" size="sm" onClick={enterCompare} className="text-fg-muted hover:text-fg">
          <Columns2 size={13} aria-hidden="true" />
          <span>Compare</span>
        </Button>
      )}
    </div>
  );
}
