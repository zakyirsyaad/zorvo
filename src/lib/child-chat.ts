import { applyAcpUpdate, closeTurn, partsOf, type AcpReducerContext } from './acp-events';
import { applyAcpV2Update } from './acp-v2-events';
import { chatRowsOf } from './chat-rows';
import { MAX_CHILD_TASKS, childStatusOf, childUpdateOf } from './child-session-tasks';
import type { ChatMessage, ChatMessagePart, ToolExecution } from '../types';

/**
 * What a subagent that runs in a session of its own (OpenCode's, and every ACP v2 agent's) thinks,
 * does and writes. It is folded with the chat's own reducers into messages of the child's, kept in
 * memory only, and read back as the steps its tab shows.
 */

/** Each child session's messages, by the child's id. */
export type ChildChats = Readonly<Record<string, readonly ChatMessage[]>>;

/** One step of a child: what it did or wrote, what its agent asked of it, or a note such as a retry. */
export type ChildWorkPart = ChatMessagePart | { kind: 'asked'; text: string } | { kind: 'note'; text: string };

export interface ChildWork {
  parts: ChildWorkPart[];
  tools: ToolExecution[];
  thinking?: string;
}

/** Children whose chat is kept per session: as many as the task list keeps. */
export const MAX_CHILD_CHATS = MAX_CHILD_TASKS;

/** Folds one `opencode/session/child_update` of this child; one it cannot read returns the same messages. */
export function withOpenCodeChild(messages: ChatMessage[], raw: unknown, ctx: AcpReducerContext): ChatMessage[] {
  if (typeof raw !== 'object' || raw === null) return messages;
  const payload = raw as Record<string, unknown>;
  if (payload.type === 'update') return applyAcpUpdate(messages, childUpdateOf(payload), ctx);
  if (payload.type !== 'status') return messages;
  const status = childStatusOf(payload.status);
  // A round ended: what a later one writes is a reply of its own.
  return status === undefined || status === 'working' || messages.length === 0 ? messages : closeTurn(messages, ctx.now);
}

/** Folds one ACP v2 update a child session sent. */
export function withV2Child(messages: ChatMessage[], update: unknown, ctx: AcpReducerContext): ChatMessage[] {
  const { sessionUpdate, state } = typeof update === 'object' && update !== null ? (update as Record<string, unknown>) : {};
  if (sessionUpdate !== 'state_update') return applyAcpV2Update(messages, update, ctx);
  return state === 'idle' && messages.length > 0 ? closeTurn(messages, ctx.now) : messages;
}

/** The chats with one child's changed. Past the limit one goes: the finished one quiet the longest, else the quietest. */
export function withChildChat(
  chats: ChildChats,
  childId: string,
  change: (messages: ChatMessage[]) => ChatMessage[],
): ChildChats {
  const current = chats[childId] ?? [];
  const next = change(current as ChatMessage[]);
  if (next === current || (next.length === 0 && !(childId in chats))) return chats;
  const { [childId]: _changed, ...others } = chats;
  const entries: (readonly [string, readonly ChatMessage[]])[] = [...Object.entries(others), [childId, next]];
  if (entries.length <= MAX_CHILD_CHATS) return Object.fromEntries(entries);
  const dropped = Math.max(0, entries.findIndex(([, messages]) => messages[messages.length - 1]?.isComplete));
  return Object.fromEntries(entries.filter((_, index) => index !== dropped));
}

const wordsOf = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A child's messages as the steps of its tab, in order. */
export function childWorkOf(messages: readonly ChatMessage[], childId: string): ChildWork {
  const parts: ChildWorkPart[] = [];
  const tools: ToolExecution[] = [];
  const thoughts: string[] = [];
  for (const { message } of chatRowsOf(messages)) {
    if (message.sessionMessage) {
      // One that arrives in chunks names no sender: it is the child's own stream, so it is the child's text.
      const { senderSessionId, recipientSessionId } = message.sessionMessage;
      if (recipientSessionId === childId || (senderSessionId !== undefined && senderSessionId !== childId)) {
        if (message.content.trim()) parts.push({ kind: 'asked', text: message.content });
        continue;
      }
      // What it told its agent, unless it wrote the same words as its last text.
      const last = parts[parts.length - 1];
      const isRepeat = last?.kind === 'text' && wordsOf(last.text) === wordsOf(message.content);
      if (message.content.trim() && !isRepeat) parts.push({ kind: 'text', text: message.content });
      continue;
    }
    if (message.note) {
      parts.push({ kind: 'note', text: message.note.text });
      continue;
    }
    if (message.role === 'user') {
      if (message.content.trim()) parts.push({ kind: 'asked', text: message.content });
      continue;
    }
    if (message.thinking) thoughts.push(message.thinking);
    parts.push(...partsOf(message).filter((part) => part.kind !== 'text' || part.text.trim() !== ''));
    tools.push(...(message.tools ?? []));
  }
  return { parts, tools, ...(thoughts.length > 0 ? { thinking: thoughts.join('\n\n') } : {}) };
}
