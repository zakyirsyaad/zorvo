import { applyReplayUpdate } from './acp-events';
import type { ChatMessage } from '../types';

/**
 * The run of a subagent whose agent sends little or nothing of it, read as a whole through
 * `acp_child_history` and folded with the chat's own reducers.
 */

/** The run as messages, the same for the same answer; null when it is not one. */
export function historyOf(answer: unknown): ChatMessage[] | null {
  if (!Array.isArray(answer)) return null;
  let count = 0;
  const ctx = { sessionId: 'child', now: 0, createId: (prefix: string) => `${prefix}-${count++}` };
  return answer.reduce<ChatMessage[]>((messages, update) => applyReplayUpdate(messages, update, ctx), []);
}

/** Whether the run ends in the subagent's own words with no tool still at work. */
export function hasAnswered(messages: readonly ChatMessage[]): boolean {
  const last = messages[messages.length - 1];
  if (last?.role !== 'agent') return false;
  const isAtWork = messages.some((message) => message.tools?.some((tool) => tool.status === 'running'));
  return !isAtWork && last.parts?.[last.parts.length - 1]?.kind === 'text';
}

export interface ContinuedChild {
  childId: string;
  title?: string;
}

const CHILD_ID = /^[\w-]{1,200}$/;

/** The earlier subagent an OpenCode `subagent` call goes on with: the call names its session. */
export function continuedChildOf(update: unknown): ContinuedChild | undefined {
  if (typeof update !== 'object' || update === null) return undefined;
  const { sessionUpdate, title, rawInput } = update as Record<string, unknown>;
  if ((sessionUpdate !== 'tool_call' && sessionUpdate !== 'tool_call_update') || title !== 'subagent') return undefined;
  if (typeof rawInput !== 'object' || rawInput === null) return undefined;
  const { sessionID, description } = rawInput as Record<string, unknown>;
  if (typeof sessionID !== 'string' || !CHILD_ID.test(sessionID)) return undefined;
  return { childId: sessionID, ...(typeof description === 'string' && description.trim() ? { title: description } : {}) };
}
