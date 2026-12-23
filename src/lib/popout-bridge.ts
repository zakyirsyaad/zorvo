import type { AgentFailures } from './agent-stall';
import type { CreditsOutReason } from './private-session';
import type { PrivateTopupRequest } from './private-topup-request';
import type { ChatMessage, ContextUsage, ElicitationAnswer, Session } from '../types';

/**
 * Events between the main window and session popouts.
 *
 * The main window is the single writer: it parses agent output and persists
 * state. A popout only renders snapshots the main window sends and forwards
 * the user's actions back, so two windows never overwrite each other's files.
 */
export const POPOUT_READY_EVENT = 'popout-ready';
export const SESSION_SNAPSHOT_EVENT = 'session-snapshot';
export const POPOUT_ACTION_EVENT = 'popout-action';
/** The main window's page started, perhaps anew while popouts were open: each asks for its session again. */
export const POPOUT_HOST_READY_EVENT = 'popout-host-ready';
/** A popout window is going away; the main window stops syncing it. */
export const POPOUT_CLOSED_EVENT = 'popout-closed';

export interface PopoutReadyPayload {
  sessionId: string;
}

/** What the main window knows live about a session's agent, beyond its saved state. */
export interface SessionLiveStatus {
  isBusy: boolean;
  isWaiting: boolean;
  contextUsage?: ContextUsage;
  /** Failed requests in a row the agent reported. */
  failures?: AgentFailures;
  /** A private session out of credits, with a key that stopped working, or at its cap: its Send waits. */
  privateCreditsOut?: CreditsOutReason;
  /** The agent's pending top-up ask, shown above the popout's composer. */
  privateTopupRequest?: PrivateTopupRequest | null;
  /** Why Send is refused here, in the main window's words: a delegation pair's hand-over. */
  sendBlockedReason?: string | null;
}

export const IDLE_STATUS: SessionLiveStatus = { isBusy: false, isWaiting: false };

export interface SessionSnapshotPayload {
  sessionId: string;
  session: Session | null;
  /** The whole conversation, or with `messageIds` only the messages that changed since the last snapshot. */
  messages: ChatMessage[];
  /** The ids of the whole conversation, in order, when `messages` holds only what changed. */
  messageIds?: string[];
  status: SessionLiveStatus;
  /** The session's agent when it was removed from use: the popout offers to add it again instead of a composer. */
  removedAgentName: string | null;
}

export type PopoutAction =
  | { kind: 'send'; text: string }
  | { kind: 'choose-option'; cardId: string; optionId: string; answers?: Record<string, string> }
  | { kind: 'answer-elicitation'; key: string; answer: ElicitationAnswer }
  | { kind: 'reopen-elicitation-url'; key: string }
  | { kind: 'open-url'; url: string }
  | { kind: 'stop' }
  | { kind: 'add-agent' }
  | { kind: 'approve-topup'; requestId: string }
  | { kind: 'decline-topup'; requestId: string };

export interface PopoutActionPayload {
  sessionId: string;
  action: PopoutAction;
}

export function buildSessionSnapshot(
  sessionId: string,
  sessions: readonly Session[],
  transcripts: Record<string, ChatMessage[]>,
  status: SessionLiveStatus = IDLE_STATUS,
  removedAgentName: string | null = null,
): SessionSnapshotPayload {
  return {
    sessionId,
    session: sessions.find((s) => s.id === sessionId) ?? null,
    messages: transcripts[sessionId] ?? [],
    status,
    removedAgentName,
  };
}

/** `snapshot` cut to what a popout lacks when `sent` is the conversation it was sent last. */
export function changedSince(snapshot: SessionSnapshotPayload, sent: readonly ChatMessage[]): SessionSnapshotPayload {
  const held = new Set(sent);
  return {
    ...snapshot,
    messages: snapshot.messages.filter((message) => !held.has(message)),
    messageIds: snapshot.messages.map((message) => message.id),
  };
}

/**
 * The conversation after a snapshot, from the messages a popout holds; the unchanged ones stay the
 * same objects, so their rows are not drawn again. Null when the popout missed one: it asks again.
 */
export function messagesAfter(
  held: readonly ChatMessage[],
  { messages, messageIds }: Pick<SessionSnapshotPayload, 'messages' | 'messageIds'>,
): ChatMessage[] | null {
  if (!messageIds) return messages;
  const byId = new Map([...held, ...messages].map((message) => [message.id, message]));
  const next = messageIds.flatMap((id) => byId.get(id) ?? []);
  return next.length === messageIds.length ? next : null;
}
