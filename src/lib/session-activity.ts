import { runningTurnReplyIndexes } from './acp-events';
import type { ChatMessage } from '../types';

/** Explicit activity phase of one ACP session. */
export type SessionPhase =
  | 'starting'
  | 'preparing'
  | 'prompting'
  | 'background-turn'
  | 'background-tasks'
  | 'idle';

export interface SessionActivityInputs {
  isStarting: boolean;
  isRestarting?: boolean;
  isPreparing: boolean;
  isPrompting: boolean;
  isBackgroundTurn: boolean;
  hasBackgroundTasks: boolean;
}

/** Fast settle after `usage_update` when no tool is running or awaiting user input. */
export const USAGE_SETTLE_MS = 1_500;
/** Short idle settle after streamed assistant text stops with no running tool. */
export const TEXT_IDLE_SETTLE_MS = 5_000;
/** Long idle settle after tools/thoughts finish without text yet (covers slow reasoning pauses). */
export const TOOL_IDLE_SETTLE_MS = 45_000;
/** Grace window after Stop during a background turn before settling as cancelled. */
export const CANCEL_SETTLE_MS = 1_500;

const TURN_ACTIVE_PHASES: ReadonlySet<SessionPhase> = new Set([
  'starting',
  'preparing',
  'prompting',
  'background-turn',
]);

/** True when the agent itself owns an active turn (gates composer Stop/Queue, stall notice, unread marks). */
export function isTurnActivePhase(phase: SessionPhase): boolean {
  return TURN_ACTIVE_PHASES.has(phase);
}

/** True when the session belongs in the sidebar Working filter (active turns and background tasks). */
export function isWorkingInSidebar(phase: SessionPhase): boolean {
  return isTurnActivePhase(phase) || phase === 'background-tasks';
}

/** Derives the single phase of a session under strict precedence. */
export function sessionPhaseOf(inputs: SessionActivityInputs): SessionPhase {
  if (inputs.isStarting || inputs.isRestarting) return 'starting';
  if (inputs.isPreparing) return 'preparing';
  if (inputs.isPrompting) return 'prompting';
  if (inputs.isBackgroundTurn) return 'background-turn';
  if (inputs.hasBackgroundTasks) return 'background-tasks';
  return 'idle';
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasNonEmptyText(content: unknown): boolean {
  return isObject(content) && content.type === 'text' && typeof content.text === 'string' && content.text.length > 0;
}

/**
 * True when a `session/update` payload can start an unsolicited `background-turn`.
 * Excludes `tool_call_update` so stdout updates for background shells from an earlier completed turn
 * never lock the composer or fire phantom completions.
 */
export function isBackgroundTurnStartUpdate(update: unknown): boolean {
  if (!isObject(update) || typeof update.sessionUpdate !== 'string') return false;
  switch (update.sessionUpdate) {
    case 'tool_call':
    case 'plan':
      return true;
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
      return hasNonEmptyText(update.content);
    default:
      return false;
  }
}

/** True when a `session/update` represents live agent work that refreshes an active background turn. */
export function isLiveWorkUpdate(update: unknown): boolean {
  if (!isObject(update) || typeof update.sessionUpdate !== 'string') return false;
  return update.sessionUpdate === 'tool_call_update' || isBackgroundTurnStartUpdate(update);
}

/**
 * True when `update` is a `tool_call_update` targeting a tool inside an open reply of the current turn
 * (ignoring stdout/status updates for background shells launched in earlier completed turns).
 */
export function isOpenTurnToolUpdate(messages: readonly ChatMessage[], update: unknown): boolean {
  if (!isObject(update) || update.sessionUpdate !== 'tool_call_update' || typeof update.toolCallId !== 'string') {
    return false;
  }
  const targetId = update.toolCallId;
  return runningTurnReplyIndexes(messages).some((index) =>
    messages[index]?.tools?.some((tool) => tool.id === targetId),
  );
}

/** True when any open reply in the current turn still has a tool with `status === 'running'`. */
export function hasOpenRunningTool(messages: readonly ChatMessage[]): boolean {
  for (const index of runningTurnReplyIndexes(messages)) {
    if (messages[index]?.tools?.some((tool) => tool.status === 'running')) return true;
  }
  return false;
}

function hasOpenAssistantText(messages: readonly ChatMessage[]): boolean {
  for (const index of runningTurnReplyIndexes(messages)) {
    if (messages[index]?.content.trim().length > 0) return true;
  }
  return false;
}

/**
 * Delay before settling an active unsolicited `background-turn`, or `null` to hold indefinitely
 * (while a tool is still running in an open reply or user input is awaited).
 */
export function backgroundTurnSettleMs(
  messages: readonly ChatMessage[],
  update: unknown,
  isAwaiting: boolean,
): number | null {
  if (isAwaiting || hasOpenRunningTool(messages)) return null;
  if (isObject(update) && update.sessionUpdate === 'usage_update') return USAGE_SETTLE_MS;
  if (isObject(update) && update.sessionUpdate === 'agent_message_chunk' && hasOpenAssistantText(messages)) {
    return TEXT_IDLE_SETTLE_MS;
  }
  return TOOL_IDLE_SETTLE_MS;
}
