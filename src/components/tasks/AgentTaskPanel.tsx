import { useState } from "react";
import { agentTaskStatus, agentTaskTitle } from "../../lib/session-overview";
import type { AgentTask } from "../../lib/agent-tasks";
import { childWorkOf } from "../../lib/child-chat";
import { escapeVisible } from "../../lib/visible-text";
import type { ChatMessage } from "../../types";
import { Button } from "../ui/Button";
import { SubagentTaskPanel } from "./SubagentTaskPanel";

export interface AgentTaskPanelProps {
  task: AgentTask;
  /** What its own session sent; undefined for an agent that only lists its newest steps. */
  messages?: readonly ChatMessage[];
  agentName: string;
  /** Resolves false when it could not be stopped. */
  onCancel?: (task: AgentTask) => Promise<boolean>;
}

function StopButton({ task, onCancel }: { task: AgentTask; onCancel: (task: AgentTask) => Promise<boolean> }) {
  const [isStopping, setIsStopping] = useState(false);
  const stop = () => {
    setIsStopping(true);
    void onCancel(task).then((isStopped) => {
      if (!isStopped) setIsStopping(false);
    });
  };
  return (
    <Button variant="outline" size="sm" className="shrink-0" disabled={isStopping} onClick={stop}>
      {isStopping ? "Stopping…" : "Stop"}
    </Button>
  );
}

/** The kind of subagent, when the agent says it. Claude Code gives it as the description: one word, such as "Explore". */
function typeOf({ agentType, description }: AgentTask): string | undefined {
  // "Subagent" is what Zorvo calls one without a type; the line under the title says it anyway.
  if (agentType && agentType !== "Subagent") return agentType;
  return /^\S+$/.test(description) ? description : undefined;
}

/** A subagent that runs in the background, in a session of its own: shown as every other subagent is. */
export function AgentTaskPanel({ task, messages, agentName, onCancel }: AgentTaskPanelProps) {
  const { parts, tools, thinking } = childWorkOf(messages ?? [], task.id);
  const status = agentTaskStatus(task);
  const last = parts[parts.length - 1];
  const isLive = status === "Working";
  const agentType = typeOf(task);
  return (
    <SubagentTaskPanel
      task={{
        toolId: task.id,
        title: agentTaskTitle(task),
        ...(agentType ? { agentType: escapeVisible(agentType) } : {}),
        stepCount: tools.length,
        status,
        ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
        ...(last?.kind === "text" ? { lastText: last.text } : {}),
      }}
      parts={parts}
      tools={tools}
      thinking={thinking}
      agentName={agentName}
      background={{
        brief: task.description && task.description !== task.label && task.description !== agentType ? escapeVisible(task.description) : undefined,
        newestSteps: parts.length > 0 ? [] : task.activities.map(({ name, description }) => escapeVisible(description ? `${name}: ${description}` : name)),
        action: isLive && task.cancel && onCancel ? <StopButton task={task} onCancel={onCancel} /> : undefined,
      }}
    />
  );
}
