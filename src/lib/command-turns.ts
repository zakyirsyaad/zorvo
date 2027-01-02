import { OPENCODE_ID } from './agent-ids';
import { childStatusOf, stripTitlePrefix } from './child-session-tasks';
import { backgroundTurnSettleMs, isLiveWorkUpdate, TEXT_IDLE_SETTLE_MS } from './session-activity';
import type { ChatMessage } from '../types';

/**
 * A slash command's turn in an agent that answers the prompt before it works on the command.
 * OpenCode does: `session/prompt` returns `end_turn` at once, and the reply follows outside any
 * prompt. A command marked `subtask` runs in a child session, whose work arrives as child updates.
 */
export interface CommandTurn {
  messageId: string;
  /** The agent itself began to work, so a subagent that starts from here on is one it launched. */
  hasWork: boolean;
  /** The child session that runs the command, when it runs in one. */
  childId?: string;
  isChildWorking: boolean;
  /** The prompt was answered and the turn has not been settled since. */
  isHeld: boolean;
}

const ANSWERS_COMMANDS_EARLY: ReadonlySet<string> = new Set([OPENCODE_ID]);
/** OpenCode answers this one only once it is done. */
const ANSWERED_WHEN_DONE = /^\/compact(\s|$)/;

/** The turn to follow for a command just sent, or undefined when its prompt is answered once it is done. */
export function commandTurnFor(profileId: string | undefined, message: ChatMessage): CommandTurn | undefined {
  if (!profileId || !ANSWERS_COMMANDS_EARLY.has(profileId) || ANSWERED_WHEN_DONE.test(message.content.trim())) {
    return undefined;
  }
  return { messageId: message.id, hasWork: false, isChildWorking: false, isHeld: false };
}

/** Whether the turn goes on although its prompt was answered: nothing was done yet, or its child still works. */
export function isUnfinished(turn: CommandTurn): boolean {
  return turn.isChildWorking || (!turn.hasWork && turn.childId === undefined);
}

/** The turn after one of the agent's own updates. */
export function withAgentUpdate(turn: CommandTurn, update: unknown): CommandTurn {
  return turn.hasWork || !isLiveWorkUpdate(update) ? turn : { ...turn, hasWork: true };
}

/** The `session/update` a command's child sent, with its tool titles as the agent's own read. */
function updateOf(raw: Record<string, unknown>): unknown {
  const { update, title } = raw;
  if (typeof update !== 'object' || update === null || Array.isArray(update)) return undefined;
  const toolTitle = (update as Record<string, unknown>).title;
  if (typeof toolTitle !== 'string' || typeof title !== 'string') return update;
  return { ...update, title: stripTitlePrefix(toolTitle, title) };
}

/**
 * Reads one `child_update` for a command's turn. Undefined when it belongs to another child, which is
 * then a background agent. The command's own child is the first one created directly under the session
 * before the agent did anything: an agent launches a subagent with a tool call, which comes first.
 */
export function withChildUpdate(
  turn: CommandTurn,
  raw: unknown,
): { turn: CommandTurn; update?: unknown; hasFailed?: boolean } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const payload = raw as Record<string, unknown>;
  const id = payload.childSessionId;
  if (typeof id !== 'string' || !id) return undefined;
  if (turn.childId === undefined) {
    const isFirst = payload.type === 'status' && payload.status === 'created' && !turn.hasWork;
    if (!isFirst || payload.parentSessionId !== payload.rootSessionId) return undefined;
    return { turn: { ...turn, childId: id, isChildWorking: true } };
  }
  if (turn.childId !== id) return undefined;
  if (payload.type === 'status') {
    const status = childStatusOf(payload.status);
    if (!status) return { turn };
    return { turn: { ...turn, isChildWorking: status === 'working' }, hasFailed: status === 'failed' || status === 'stopped' };
  }
  return { turn, ...(payload.type === 'update' ? { update: updateOf(payload) } : {}) };
}

/** The child ended: a tool it never closed would read as running, and keep the turn open, for good. */
export function withChildToolsEnded(messages: ChatMessage[], childId: string, hasFailed: boolean): ChatMessage[] {
  const isOpen = (tool: { id: string; status: string }) => tool.status === 'running' && tool.id.startsWith(`${childId}:`);
  if (!messages.some((message) => message.tools?.some(isOpen))) return messages;
  const status = hasFailed ? ('failed' as const) : ('completed' as const);
  return messages.map((message) =>
    message.tools?.some(isOpen)
      ? { ...message, tools: message.tools.map((tool) => (isOpen(tool) ? { ...tool, status } : tool)) }
      : message,
  );
}

/** A goal that was cleared, paused or met starts no work; an active one does. */
function endsWithIdleGoal(messages: readonly ChatMessage[]): boolean {
  const key = messages[messages.length - 1]?.note?.key;
  return key !== undefined && key.startsWith('goal:') && !key.includes(':active:');
}

/**
 * How long a held turn may stay silent after `update` before it is settled, or null while its child
 * works or a tool or the user is waited for. A command that only ended a goal is done soon.
 */
export function commandTurnSettleMs(
  turn: CommandTurn,
  messages: readonly ChatMessage[],
  update: unknown,
  isAwaiting: boolean,
): number | null {
  if (turn.isChildWorking) return null;
  const hasNoWork = !turn.hasWork && turn.childId === undefined;
  if (hasNoWork && !isAwaiting && endsWithIdleGoal(messages)) return TEXT_IDLE_SETTLE_MS;
  return backgroundTurnSettleMs(messages, update, isAwaiting);
}
