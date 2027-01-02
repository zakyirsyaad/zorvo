import { taskTabKey, type TaskTab, type TaskTabs } from "../../hooks/useTaskTabs";
import { findShellTask, shellToolFor, terminalTaskFor, type BackgroundTask } from "../../lib/background-tasks";
import { isWorkingTask, type AgentTask } from "../../lib/agent-tasks";
import type { ChildChats } from "../../lib/child-chat";
import { agentTaskTitle } from "../../lib/session-overview";
import { findTaskTool, isInRunningTurn, stepsOf, subagentTaskOf, waitingToolCallIds } from "../../lib/task-view";
import { escapeVisible } from "../../lib/visible-text";
import type { ChatMessage } from "../../types";
import { AgentTaskPanel } from "./AgentTaskPanel";
import { ShellTaskPanel } from "./ShellTaskPanel";
import { SubagentTaskPanel } from "./SubagentTaskPanel";
import { TaskTabStrip, type TaskTabItem } from "./TaskTabStrip";

export interface TasksPanelProps {
  tabs: TaskTabs;
  sessionId: string;
  messages: readonly ChatMessage[];
  /** Everything running in the background, as the top bar lists it. */
  tasks: readonly BackgroundTask[];
  agentName: string;
  /** The session's background agents, and what each one's own session sent. */
  agentTasks?: readonly AgentTask[];
  childChats?: ChildChats;
  /** Stops a background agent that lets itself be stopped; resolves false after reporting a failure. */
  onCancelAgentTask?: (task: AgentTask) => Promise<boolean>;
  /** The session is in a turn: a subagent still marked running is working, not left unfinished. */
  isBusy: boolean;
  onStop: (task: BackgroundTask) => Promise<boolean>;
}

/** The Tasks tab: the open tasks as tabs, and the one selected: a subagent's steps, in the turn or in the background, or a shell command. */
export function TasksPanel({ tabs, sessionId, messages, tasks, agentTasks = [], childChats = {}, onCancelAgentTask, agentName, isBusy, onStop }: TasksPanelProps) {
  const transcripts = { [sessionId]: messages };
  const waiting = waitingToolCallIds(messages);
  const subagentOf = (tab: TaskTab) => {
    const found = tab.kind === "subagent" ? findTaskTool(messages, tab.toolId) : undefined;
    if (!found) return undefined;
    const isTurnOver = !isInRunningTurn(messages, found.message, isBusy);
    return { ...found, task: subagentTaskOf(found.tool, found.message, { isTurnOver, waitingToolCallIds: waiting }) };
  };
  const agentOf = (tab: TaskTab) => (tab.kind === "agent" ? agentTasks.find((task) => task.id === tab.taskId) : undefined);
  const shellOf = (tab: TaskTab) => (tab.kind === "shell" ? findShellTask(tasks, tab.taskId, transcripts) : undefined);

  const items: TaskTabItem[] = tabs.tabs.map((tab) => {
    const subagent = subagentOf(tab);
    const shell = shellOf(tab);
    const agent = agentOf(tab);
    return {
      key: taskTabKey(tab),
      name: subagent?.task.title ?? (agent ? agentTaskTitle(agent) : shell ? escapeVisible(shell.name) : "Task"),
      isRunning: shell !== undefined || (agent !== undefined && isWorkingTask(agent)) || subagent?.task.status === "Working" || subagent?.task.status === "Needs you",
      isMono: tab.kind === "shell",
    };
  });
  const byKey = new Map(tabs.tabs.map((tab) => [taskTabKey(tab), tab]));
  const act = (run: (tab: TaskTab) => void) => (key: string) => {
    const tab = byKey.get(key);
    if (tab) run(tab);
  };

  const selected = tabs.selected;
  const subagent = selected && subagentOf(selected);
  const shell = selected && shellOf(selected);
  const agent = selected && agentOf(selected);
  const shellTool = shell ? shellToolFor(shell, messages) : undefined;
  const terminal = shell ? terminalTaskFor(shell, messages) : undefined;
  const output = shellTool?.details?.flatMap((detail) => (detail.kind === "text" ? [detail.text] : [])).join("\n");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TaskTabStrip items={items} selectedKey={selected ? taskTabKey(selected) : null} onSelect={act(tabs.select)} onClose={act(tabs.close)} />
      {subagent && (
        <SubagentTaskPanel
          key={subagent.tool.id}
          task={subagent.task}
          {...stepsOf(subagent.tool, subagent.message)}
          thinking={subagent.tool.thinking}
          isTextCut={subagent.tool.isTextCut}
          details={subagent.tool.details}
          agentName={agentName}
        />
      )}
      {agent && (
        <AgentTaskPanel key={agent.id} task={agent} messages={childChats[agent.id]} agentName={agentName} onCancel={onCancelAgentTask} />
      )}
      {shell && (
        <ShellTaskPanel
          key={shell.id}
          task={shell}
          terminal={terminal}
          output={output || undefined}
          isReporting={shellTool?.status === "running"}
          agentName={agentName}
          onStop={onStop}
        />
      )}
    </div>
  );
}
