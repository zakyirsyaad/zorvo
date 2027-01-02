import { useCallback, useEffect, useRef, useState } from 'react';
import { withAnswerUndone } from '../../lib/next-step-part';
import {
  applyAcpUpdate,
  applyPermissionRequest,
  applyReplayUpdate,
  cancelPermissionRequest,
  closeImportedTurn,
  closeTurn,
  isCompactionCompleted,
  markEmptyCommandReply,
  noteModeChange,
  pendingCardsInTurn,
  reopenPermissionCard,
  resolvePermissionCard,
  settlePermissionCards,
  withNote,
  type PermissionRequestPayload,
} from '../../lib/acp-events';
import {
  acceptPromptMessage,
  applyAcpV2Update,
  applyReplayV2Update,
  clearPendingPrompts,
  clearWorkCancel,
} from '../../lib/acp-v2-events';
import { applyV2PermissionRequest, permissionToolUpdate } from '../../lib/acp-v2-permission';
import { changesToApply, NO_CHOICES, picksInUse, type AcpChange, type AcpChoices, type AgentOptions } from '../../lib/acp-draft';
import { findCard, titleFromPrompt, titleSourceFor, userMessage, withoutMessage } from '../../lib/session-helpers';
import {
  backgroundTurnSettleMs,
  CANCEL_SETTLE_MS,
  TOOL_IDLE_SETTLE_MS,
  isBackgroundTurnStartUpdate,
  isLiveWorkUpdate,
  isOpenTurnToolUpdate,
} from '../../lib/session-activity';
import { createId } from '../../lib/ids';
import { applyChildSessionUpdate, childIdOf, type ChildSessionTaskState } from '../../lib/child-session-tasks';
import { withChildChat, withOpenCodeChild, withV2Child, type ChildChats } from '../../lib/child-chat';
import {
  applyV2RuntimeUpdate,
  emptyV2Runtime,
  hasV2BackgroundWork,
  type V2SessionRuntime,
} from '../../lib/acp-v2-state';
import { AGENT_EXITED_REASON, cleanReason, type NotStarted } from '../../lib/workers';
import { toCommands, useAcpSessions, type AcpOptions, type AcpSessionInfo, type TurnResult } from '../useAcpSessions';
import { useLatest } from '../useLatest';
import { useBatchedUpdates } from '../useBatchedUpdates';
import { useAgentFailures } from '../useAgentFailures';
import { qwenErrorDetail } from '../../lib/qwen-api-error';
import type { AgentProfile, ChatMessage, ElicitationCard, Session, WorkerTurnEnd } from '../../types';
import { parseAuthRequired, type AuthMethod } from '../../lib/acp-auth';
import { isSessionGoneError, isUnknownSessionError, SESSION_ENDED } from '../../lib/acp-load-error';
import { toolsRoleOf } from '../../lib/workers';
import { isToolsContextTitle, withToolsContext, type ToolsNote } from '../../lib/agent-tools-context';
import {
  commandTurnFor,
  commandTurnSettleMs,
  isUnfinished,
  withAgentUpdate,
  withChildToolsEnded,
  withChildUpdate,
  type CommandTurn,
} from '../../lib/command-turns';
import { asksUserNext } from '../../lib/next-step';
import { suggestionOfUpdate } from '../../lib/prompt-suggestion';
import { isSlashCommand } from '../../lib/slash-commands';
import { writeConversationHandoff } from '../../lib/session-handoff';
import { applyElicitation, completeElicitation, dismissPendingElicitations, ELICITATION_GONE, isAwaitingUser } from '../../lib/acp-elicitation';
import { useContinuedChildren } from './useContinuedChildren';
import { elicitationActions, type InFlightAnswer } from './elicitation-actions';
import { isOldPrivateError, OLD_PRIVATE_SESSION_NOTE } from '../../lib/old-private-session';
import { isCommandsUpdate, sessionTitleOf, turnEndNotice } from './update-readers';
import { createTurnCheckpoint } from '../../lib/turn-checkpoints';

/** The message a session starts (or resumes) with. */
export interface FirstMessage {
  text: string;
  attachments?: readonly string[];
  /** Sent to the agent ahead of the text but not shown: what a rewound session's fresh agent is handed. */
  context?: string;
  /** Marks the user message that is added, as a task sent to a running worker is marked. */
  marks?: Pick<ChatMessage, 'delegationTask' | 'continuedFrom'>;
}

export type AttentionReason = 'needs-answer' | 'finished' | 'failed';

function withPendingPrompt(message: ChatMessage): ChatMessage {
  const { acpMessageId: _id, ...rest } = message;
  return { ...rest, acpPending: true, acpOptimistic: true };
}

/** Notices and saved notes use Zorvo's wording because agent errors can include sign-in details. */
function promptRejectionNotice(error: string): string {
  if (error === SESSION_ENDED) return SESSION_ENDED;
  if (parseAuthRequired(error)) return 'Sign in to send the rejected message again.';
  // A malformed success response can also leave insertion unconfirmed.
  return 'The agent did not confirm this message. Check the conversation before trying again.';
}

/** How a turn that came back normally ended, with the agent's own words when it failed. */
function settledEnd(stopReason: string | undefined, notice: string | null, error: string | undefined) {
  if (stopReason === 'cancelled') return { how: 'cancelled' as const };
  if (!notice) return { how: 'finished' as const };
  const reason = error ? cleanReason(error) : '';
  // The backend's own sentence for an agent that died mid-turn: its exit event comes after the turn is closed.
  if (reason === AGENT_EXITED_REASON) return { how: 'exited' as const };
  return reason === '' ? { how: 'failed' as const } : { how: 'failed' as const, reason };
}

export interface EngineDeps {
  sessions: readonly Session[];
  agents: readonly AgentProfile[];
  updateMessages: (sessionId: string, change: (prev: ChatMessage[]) => ChatMessage[]) => void;
  patchSession: (sessionId: string, patch: Partial<Session>) => void;
  reportError: (message: string) => void;
}

interface LaunchOptions {
  first?: FirstMessage;
  /** What the user picked in the composer before the agent ran. */
  choices: AcpChoices;
  /** False for a fork: it keeps the mode the user chose in the source session. */
  applySafeMode: boolean;
  /** "start" or "resume", for the error message. */
  action: string;
  /**
   * The agent could not open the session, and the caller made its record: it
   * undoes that record itself, so the session is not marked terminated and no
   * sign-in is tied to it.
   */
  onOpenError?: (error: unknown) => void;
  /** The user stopped the session before its first message went out: no refusal of the agent's. */
  onStopped?: () => void;
  /** The agent would not open the session until the user signs in; the launch still resolves true. */
  onSignInNeeded?: () => void;
}

export interface AcpEngineDeps extends EngineDeps {
  /** The agent needs the user's answer, or ended its turn: worth a notification when the user is away. */
  onAttention?: (sessionId: string, reason: AttentionReason) => void;
  /** Every end of a turn, once: finished, failed, cancelled, or the agent's exit. Not called after Zorvo's own stop. */
  onTurnSettled?: (sessionId: string, end: { how: WorkerTurnEnd; reason?: string; isBackgroundTurn?: boolean }) => void;
  /** The user's End agent took effect: called just before the turn end or exit it causes settles. */
  onAgentEnded?: (sessionId: string) => void;
  /** A prompt is about to go out for the session, by any route: a send, a resume, a retry. */
  onPromptStarted?: (sessionId: string) => void;
  /** That prompt became no turn, so no turn end follows: stopped before it went out, or refused by the agent. */
  onPromptUnsent?: (sessionId: string, how: 'cancelled' | 'refused') => void;
  /** A session was started, but its first message became no turn: no turn end follows for whoever waits on it. */
  onNotStarted?: (sessionId: string, why: NotStarted) => void;
  /** The agent refused to start, or to answer, until the user signs in: the ways it offers and the unsent message. */
  onAuthRequired: (session: Pick<Session, 'id' | 'profileId' | 'cwd'>, methods: AuthMethod[], unsent?: FirstMessage) => void;
  /** Called with what an agent offers when one of its sessions opens or its commands change. */
  rememberOptions: (profileId: string, options: Partial<AgentOptions>) => void;
  /** Each session's conversation: handed to a fresh ACP session that does not have it. */
  transcripts?: Readonly<Record<string, ChatMessage[]>>;
  /**
   * A turn ended with the agent's error (an error that no longer applies comes as null, once the user
   * sends again). Without it the error is reported as a plain notice and there is nothing to try again.
   */
  onTurnFailed?: (sessionId: string, error: string | null) => void;
  /** Writes the session's transcript in a moment rather than at its next interval: a turn ended, or the agent asks the user. */
  saveSoon?: (sessionId: string) => void;
  /**
   * Why a retry must not prompt the agent now, or null. A retry sends without the
   * composer, so the same one-at-a-time rule that blocks Send applies here.
   */
  promptBlockedReason?: (sessionId: string) => string | null;
}

/**
 * Sessions whose agent speaks the Agent Client Protocol: structured updates
 * become chat messages, permission requests become cards with the agent's own
 * choices, and modes and config options are changed live.
 */
export function useAcpEngine({
  sessions,
  agents,
  updateMessages,
  patchSession,
  reportError,
  rememberOptions,
  onAuthRequired,
  onAttention,
  onTurnSettled,
  onAgentEnded,
  onPromptStarted,
  onPromptUnsent,
  onNotStarted,
  transcripts,
  onTurnFailed,
  saveSoon,
  promptBlockedReason,
}: AcpEngineDeps) {
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [preparing, setPreparing] = useState<ReadonlySet<string>>(new Set());
  const preparingRef = useRef(new Set<string>());
  const markPreparing = useCallback((sessionId: string, isPreparing: boolean) => {
    if (isPreparing) preparingRef.current.add(sessionId);
    else preparingRef.current.delete(sessionId);
    setPreparing((prev) => {
      if (isPreparing === prev.has(sessionId)) return prev;
      const next = new Set(prev);
      if (isPreparing) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);
  // Sessions running an unsolicited background turn (updates arriving outside a `session/prompt`).
  const [backgroundTurns, setBackgroundTurns] = useState<ReadonlySet<string>>(new Set());
  const backgroundTurnsRef = useRef(new Set<string>());
  // Live child subagents pushed via `opencode/session/child_update`, per app session.
  const [childTasks, setChildTasks] = useState<Readonly<Record<string, ChildSessionTaskState>>>({});
  const clearChildTasks = useCallback((sessionId: string) => {
    setChildTasks((prev) => {
      if (!(sessionId in prev)) return prev;
      const { [sessionId]: _cleared, ...rest } = prev;
      return rest;
    });
  }, []);
  // ACP v2 side state: announced child sessions and the latest background snapshot per session.
  const [v2Runtime, setV2Runtime] = useState<Readonly<Record<string, V2SessionRuntime>>>({});
  const clearV2Runtime = useCallback((sessionId: string) => {
    setV2Runtime((prev) => {
      if (!(sessionId in prev)) return prev;
      const { [sessionId]: _cleared, ...rest } = prev;
      return rest;
    });
  }, []);
  // The message each session's agent predicts next, until work starts again. In memory only: it answers this turn.
  const [promptSuggestions, setPromptSuggestions] = useState<Readonly<Record<string, string>>>({});
  const suggestPrompt = useCallback((sessionId: string, text: string | null) => {
    setPromptSuggestions((prev) => {
      if ((prev[sessionId] ?? null) === text) return prev;
      const { [sessionId]: _old, ...rest } = prev;
      return text === null ? rest : { ...rest, [sessionId]: text };
    });
  }, []);
  // What each child session thinks, does and writes, for its tab beside the chat. Memory only, like the two above.
  const [childChats, setChildChats] = useState<Readonly<Record<string, ChildChats>>>({});
  const changeChildChat = useCallback((key: string, change: (prev: ChatMessage[]) => ChatMessage[]) => {
    const [sessionId, childId] = JSON.parse(key) as [string, string];
    setChildChats((prev) => {
      const current = prev[sessionId] ?? {};
      const next = withChildChat(current, childId, change);
      return next === current ? prev : { ...prev, [sessionId]: next };
    });
  }, []);
  // A child streams as fast as the agent itself: its chunks land once a frame too.
  const childQueue = useBatchedUpdates(changeChildChat);
  const clearChildChats = useCallback(
    (sessionId: string) => {
      childQueue.flush();
      setChildChats((prev) => {
        if (!(sessionId in prev)) return prev;
        const { [sessionId]: _cleared, ...rest } = prev;
        return rest;
      });
    },
    [childQueue],
  );
  const backgroundTurnSinceRef = useRef(new Map<string, number>());
  const backgroundTurnCancelRef = useRef(new Set<string>());
  const backgroundTurnTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pendingBgUpdatesRef = useRef(new Map<string, unknown[]>());
  // The last command of each session whose agent answers the prompt before it works on it.
  const commandTurnsRef = useRef(new Map<string, CommandTurn>());
  const clearBackgroundTimer = useCallback((sessionId: string) => {
    const timer = backgroundTurnTimersRef.current.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      backgroundTurnTimersRef.current.delete(sessionId);
    }
  }, []);
  const markBackgroundTurn = useCallback((sessionId: string, isActive: boolean) => {
    if (isActive) {
      backgroundTurnsRef.current.add(sessionId);
      if (!backgroundTurnSinceRef.current.has(sessionId)) {
        backgroundTurnSinceRef.current.set(sessionId, Date.now());
      }
    } else {
      backgroundTurnsRef.current.delete(sessionId);
      backgroundTurnSinceRef.current.delete(sessionId);
    }
    setBackgroundTurns((prev) => {
      if (isActive === prev.has(sessionId)) return prev;
      const next = new Set(prev);
      if (isActive) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);
  useEffect(() => {
    const timers = backgroundTurnTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);
  const agentFailures = useAgentFailures();
  const settleBackgroundTurnRef = useRef<(sessionId: string, how: 'finished' | 'cancelled') => void>(() => {});
  const armBackgroundSettle = useCallback(
    (sessionId: string, delayMs: number, how: 'finished' | 'cancelled') => {
      clearBackgroundTimer(sessionId);
      backgroundTurnTimersRef.current.set(
        sessionId,
        setTimeout(() => {
          backgroundTurnTimersRef.current.delete(sessionId);
          settleBackgroundTurnRef.current(sessionId, how);
        }, delayMs),
      );
    },
    [clearBackgroundTimer],
  );
  // An agent streams many updates per second: they apply once a frame, still in order.
  // Background-turn settle timers are scheduled here, after React's state updater finishes.
  const queued = useBatchedUpdates(updateMessages, (sessionId, next) => {
    const batch = pendingBgUpdatesRef.current.get(sessionId);
    if (!batch?.length) return;
    pendingBgUpdatesRef.current.delete(sessionId);
    if (!backgroundTurnsRef.current.has(sessionId)) return;
    const relevant = batch.filter((u) => {
      const kind = typeof u === 'object' && u !== null ? (u as Record<string, unknown>).sessionUpdate : undefined;
      return kind === 'tool_call_update' ? isOpenTurnToolUpdate(next, u) : true;
    });
    if (relevant.length === 0) return;
    const command = commandTurnsRef.current.get(sessionId);
    // Its subagent works until OpenCode says it ended, whatever Stop was pressed meanwhile.
    if (command?.isChildWorking) {
      clearBackgroundTimer(sessionId);
      return;
    }
    if (backgroundTurnCancelRef.current.has(sessionId)) {
      if (relevant.some(isLiveWorkUpdate)) armBackgroundSettle(sessionId, CANCEL_SETTLE_MS, 'cancelled');
      return;
    }
    const last = relevant[relevant.length - 1];
    const delay = command
      ? commandTurnSettleMs(command, next, last, isAwaitingUser(next))
      : backgroundTurnSettleMs(next, last, isAwaitingUser(next));
    if (delay === null) clearBackgroundTimer(sessionId);
    else armBackgroundSettle(sessionId, delay, 'finished');
  });
  /**
   * A change that is not a streamed chunk (the user answered, the turn ended):
   * land what the agent already sent first, then apply this at once.
   */
  const updateNow = (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => {
    queued.flush();
    updateMessages(sessionId, updater);
  };
  // Sessions the app stopped (deleted, or stopped while starting): their late
  // events must not write a transcript back, and a start still in flight must
  // end the agent as soon as it is up.
  const stoppedRef = useRef(new Set<string>());
  // When the user pressed Stop in each session's current turn, until the turn ends: an
  // agent waiting on a stuck tool may never end it, and the chat then offers End agent.
  const [stopAsked, setStopAsked] = useState<Record<string, number>>({});
  // Sessions whose running turn the user ended with End agent, until that turn settles, the agent exits or the session stops.
  const endAgentAsked = useRef(new Set<string>());
  // Sessions with a turn running that no turn end or exit has settled yet. A ref, not state: both
  // events can reach the page before React renders, and `acp.isBusy` would still read the old render.
  const unsettledTurn = useRef(new Set<string>());
  /** The message of each session that waits for its pre-turn checkpoint, and those the user stopped meanwhile. */
  const awaitingCheckpoint = useRef(new Map<string, string>());
  const stoppedBeforeSend = useRef(new Set<string>());
  // Sessions whose turn an exit settled first: the turn end that follows settles nothing again.
  const settledByExit = useRef(new Set<string>());
  const forgetStopAsked = (sessionId: string) =>
    setStopAsked((prev) => {
      if (!(sessionId in prev)) return prev;
      const { [sessionId]: _asked, ...rest } = prev;
      return rest;
    });
  // Sessions whose `session/load` replay is still streaming: their user chunks
  // open a turn instead of landing in the agent's current reply.
  const replayingRef = useRef(new Set<string>());
  // Each session in a replayed tree has its own marker. A child's current
  // grants come from its immediate parent's feed, after that parent's marker.
  const childMarkers = useRef(new Map<string, Set<string>>());
  const protocolRef = useRef(new Map<string, 'v1' | 'v2'>());
  // Each session's launch token: a newer launch (or a stop) replaces it, so a
  // continuation that settles later can tell it was superseded and must not
  // touch the session, which may belong to another launch by then.
  const launchGenRef = useRef(new Map<string, number>());
  const bumpLaunchGen = (sessionId: string) => {
    const gen = (launchGenRef.current.get(sessionId) ?? 0) + 1;
    launchGenRef.current.set(sessionId, gen);
    return gen;
  };
  const isCurrentLaunch = (sessionId: string, gen: number) =>
    launchGenRef.current.get(sessionId) === gen;
  // Each session's latest prompt: an agent that refuses it for a sign-in hands it back to the composer.
  // `toolsContext`: the prompt also carried Zorvo's tools context for that path, which is not part of `context`.
  const lastPromptRef = useRef(new Map<string, { message: ChatMessage; context?: string; toolsContext?: ToolsNote }>());
  // The prompt of each session's last turn that failed with an error: what "Try again" sends.
  const failedPromptRef = useRef(new Map<string, { message: ChatMessage; context?: string }>());
  // Hidden context a refused prompt carried (a rewound session's conversation): it goes out with the next message.
  // Sessions with Zorvo's tools that have not been told of them since they last opened, by the way they reach them.
  const toolsContextDueRef = useRef(new Map<string, ToolsNote>());
  // The note each session is due again after a compaction, by the way it reaches Zorvo's tools.
  const toolsNoteRef = useRef(new Map<string, ToolsNote>());
  const unsentContextRef = useRef(new Map<string, string>());
  // The picks a session was opened with when its agent refused to open it until the user signs in.
  const refusedChoicesRef = useRef(new Map<string, AcpChoices>());
  // What the user picked for each session, at its launch and since: a retry in a fresh agent runs on it again.
  const picksRef = useRef(new Map<string, AcpChoices>());
  const notePick = (sessionId: string, pick: Partial<AcpChoices>) => {
    const picks = picksRef.current.get(sessionId) ?? NO_CHOICES;
    picksRef.current.set(sessionId, { ...picks, ...pick, config: { ...picks.config, ...pick.config } });
  };
  // Elicitation answers on their way, with the card each came from (never what the user typed).
  const elicitationsInFlightRef = useRef(new Map<string, InFlightAnswer>());
  const ctx = (sessionId: string) => ({ sessionId, now: Date.now(), createId });
  const isStopped = (sessionId: string) => stoppedRef.current.has(sessionId);
  const unlessStopped =
    <A extends unknown[]>(handle: (sessionId: string, ...args: A) => void) =>
    (sessionId: string, ...args: A) => {
      if (!isStopped(sessionId)) handle(sessionId, ...args);
    };

  const dropBackgroundTurn = (sessionId: string) => {
    clearBackgroundTimer(sessionId);
    pendingBgUpdatesRef.current.delete(sessionId);
    backgroundTurnCancelRef.current.delete(sessionId);
    markBackgroundTurn(sessionId, false);
  };

  /** A turn outside any prompt begins. */
  const openBackgroundTurn = (sessionId: string) => {
    unsettledTurn.current.add(sessionId);
    settledByExit.current.delete(sessionId);
    suggestPrompt(sessionId, null);
    markBackgroundTurn(sessionId, true);
  };

  /** Keeps an update until its batch lands, when the turn's settle timer is set from it. */
  const noteBackgroundUpdate = (sessionId: string, update: unknown) => {
    const list = pendingBgUpdatesRef.current.get(sessionId);
    if (list) list.push(update);
    else pendingBgUpdatesRef.current.set(sessionId, [update]);
  };

  /**
   * Takes an update of the child session that runs the user's command: its work is the command's reply,
   * so it goes into the chat. False for any other child, which is a background agent.
   */
  const takeCommandChildUpdate = (sessionId: string, childUpdate: unknown): boolean => {
    const command = commandTurnsRef.current.get(sessionId);
    const taken = command && withChildUpdate(command, childUpdate);
    if (!taken) return false;
    const { turn, update, hasFailed = false } = taken;
    const { childId } = turn;
    if (command.isChildWorking && !turn.isChildWorking && childId) {
      // Its last words land first, and do not set how long the turn waits: the agent's own report is next.
      updateNow(sessionId, (prev) => withChildToolsEnded(prev, childId, hasFailed));
      pendingBgUpdatesRef.current.delete(sessionId);
    }
    commandTurnsRef.current.set(sessionId, turn);
    const isIdle = !acp.isBusy(sessionId) && !preparingRef.current.has(sessionId);
    if (isIdle && turn.isChildWorking && !backgroundTurnsRef.current.has(sessionId)) openBackgroundTurn(sessionId);
    if (update !== undefined) {
      agentFailures.observe(sessionId, update);
      if (backgroundTurnsRef.current.has(sessionId)) noteBackgroundUpdate(sessionId, update);
      queued.update(sessionId, (prev) => applyAcpUpdate(prev, update, ctx(sessionId)));
    } else if (backgroundTurnsRef.current.has(sessionId)) {
      if (turn.isChildWorking) clearBackgroundTimer(sessionId);
      // The agent reports on the child's result next.
      else if (backgroundTurnCancelRef.current.has(sessionId)) armBackgroundSettle(sessionId, CANCEL_SETTLE_MS, 'cancelled');
      else armBackgroundSettle(sessionId, TOOL_IDLE_SETTLE_MS, 'finished');
    }
    return true;
  };

  const updateChildChat = (sessionId: string, childId: string, change: (prev: ChatMessage[]) => ChatMessage[]) =>
    childQueue.update(JSON.stringify([sessionId, childId]), change);

  /** Folds what a child session of OpenCode's did, as the agent sends it or as Zorvo read it. */
  const applyChildUpdate = (sessionId: string, childUpdate: unknown) => {
    const now = Date.now();
    const childId = childIdOf(childUpdate);
    if (childId !== undefined) updateChildChat(sessionId, childId, (prev) => withOpenCodeChild(prev, childUpdate, ctx(sessionId)));
    setChildTasks((prev) => {
      const current = prev[sessionId]?.tasks ?? [];
      const next = applyChildSessionUpdate(current, childUpdate, now);
      if (next === current) return prev;
      return { ...prev, [sessionId]: { tasks: next, asOf: now } };
    });
  };

  const continuedChildren = useContinuedChildren({
    onReport: applyChildUpdate,
    onHistory: (sessionId, childId, messages) => updateChildChat(sessionId, childId, () => messages),
    onLost: (sessionId, childId) =>
      setChildTasks((prev) => {
        const current = prev[sessionId];
        return current ? { ...prev, [sessionId]: { ...current, tasks: current.tasks.filter((task) => task.id !== childId) } } : prev;
      }),
  });

  const updateRuntime = (sessionId: string, update: unknown, childSessionId?: string) => {
    const now = Date.now();
    setV2Runtime((prev) => {
      const current = prev[sessionId] ?? emptyV2Runtime();
      const next = applyV2RuntimeUpdate(current, update, { now, childSessionId });
      return next === current ? prev : { ...prev, [sessionId]: next };
    });
  };

  const acp = useAcpSessions({
    onUpdate: unlessStopped((sessionId, update: unknown, protocol?: 'v1' | 'v2', childSessionId?: string) => {
      if (protocol) protocolRef.current.set(sessionId, protocol);
      const version = protocol ?? protocolRef.current.get(sessionId) ?? 'v1';
      const suggestion = suggestionOfUpdate(update);
      if (suggestion !== undefined) {
        // One that comes during a turn answers the turn before it.
        const isCurrent = !childSessionId && !replayingRef.current.has(sessionId) && !unsettledTurn.current.has(sessionId);
        if (isCurrent) suggestPrompt(sessionId, suggestion);
        return;
      }
      if (version === 'v2' || childSessionId) {
        const record = typeof update === 'object' && update !== null ? update as Record<string, unknown> : {};
        const markers = childMarkers.current.get(sessionId);
        if (record.sessionUpdate === 'replay_complete') {
          if (childSessionId) markers?.add(childSessionId);
          else replayingRef.current.delete(sessionId);
          return;
        }
        const historical = childSessionId ? markers && !markers.has(childSessionId) : replayingRef.current.has(sessionId);
        if (historical && record.sessionUpdate === 'subagent_update') {
          const { capabilities: _grants, state: _state, ...history } = record;
          updateRuntime(sessionId, history, childSessionId);
        } else {
          updateRuntime(sessionId, update, childSessionId);
          if (childSessionId) updateChildChat(sessionId, childSessionId, (prev) => withV2Child(prev, update, ctx(sessionId)));
        }
        if (childSessionId) return;
        if (record.sessionUpdate === 'state_update' && typeof record.state === 'string') {
          if (record.state === 'unknown') {
            // Lost observability is not a completion. Retain pending prompts and questions.
            unsettledTurn.current.delete(sessionId);
          } else if (record.state !== 'idle') {
            suggestPrompt(sessionId, null);
            unsettledTurn.current.add(sessionId);
            settledByExit.current.delete(sessionId);
          }
        }
      }
      const title = sessionTitleOf(update);
      if (title) {
        // A title cut from Zorvo's hidden note is not the agent's summary: the name from the first message stays.
        if (isToolsContextTitle(title)) return;
        // The agent's own title (e.g. a summary) beats one cut from the first
        // prompt, but never a name the user gave; it is held to the same
        // one-line, bounded shape.
        const isNamedByUser = sessions.find((s) => s.id === sessionId)?.namedByUser === true;
        if (!isNamedByUser) {
          const name = titleFromPrompt(title);
          patchSession(sessionId, { name, titleSource: titleSourceFor(title, name) });
        }
        // Not a return: OpenCode rides its compaction and retry extensions on the
        // same update type, and they still need the reducer and the failure watch.
      }
      if (isCommandsUpdate(update)) {
        const profileId = sessions.find((s) => s.id === sessionId)?.profileId;
        if (profileId) rememberOptions(profileId, { commands: toCommands(update.availableCommands) });
        return;
      }
      if (!replayingRef.current.has(sessionId) && agentFailures.observe(sessionId, update)) {
        void qwenErrorDetail(sessionId, acp.busySinceOf(sessionId)).then((detail) => {
          if (detail && !isStopped(sessionId)) agentFailures.addDetail(sessionId, detail);
        });
      }
      const isReplaying = replayingRef.current.has(sessionId);
      if (version === 'v1' && !isReplaying) continuedChildren.noteUpdate(sessionId, update);
      const isIdleForBackground =
        version === 'v1' &&
        !isReplaying &&
        !startingRef.current.has(sessionId) &&
        !preparingRef.current.has(sessionId) &&
        !acp.isBusy(sessionId);
      const command = commandTurnsRef.current.get(sessionId);
      if (command && !isReplaying) commandTurnsRef.current.set(sessionId, withAgentUpdate(command, update));
      if (isIdleForBackground) {
        if (backgroundTurnsRef.current.has(sessionId)) {
          const isUsage =
            typeof update === 'object' && update !== null && (update as Record<string, unknown>).sessionUpdate === 'usage_update';
          // A held command's note, compaction or retry counts too: it says how much longer to wait.
          if (isLiveWorkUpdate(update) || isUsage || command?.isHeld) noteBackgroundUpdate(sessionId, update);
        } else if (isBackgroundTurnStartUpdate(update)) {
          openBackgroundTurn(sessionId);
          noteBackgroundUpdate(sessionId, update);
        }
      }
      if (!replayingRef.current.has(sessionId) && isCompactionCompleted(update)) {
        const note = toolsNoteRef.current.get(sessionId);
        if (note) toolsContextDueRef.current.set(sessionId, note);
      }
      queued.update(sessionId, (prev) => {
        const updateCtx = ctx(sessionId);
        if (version === 'v2') {
          return isReplaying
            ? applyReplayV2Update(prev, update, updateCtx)
            : applyAcpV2Update(prev, update, updateCtx);
        }
        return isReplaying
          ? applyReplayUpdate(prev, update, updateCtx)
          : applyAcpUpdate(prev, update, updateCtx);
      });
    }),
    onPromptAccepted: unlessStopped((sessionId, messageId: string, localMessageId?: string) => {
      if ((protocolRef.current.get(sessionId) ?? 'v1') !== 'v2') return;
      updateNow(sessionId, (prev) => acceptPromptMessage(prev, messageId, localMessageId));
    }),
    onPromptRejected: unlessStopped((sessionId, localMessageId: string, result: TurnResult, standalone: boolean) => {
      const current = lastPromptRef.current.get(sessionId)?.message.id === localMessageId;
      const alreadyFailed = failedPromptRef.current.get(sessionId)?.message.id === localMessageId;
      const notice = result.error === undefined ? undefined : promptRejectionNotice(result.error);
      updateNow(sessionId, (prev) => {
        const cleared = clearPendingPrompts(prev, localMessageId);
        // A pre-insertion hook can reach idle before the prompt error arrives.
        // Explain it beside that message, leaving newer work and retry notices alone.
        if (current || alreadyFailed || !notice || cleared === prev) return cleared;
        const note = {
          key: `prompt-rejected:${localMessageId}`,
          tone: 'warning' as const,
          text: notice,
        };
        return cleared.flatMap((m) => m.id === localMessageId
          ? withNote([m], note, { sessionId, now: m.timestamp, createId })
          : m);
      });
      if (current && standalone) {
        // A blank rejection is still a failure. Only cancellation omits the error.
        finishTurn(sessionId, result.error?.trim() === '' ? { ...result, error: notice } : result);
      } else if (current && notice) reportError(notice);
    }),
    onChildUpdate: unlessStopped((sessionId, childUpdate: unknown) => {
      const childId = childIdOf(childUpdate);
      if (childId !== undefined) continuedChildren.noteReported(sessionId, childId);
      if (takeCommandChildUpdate(sessionId, childUpdate)) return;
      applyChildUpdate(sessionId, childUpdate);
    }),
    onPermission: unlessStopped((sessionId, request: PermissionRequestPayload) => {
      if (backgroundTurnsRef.current.has(sessionId)) clearBackgroundTimer(sessionId);
      // A permission can be the first event, even on a resume that ultimately fails.
      if (request.protocol === 'v2') protocolRef.current.set(sessionId, 'v2');
      const v2 = protocolRef.current.get(sessionId) === 'v2';
      if (v2 && request.childSessionId) {
        const patch = permissionToolUpdate(request);
        const childId = request.childSessionId;
        if (patch) {
          updateRuntime(sessionId, patch, childId);
          updateChildChat(sessionId, childId, (prev) => withV2Child(prev, patch, ctx(sessionId)));
        }
      }
      const apply = v2 ? applyV2PermissionRequest : applyPermissionRequest;
      updateNow(sessionId, (prev) => apply(prev, request, ctx(sessionId)));
      saveSoon?.(sessionId);
      onAttention?.(sessionId, 'needs-answer');
    }),
    onElicitation: unlessStopped((sessionId, card: ElicitationCard) => {
      if (backgroundTurnsRef.current.has(sessionId)) clearBackgroundTimer(sessionId);
      updateNow(sessionId, (prev) => applyElicitation(prev, card, ctx(sessionId)));
      saveSoon?.(sessionId);
      onAttention?.(sessionId, 'needs-answer');
    }),
    onElicitationComplete: unlessStopped((sessionId, key: string) => {
      updateNow(sessionId, (prev) => completeElicitation(prev, key));
    }),
    onPermissionCancelled: unlessStopped((sessionId, requestId: string | number) => {
      updateNow(sessionId, (prev) => cancelPermissionRequest(prev, requestId));
    }),
    onElicitationCancelled: unlessStopped((sessionId, key: string) => {
      updateNow(sessionId, (prev) => dismissPendingElicitations(prev, new Set([key])));
    }),
    onTurnEnd: unlessStopped((sessionId, result: TurnResult) => finishTurn(sessionId, result)),
    onExit: unlessStopped((sessionId, code: number | null) => {
      const endedATurn = unsettledTurn.current.delete(sessionId);
      const wasEnded = endAgentAsked.current.delete(sessionId);
      if (wasEnded) onAgentEnded?.(sessionId);
      dropBackgroundTurn(sessionId);
      commandTurnsRef.current.delete(sessionId);
      clearChildTasks(sessionId);
      clearV2Runtime(sessionId);
      clearChildChats(sessionId);
      continuedChildren.forget(sessionId);
      markPreparing(sessionId, false);
      suggestPrompt(sessionId, null);
      agentFailures.clear(sessionId);
      forgetStopAsked(sessionId);
      updateNow(sessionId, (prev) => closeTurn(clearPendingPrompts(prev)));
      saveSoon?.(sessionId);
      elicitations.abandon(sessionId);
      patchSession(sessionId, { status: 'terminated', endedAt: Date.now(), exitCode: code });
      if (endedATurn) {
        settledByExit.current.add(sessionId);
        onTurnSettled?.(sessionId, { how: wasEnded ? 'cancelled' : 'exited' });
      }
    }),
    onError: reportError,
  });

  function finishTurn(sessionId: string, { stopReason, error }: TurnResult) {
    // End agent is the user's own stop: its turn end reads cancelled, not failed or exited.
    const wasEnded = endAgentAsked.current.delete(sessionId);
    if (wasEnded) onAgentEnded?.(sessionId);
    const alreadySettled = settledByExit.current.delete(sessionId);
    dropBackgroundTurn(sessionId);
    const command = commandTurnsRef.current.get(sessionId);
    if (command && isUnfinished(command) && !wasEnded && !alreadySettled && !error && stopReason === 'end_turn') {
      holdCommandTurn(sessionId, command);
      return;
    }
    // A command that failed runs nowhere: a subagent that starts later is not its own.
    if (error) commandTurnsRef.current.delete(sessionId);
    unsettledTurn.current.delete(sessionId);
    agentFailures.clear(sessionId);
    forgetStopAsked(sessionId);
    const pendingPrompt = lastPromptRef.current.get(sessionId);
    const emptyCommandId =
      !wasEnded &&
      !error &&
      stopReason === 'end_turn' &&
      pendingPrompt &&
      goesAsTyped(sessionId, pendingPrompt.message)
        ? pendingPrompt.message.id
        : undefined;
    const isV2 = protocolRef.current.get(sessionId) === 'v2';
    updateNow(sessionId, (prev) => {
      const closed = closeTurn(prev, Date.now(), error ? undefined : stopReason, isV2);
      return emptyCommandId ? markEmptyCommandReply(closed, emptyCommandId) : closed;
    });
    saveSoon?.(sessionId);
    const authMethods = parseAuthRequired(error);
    if (authMethods) {
      onTurnSettled?.(sessionId, { how: 'failed' });
      handBackForSignIn(sessionId, authMethods);
      return;
    }
    const sent = lastPromptRef.current.get(sessionId);
    lastPromptRef.current.delete(sessionId);
    if (error && sent) {
      failedPromptRef.current.set(sessionId, sent);
      // `acp.prompt` returns on write, so the turn may have failed before the agent read
      // anything: the tools context is due again, for the retry or the next message.
      if (sent.toolsContext) toolsContextDueRef.current.set(sessionId, sent.toolsContext);
    } else failedPromptRef.current.delete(sessionId);
    const notice = turnEndNotice(stopReason, error);
    // Written before anything else reacts, so the end is recorded even if a reaction throws.
    if (!alreadySettled) onTurnSettled?.(sessionId, wasEnded ? { how: 'cancelled' } : settledEnd(stopReason, notice, error));
    if (error && onTurnFailed) onTurnFailed(sessionId, error);
    else if (notice) reportError(notice);
    // A turn the user cancelled needs no notification: they were there.
    if (stopReason !== 'cancelled') onAttention?.(sessionId, notice ? 'failed' : 'finished');
  }

  /** The prompt of a command was answered before the work began or ended: the turn goes on until it settles. */
  const holdCommandTurn = (sessionId: string, command: CommandTurn) => {
    // The agent took the command, so there is nothing to send again.
    lastPromptRef.current.delete(sessionId);
    failedPromptRef.current.delete(sessionId);
    commandTurnsRef.current.set(sessionId, { ...command, isHeld: true });
    openBackgroundTurn(sessionId);
    if (!command.isChildWorking) armBackgroundSettle(sessionId, TOOL_IDLE_SETTLE_MS, 'finished');
  };

  settleBackgroundTurnRef.current = (sessionId, how) => {
    if (!backgroundTurnsRef.current.has(sessionId) || isStopped(sessionId)) return;
    const command = commandTurnsRef.current.get(sessionId);
    const isCommand = command?.isHeld === true;
    if (command) commandTurnsRef.current.set(sessionId, { ...command, isHeld: false });
    dropBackgroundTurn(sessionId);
    unsettledTurn.current.delete(sessionId);
    agentFailures.clear(sessionId);
    forgetStopAsked(sessionId);
    updateNow(sessionId, (prev) => {
      const closed = closeTurn(prev, Date.now(), how === 'cancelled' ? 'cancelled' : 'end_turn');
      return isCommand && how === 'finished' ? markEmptyCommandReply(closed, command.messageId) : closed;
    });
    saveSoon?.(sessionId);
    // A command's turn is the one the user asked for, not one the agent began by itself.
    onTurnSettled?.(sessionId, isCommand ? { how } : { how, isBackgroundTurn: true });
    if (how === 'finished') onAttention?.(sessionId, 'finished');
  };

  // Read when a call settles, long after the render that made it: the latest sessions and transcripts, not that render's.
  const sessionsRef = useLatest(sessions);
  const transcriptsRef = useLatest(transcripts);
  const transcriptOf = (sessionId: string) => transcriptsRef.current?.[sessionId];
  const elicitations = elicitationActions({
    acp,
    updateMessages: updateNow,
    reportError,
    transcriptOf,
    inFlight: elicitationsInFlightRef.current,
  });

  // `starting` as a ref, for checks that must be true in the tick a launch begins.
  const startingRef = useRef(new Set<string>());
  const markStarting = useCallback((sessionId: string, isStarting: boolean) => {
    if (isStarting) startingRef.current.add(sessionId);
    else startingRef.current.delete(sessionId);
    setStarting((prev) => {
      const next = new Set(prev);
      if (isStarting) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);

  /**
   * Takes a refused prompt off the chat and returns it, as the user wrote it; its hidden context waits
   * for the next message. Undefined when the session had no prompt waiting.
   */
  const takeRefusedPrompt = (sessionId: string): FirstMessage | undefined => {
    const refused = lastPromptRef.current.get(sessionId);
    lastPromptRef.current.delete(sessionId);
    failedPromptRef.current.delete(sessionId);
    const message = refused?.message;
    // The turn end before this one lands first; the message goes back at once.
    // A next-step press that sent it is undone too: the agent never took the answer.
    if (message) updateNow(sessionId, (prev) => withAnswerUndone(withoutMessage(prev, message.id), message));
    if (refused?.context) unsentContextRef.current.set(sessionId, refused.context);
    if (!message) return undefined;
    return message.attachments ? { text: message.content, attachments: message.attachments } : { text: message.content };
  };

  /** The agent opened the session but refused the prompt until the user signs in. */
  const handBackForSignIn = (sessionId: string, methods: AuthMethod[]) => {
    const session = sessions.find((s) => s.id === sessionId);
    const unsent = takeRefusedPrompt(sessionId);
    if (!session) return;
    onAuthRequired(session, methods, unsent);
  };

  /** The context a refused prompt left for this session, once: the next message the agent takes carries it. */
  const takeUnsentContext = (sessionId: string): string | undefined => {
    const context = unsentContextRef.current.get(sessionId);
    unsentContextRef.current.delete(sessionId);
    return context;
  };

  const reportFailure = (what: string) => (error: unknown) => reportError(`${what}: ${String(error)}`);

  /**
   * Whether the message must go out with nothing before it: an agent knows a command only at the start
   * of the prompt. A worker's task is left out, since the worker may get no later message to carry its
   * handoff and its note.
   */
  const goesAsTyped = (sessionId: string, message: ChatMessage): boolean => {
    if (!isSlashCommand(message.content) || message.delegationTask) return false;
    const link = sessionsRef.current.find((session) => session.id === sessionId)?.delegatedFrom;
    return link?.task !== message.content;
  };

  const isListed = (sessionId: string) => sessionsRef.current.some((session) => session.id === sessionId);

  /** Removes from the chat a message that never reached its agent; its hidden context goes with the next one. */
  const takeBack = (sessionId: string, message: ChatMessage, context?: string) => {
    // Nothing is written back for a deleted session: its transcript is gone.
    if (!isListed(sessionId)) return;
    if (context) unsentContextRef.current.set(sessionId, context);
    updateNow(sessionId, (prev) => withoutMessage(prev, message.id));
  };

  /** Prompts the agent with a message already shown in the chat; removes it if the prompt is refused. */
  const prompt = async (
    sessionId: string,
    message: ChatMessage,
    context?: string,
    pendingCheckpoint?: Promise<string | null>,
    onStopped?: () => void,
  ): Promise<boolean> => {
    if (backgroundTurnsRef.current.has(sessionId)) {
      dropBackgroundTurn(sessionId);
      forgetStopAsked(sessionId);
    }
    const asTyped = goesAsTyped(sessionId, message);
    const profileId = sessionsRef.current.find((session) => session.id === sessionId)?.profileId;
    const command = asTyped ? commandTurnFor(profileId, message) : undefined;
    if (command) commandTurnsRef.current.set(sessionId, command);
    else commandTurnsRef.current.delete(sessionId);
    // An agent with Zorvo's tools hears of them with the first message it takes that is not a command.
    const toolsDue = asTyped ? undefined : toolsContextDueRef.current.get(sessionId);
    const carried = asTyped ? undefined : context;
    // What a command cannot carry waits for the next message.
    if (asTyped && context) unsentContextRef.current.set(sessionId, context);
    onPromptStarted?.(sessionId);
    suggestPrompt(sessionId, null);
    unsettledTurn.current.add(sessionId);
    settledByExit.current.delete(sessionId);
    const cwd = sessionsRef.current.find((session) => session.id === sessionId)?.cwd;
    let promptMessage = message;
    lastPromptRef.current.set(sessionId, { message: promptMessage, context: carried, ...(toolsDue ? { toolsContext: toolsDue } : {}) });
    // A new turn starts: the failure of the last one no longer applies.
    failedPromptRef.current.delete(sessionId);
    onTurnFailed?.(sessionId, null);
    if (cwd && !promptMessage.checkpoint) {
      const gen = launchGenRef.current.get(sessionId);
      awaitingCheckpoint.current.set(sessionId, message.id);
      markPreparing(sessionId, true);
      const checkpoint = await (pendingCheckpoint ?? createTurnCheckpoint(cwd));
      if (awaitingCheckpoint.current.get(sessionId) === message.id) awaitingCheckpoint.current.delete(sessionId);
      const isSuperseded = launchGenRef.current.get(sessionId) !== gen;
      // Stop pressed, or the session ended, while the checkpoint was taken: the message never goes
      // out, and comes back to the composer like any message the agent did not take.
      if (stoppedBeforeSend.current.delete(message.id) || isStopped(sessionId) || isSuperseded) {
        // The session may be continued already: then these belong to its newer message.
        const latestPrompt = lastPromptRef.current.get(sessionId)?.message.id;
        if (latestPrompt === undefined || latestPrompt === message.id) {
          markPreparing(sessionId, false);
          unsettledTurn.current.delete(sessionId);
          lastPromptRef.current.delete(sessionId);
          commandTurnsRef.current.delete(sessionId);
        }
        takeBack(sessionId, message, isSuperseded && !isStopped(sessionId) ? undefined : context);
        // Last, since a queued message can go out from here. An ended session sends nothing.
        if (!isSuperseded && !isStopped(sessionId)) onPromptUnsent?.(sessionId, 'cancelled');
        onStopped?.();
        return false;
      }
      if (checkpoint) {
        promptMessage = { ...promptMessage, checkpoint };
        if (lastPromptRef.current.get(sessionId)?.message.id === promptMessage.id) {
          lastPromptRef.current.set(sessionId, { message: promptMessage, context: carried, ...(toolsDue ? { toolsContext: toolsDue } : {}) });
        }
        updateNow(sessionId, (prev) => prev.map((m) => (m.id === promptMessage.id ? { ...m, checkpoint } : m)));
      }
    }
    const hidden = toolsDue ? withToolsContext(carried, toolsDue) : carried;
    const localMessageId = protocolRef.current.get(sessionId) === 'v2' ? promptMessage.id : undefined;
    if (localMessageId) {
      updateNow(sessionId, (prev) => prev.map((m) => m.id === localMessageId ? withPendingPrompt(m) : m));
    }
    try {
      await acp.prompt(sessionId, hidden ? `${hidden}\n\n${promptMessage.content}` : promptMessage.content, promptMessage.attachments, localMessageId);
      markPreparing(sessionId, false);
      // Only now: a refused prompt leaves it due for the next message. A turn that fails
      // later puts it back (see `onTurnEnd`).
      if (toolsDue) toolsContextDueRef.current.delete(sessionId);
      return true;
    } catch (error) {
      markPreparing(sessionId, false);
      unsettledTurn.current.delete(sessionId);
      lastPromptRef.current.delete(sessionId);
      commandTurnsRef.current.delete(sessionId);
      if (context) unsentContextRef.current.set(sessionId, context);
      updateNow(sessionId, (prev) => withoutMessage(prev, message.id));
      reportError(`Failed to send the message: ${String(error)}`);
      onPromptUnsent?.(sessionId, 'refused');
      return false;
    }
  };

  /** Resolves to whether the agent took the message. */
  const send = async (
    sessionId: string,
    text: string,
    attachments: readonly string[] = [],
    marks?: Pick<ChatMessage, 'delegationReport' | 'delegationTask' | 'workerReport'>,
  ): Promise<boolean> => {
    // Shown before the prompt goes out, so the agent's reply always lands after it.
    const message: ChatMessage = { ...userMessage(text, attachments), ...marks };
    updateNow(sessionId, (prev) => [...prev, message]);
    return prompt(sessionId, message, takeUnsentContext(sessionId));
  };

  /**
   * Applies the user's picks, or the safe mode. A failed change leaves the
   * agent as it started, which the composer shows; the session stays usable.
   * Resolves with the agent's options once the changes are made, as it last reported them.
   */
  const applyChanges = async (
    sessionId: string,
    info: AcpSessionInfo,
    options: LaunchOptions,
  ): Promise<AcpOptions> => {
    let current: AcpOptions = info;
    const done = new Set<string>();
    const keyOf = (change: AcpChange) =>
      change.kind === 'config' ? `config:${change.configId}` : change.kind;
    // One change at a time, each checked against the agent's latest state: what
    // is on offer can depend on what was just set (an effort on its model).
    for (;;) {
      const changes = changesToApply(current, options.choices, options.applySafeMode);
      const change = changes.find((c) => !done.has(keyOf(c)));
      if (!change || isStopped(sessionId)) return current;
      done.add(keyOf(change));
      try {
        if (change.kind === 'mode') await acp.setMode(sessionId, change.modeId);
        else if (change.kind === 'model') await acp.setModel(sessionId, change.modelId);
        else {
          const reported = await acp.setConfigOption(sessionId, change.configId, change.value);
          if (reported.length > 0) current = { ...current, configOptions: reported };
        }
      } catch (error) {
        // Stopped meanwhile (the user pressed Stop): the failure is expected.
        if (!isStopped(sessionId)) reportError(`Could not apply the session settings: ${String(error)}`);
      }
    }
  };

  /**
   * A session that just opened: with Zorvo's tools it is due their context again, else it is not. The
   * MCP note is about pages, so it goes only to a session with the agent tools: computer use alone
   * also gets the zorvo server, without `show_artifact`.
   */
  const noteToolsPath = (session: Session, info: AcpSessionInfo) => {
    const sessionId = session.id;
    const path = info.toolsPath;
    if (path === undefined) {
      toolsContextDueRef.current.delete(sessionId);
      toolsNoteRef.current.delete(sessionId);
      return;
    }
    // A worker hears its own note and never a coordinator's, whatever the answer's `agentTools` says.
    let note: ToolsNote | undefined;
    if (toolsRoleOf(session, sessions) === 'worker') {
      const link = session.delegatedFrom;
      const coordinator = sessions.find((candidate) => candidate.id === link?.sessionId);
      const name = agents.find((agent) => agent.id === coordinator?.profileId)?.name ?? 'Another agent';
      note = { role: 'worker', path, coordinator: name };
    } else if (path === 'command') note = 'command';
    else if (info.agentTools) note = 'mcp';
    if (note === undefined) {
      toolsContextDueRef.current.delete(sessionId);
      toolsNoteRef.current.delete(sessionId);
      return;
    }
    toolsNoteRef.current.set(sessionId, note);
    toolsContextDueRef.current.set(sessionId, note);
  };

  /**
   * Opens an already recorded session in its agent, then applies the picks and
   * the first prompt. Resolves to false when the agent could not be opened or
   * prompted for a reason other than a sign-in (reported); a refusal for a
   * sign-in hands the message back itself.
   */
  const launch = async (session: Session, open: () => Promise<AcpSessionInfo>, options: LaunchOptions): Promise<boolean> => {
    if (session.wasPrivate) {
      patchSession(session.id, { status: 'terminated', endedAt: Date.now() });
      reportError(OLD_PRIVATE_SESSION_NOTE);
      return false;
    }
    // A session ended earlier and now resumed must hear from its agent again.
    stoppedRef.current.delete(session.id);
    refusedChoicesRef.current.delete(session.id);
    picksRef.current.set(session.id, options.choices);
    // A resumed parent discards the child sessions and background snapshot it held.
    clearV2Runtime(session.id);
    clearChildChats(session.id);
    continuedChildren.forget(session.id);
    if (protocolRef.current.get(session.id) === 'v2' && transcriptOf(session.id)) {
      updateNow(session.id, (prev) => settlePermissionCards(clearPendingPrompts(prev)));
    }
    protocolRef.current.delete(session.id);
    // Taken before the open starts: a later launch or stop supersedes this one.
    const gen = bumpLaunchGen(session.id);
    const message = options.first ? { ...userMessage(options.first.text, options.first.attachments), ...options.first.marks } : null;
    if (message) updateNow(session.id, (prev) => [...prev, message]);
    // Stopped before its message went out: false gives it back to the composer. A deleted session has none,
    // and in one the user continued meanwhile the newer launch goes on.
    const endUnsent = (): boolean => {
      if (!message) return true;
      const isSuperseded = !isStopped(session.id);
      takeBack(session.id, message, isSuperseded ? undefined : options.first?.context);
      options.onStopped?.();
      return isSuperseded || !isListed(session.id);
    };
    // Busy until the first prompt is out: a message sent meanwhile would race it.
    markStarting(session.id, true);
    // Start the pre-turn git checkpoint concurrently with agent boot so it adds no sequential wait.
    const pendingCheckpoint =
      message && !message.checkpoint && session.cwd ? createTurnCheckpoint(session.cwd) : undefined;
    try {
      let info: AcpSessionInfo;
      try {
        info = await open();
      } catch (error) {
        // Stopped, or a newer launch owns the session now: this failure is not its failure.
        if (isStopped(session.id) || !isCurrentLaunch(session.id, gen)) return endUnsent();
        clearV2Runtime(session.id);
        clearChildChats(session.id);
        continuedChildren.forget(session.id);
        unsettledTurn.current.delete(session.id);
        if (protocolRef.current.get(session.id) === 'v2') updateNow(session.id, settlePermissionCards);
        if (message) updateNow(session.id, (prev) => withoutMessage(prev, message.id));
        elicitations.abandon(session.id);
        if (options.onOpenError) {
          // The caller made this record: it removes it rather than ending a session the user never had.
          options.onOpenError(error);
          return false;
        }
        // The message's hidden context goes out with the next one.
        if (options.first?.context) unsentContextRef.current.set(session.id, options.first.context);
        patchSession(session.id, { status: 'terminated', endedAt: Date.now() });
        if (isOldPrivateError(error)) {
          reportError(OLD_PRIVATE_SESSION_NOTE);
          return false;
        }
        const authMethods = parseAuthRequired(error);
        if (authMethods) {
          refusedChoicesRef.current.set(session.id, options.choices);
          onAuthRequired(session, authMethods, options.first);
          options.onSignInNeeded?.();
          return true;
        }
        const name = agents.find((a) => a.id === session.profileId)?.name ?? session.profileId;
        reportError(`Failed to ${options.action} ${name}: ${String(error)}`);
        return false;
      }
      // Stopped or superseded while opening: the agent is already being ended, and
      // none of the answer belongs to the session anymore.
      if (isStopped(session.id)) {
        // Stopped while starting: the backend could not end an agent it did not know yet.
        acp.stop(session.id).catch(reportFailure('Failed to stop the agent'));
        return endUnsent();
      }
      if (!isCurrentLaunch(session.id, gen)) return endUnsent();
      protocolRef.current.set(session.id, info.protocol === 'v2' ? 'v2' : 'v1');
      noteToolsPath(session, info);
      // A reopened session may not repeat the models: what is remembered stays then.
      rememberOptions(session.profileId, {
        modes: info.modes,
        configOptions: info.configOptions,
        ...(info.models ? { models: info.models } : {}),
      });
      if (info.acpSessionId) patchSession(session.id, { acpSessionId: info.acpSessionId });
      const settled = await applyChanges(session.id, info, options);
      // Stopped or superseded while the picks were applied: a newer launch owns the session.
      if (!isCurrentLaunch(session.id, gen)) return endUnsent();
      // What the agent offers now, after the picks: an effort list follows its model,
      // and the next draft should offer what this session ended up with.
      if (settled.configOptions !== info.configOptions) {
        rememberOptions(session.profileId, { configOptions: settled.configOptions });
      }
      if (message && isCurrentLaunch(session.id, gen) && !isStopped(session.id)) {
        // A launch's own context (a rewind's) is newer than one a refused prompt left behind.
        const leftOver = takeUnsentContext(session.id);
        return await prompt(session.id, message, options.first?.context ?? leftOver, pendingCheckpoint, options.onStopped);
      }
      return true;
    } finally {
      // A newer launch owns the starting flag now; it clears it itself.
      if (isCurrentLaunch(session.id, gen)) markStarting(session.id, false);
    }
  };

  const start = async (session: Session, first?: FirstMessage, choices: AcpChoices = NO_CHOICES): Promise<boolean> => {
    const end: { why?: NotStarted } = {};
    const isTaken = await launch(session, () => acp.start(session.id, session.cwd, session.profileId, toolsRoleOf(session, sessions), asksUserNext(session)), {
      first,
      choices,
      applySafeMode: true,
      action: 'start',
      onStopped: () => {
        end.why = 'cancelled';
      },
      onSignInNeeded: () => {
        end.why = 'sign-in';
      },
    });
    if (!isTaken || end.why === 'sign-in') onNotStarted?.(session.id, end.why ?? 'failed');
    return isTaken;
  };

  /** Continues an ended session in a fresh agent process through the agent's own session/resume or session/load. */
  const resume = (session: Session, acpSessionId: string, first?: FirstMessage, choices: AcpChoices = NO_CHOICES, onStopped?: () => void) =>
    launch(session, () => acp.reopen(session.id, session.cwd, session.profileId, acpSessionId, toolsRoleOf(session, sessions), asksUserNext(session)), {
      first,
      choices,
      applySafeMode: true,
      action: 'resume',
      onStopped,
    });

  /**
   * Opens a session the agent started outside Zorvo, folding its
   * `session/load` replay into the chat. A failure is the caller's to undo:
   * the record it made was never a session of the user's.
   */
  const importSession = async (
    session: Session,
    choices: AcpChoices,
    onOpenError: (error: unknown) => void,
  ): Promise<boolean> => {
    const { id, acpSessionId } = session;
    // Nothing to load without the agent's own id: the backend would send
    // `session/load` with an empty one, and its error would read as an import
    // failure. The caller undoes the record it made for the import.
    if (!acpSessionId) {
      onOpenError(new Error('This session has no agent session id.'));
      return false;
    }
    // The replay's user chunks open turns only while the import is opening.
    replayingRef.current.add(id);
    childMarkers.current.set(id, new Set());
    let reopenedWith: AcpSessionInfo['reopenedWith'];
    let gen = 0;
    try {
      const opening = launch(
        session,
        async () => {
          const info = await acp.importSession(id, session.cwd, session.profileId, acpSessionId, toolsRoleOf(session, sessions) === 'coordinator');
          reopenedWith = info.reopenedWith;
          if (info.protocol === 'v2' && isCurrentLaunch(id, gen) && !isStopped(id)) {
            // Success confirms replay ended for every stream, even if a marker
            // was missing. The last reply can still be streaming across the cut.
            replayingRef.current.delete(id);
            childMarkers.current.delete(id);
            if (!info.isBusy) updateNow(id, (prev) => closeTurn(prev, Date.now(), undefined, true));
          }
          return info;
        },
        { choices, applySafeMode: true, action: 'import', onOpenError },
      );
      // `launch` takes its token before it first awaits, so this is this import's.
      gen = launchGenRef.current.get(id) ?? 0;
      const isOpened = await opening;
      // A newer launch (a resume after a stop) owns the session now: a late answer
      // must not close its live turn or mark its history as elsewhere.
      if (!isCurrentLaunch(id, gen)) return isOpened;
      // A deleted session has no transcript to close, and none may be written back;
      // a stopped one that is still listed still needs its last replay reply closed.
      if (isOpened) {
        if (protocolRef.current.get(id) === 'v2') queued.flush();
        else if (sessionsRef.current.some((s) => s.id === id)) updateNow(id, closeImportedTurn);
        if (reopenedWith === 'resume') patchSession(id, { historyElsewhere: true });
      }
      return isOpened;
    } finally {
      // Only the launch that still owns the session clears its replay route: a newer
      // import of the same id has its own.
      if (isCurrentLaunch(id, gen)) {
        replayingRef.current.delete(id);
        childMarkers.current.delete(id);
      }
    }
  };

  /** The conversation so far, written for a fresh ACP session to read; undefined when there is none. */
  const handoffFor = (session: Session) =>
    writeConversationHandoff(
      session,
      transcripts?.[session.id] ?? [],
      agents.find((a) => a.id === session.profileId)?.name ?? session.profileId,
      'signin',
    );

  /**
   * After a sign-in: sends a refused message in a fresh agent, which picks up
   * the new credentials. The session is reopened through the agent's own
   * session/resume or session/load when it has one to reopen, else started
   * anew. Resolves to false when the message did not go out, for a reason
   * other than a sign-in: the caller gives it back to the user.
   */
  const retryAfterSignIn = async (sessionId: string, message: FirstMessage): Promise<boolean> => {
    // The pair may be busy since the refusal: a retry never prompts past it.
    const blocked = promptBlockedReason?.(sessionId) ?? null;
    if (blocked !== null) {
      reportError(blocked);
      return false;
    }
    const session = sessions.find((s) => s.id === sessionId);
    // Deleted meanwhile: there is no session to give the message back to.
    if (!session) return true;
    if (session.wasPrivate) {
      reportError(OLD_PRIVATE_SESSION_NOTE);
      return false;
    }
    const canReopen = acp.info[sessionId]?.canReopen === true;
    // Taken before stop, which forgets them. A session refused at start runs with the picks it was opened
    // with, one that ran with those it still runs on.
    const choices =
      refusedChoicesRef.current.get(sessionId) ??
      picksInUse(picksRef.current.get(sessionId) ?? NO_CHOICES, acp.info[sessionId]);
    const hidden = message.context ?? takeUnsentContext(sessionId);
    const wasTerminated = session.status === 'terminated';
    const { acpSessionId } = session;
    const startsAnew = !acpSessionId || !(wasTerminated || canReopen);
    // A fresh ACP session does not have the conversation: it is handed over, before the old agent stops.
    let handoff: string | undefined;
    if (startsAnew && !hidden) {
      try {
        handoff = await handoffFor(session);
      } catch (error) {
        reportError(`Could not hand the conversation to the agent: ${String(error)}`);
        return false;
      }
    }
    const first = { ...message, context: hidden ?? handoff };
    if (!wasTerminated && !(await stop(sessionId))) {
      // The agent may still run: its events count again, and the context waits for the next message.
      stoppedRef.current.delete(sessionId);
      if (hidden) unsentContextRef.current.set(sessionId, hidden);
      return false;
    }
    // A session refused at start was ended: it runs again.
    if (wasTerminated) patchSession(sessionId, { status: 'running', endedAt: null, exitCode: null, archivedAt: null });
    if (!acpSessionId || startsAnew) return start(session, first, choices);
    // Reached only when the agent does not know the old session: the conversation goes with the message.
    const openNew = async () => {
      const context = hidden ? undefined : await handoffFor(session);
      if (context) unsentContextRef.current.set(sessionId, context);
      return acp.start(session.id, session.cwd, session.profileId, toolsRoleOf(session, sessions), asksUserNext(session)).catch((error: unknown) => {
        if (context) unsentContextRef.current.delete(sessionId);
        throw error;
      });
    };
    const reopenSession = () =>
      acp.reopen(session.id, session.cwd, session.profileId, acpSessionId, toolsRoleOf(session, sessions), asksUserNext(session));
    // A session refused at a prompt may have had no turn the agent kept: when the agent does not know it,
    // it starts anew. Any other failure keeps the session, whose conversation the agent may still have.
    const reopen = wasTerminated
      ? reopenSession
      : () => reopenSession().catch((error: unknown) => (isUnknownSessionError(error) ? openNew() : Promise.reject(error)));
    return launch(session, reopen, { first, choices, applySafeMode: true, action: 'resume' });
  };

  const fork = (sourceSessionId: string, session: Session) =>
    launch(session, () => acp.fork(sourceSessionId, session.id, session.cwd, toolsRoleOf(session, sessions) === 'coordinator'), {
      choices: NO_CHOICES,
      applySafeMode: false,
      action: 'fork',
    });

  const chooseOption = (
    sessionId: string,
    messages: ChatMessage[] | undefined,
    cardId: string,
    optionId: string,
    answers?: Record<string, string>,
  ) => {
    const card = findCard(messages, cardId);
    if (card?.status !== 'pending') return;
    if (card.requestId === undefined) {
      reportError('This request can no longer be answered.');
      return;
    }
    updateNow(sessionId, (prev) => resolvePermissionCard(prev, cardId, optionId));
    // Typed answers only go with a card that asked questions; the card keeps none of them.
    acp.respondPermission(sessionId, card.requestId, optionId, card.questions ? answers : undefined).catch((error) => {
      if ((error instanceof Error ? error.message : String(error)) === ELICITATION_GONE) {
        updateNow(sessionId, (prev) => settlePermissionCards(reopenPermissionCard(prev, cardId), cardId));
        return;
      }
      if (isSessionGoneError(error)) {
        // The agent that asked is gone, so nobody waits: the card reads unanswered rather than offering buttons that cannot work.
        updateNow(sessionId, (prev) => settlePermissionCards(reopenPermissionCard(prev, cardId)));
        reportError('The agent is no longer running, so this request can no longer be answered. Send a message to continue.');
        return;
      }
      // The agent is still waiting, so the card must stay answerable.
      updateNow(sessionId, (prev) => reopenPermissionCard(prev, cardId));
      reportError(`Could not answer the agent: ${String(error)}`);
    });
  };

  /**
   * Ends the agent process (deleted session, or a start the user stopped);
   * later events from it are ignored. Resolves with whether it stopped, after
   * the backend has done it.
   */
  const stop = (sessionId: string): Promise<boolean> => {
    // What the agent already sent belongs before anything this stop makes:
    // a deleted session's transcript goes away after these land, not before.
    queued.flush();
    dropBackgroundTurn(sessionId);
    commandTurnsRef.current.delete(sessionId);
    clearChildTasks(sessionId);
    clearV2Runtime(sessionId);
    suggestPrompt(sessionId, null);
    clearChildChats(sessionId);
    continuedChildren.forget(sessionId);
    markPreparing(sessionId, false);
    agentFailures.clear(sessionId);
    forgetStopAsked(sessionId);
    endAgentAsked.current.delete(sessionId);
    unsettledTurn.current.delete(sessionId);
    settledByExit.current.delete(sessionId);
    // The backend cancels the open requests, and the agent's later events (its exit) are ignored.
    elicitations.abandon(sessionId);
    if (protocolRef.current.get(sessionId) === 'v2' && transcriptOf(sessionId)) {
      updateNow(sessionId, (prev) => settlePermissionCards(clearPendingPrompts(prev)));
    }
    stoppedRef.current.add(sessionId);
    // Its agent process is ending: a later reopen notes the path again.
    toolsContextDueRef.current.delete(sessionId);
    toolsNoteRef.current.delete(sessionId);
    // A launch still opening is superseded. An import that made the record keeps its
    // token: when it answers it still closes its last reply and sets the history note;
    // a resume in the meantime bumps the token and makes it stale.
    if (!replayingRef.current.has(sessionId)) bumpLaunchGen(sessionId);
    // A stopped import no longer replays: if the session is resumed, its updates fold normally.
    replayingRef.current.delete(sessionId);
    childMarkers.current.delete(sessionId);
    protocolRef.current.delete(sessionId);
    // Stopped while opening: it is no longer starting, so its row can be deleted before the open settles.
    markStarting(sessionId, false);
    lastPromptRef.current.delete(sessionId);
    awaitingCheckpoint.current.delete(sessionId);
    failedPromptRef.current.delete(sessionId);
    onTurnFailed?.(sessionId, null);
    unsentContextRef.current.delete(sessionId);
    refusedChoicesRef.current.delete(sessionId);
    return acp.stop(sessionId).then(
      () => true,
      (error) => {
        reportFailure('Failed to stop the agent')(error);
        return false;
      },
    );
  };

  /**
   * Stop only foreground work in v2. The agent cancels each affected request.
   * A v1 agent can block until the client answers its outstanding questions.
   */
  const interrupt = (sessionId: string, messages: ChatMessage[] | undefined) => {
    // The prompt has not gone out yet (its checkpoint is still being taken): it never will.
    const waiting = awaitingCheckpoint.current.get(sessionId);
    if (waiting !== undefined) {
      stoppedBeforeSend.current.add(waiting);
      return;
    }
    if (starting.has(sessionId)) {
      void stop(sessionId);
      patchSession(sessionId, { status: 'terminated', endedAt: Date.now() });
      return;
    }
    agentFailures.clear(sessionId);
    // Only a turn that runs can ignore Stop: a click that lands after the turn ended (a stale
    // background-tasks row) would otherwise offer End agent in the next one. A second Stop
    // keeps the first one's time, so the wait for End agent does not start over.
    const isInBackgroundTurn = backgroundTurnsRef.current.has(sessionId);
    if (acp.isBusy(sessionId) || isInBackgroundTurn) {
      setStopAsked((prev) => (sessionId in prev ? prev : { ...prev, [sessionId]: Date.now() }));
    }
    if (isInBackgroundTurn) {
      backgroundTurnCancelRef.current.add(sessionId);
      if (!commandTurnsRef.current.get(sessionId)?.isChildWorking) armBackgroundSettle(sessionId, CANCEL_SETTLE_MS, 'cancelled');
    }
    if (protocolRef.current.get(sessionId) === 'v2') {
      void acp.cancel(sessionId).catch(reportFailure('Failed to stop the agent'));
      return;
    }
    for (const card of pendingCardsInTurn(messages ?? [])) {
      if (card.requestId === undefined) continue;
      acp.respondPermission(sessionId, card.requestId, null).then(
        // Answered: the agent no longer waits on it, so the chat stops waiting on the user too.
        () => updateNow(sessionId, (prev) => settlePermissionCards(prev, card.id)),
        (error: unknown) => {
          // An agent that is gone waits on nothing: the card is settled, and the backend's wording (with the session id) stays out of the notice.
          if (isSessionGoneError(error)) updateNow(sessionId, settlePermissionCards);
          else reportFailure('Could not answer the agent')(error);
        },
      );
    }
    // The backend answers the open elicitations as cancelled and names them; one that comes after stays open.
    elicitations.forget(sessionId);
    acp.cancel(sessionId).then(
      (cancelled) => updateNow(sessionId, (prev) => dismissPendingElicitations(prev, new Set(cancelled))),
      reportFailure('Failed to stop the agent'),
    );
  };

  /** Cancels ACP v2 work that advertises its own cancel capability. */
  const cancelWork = (sessionId: string, kind: string, itemId: string, childSessionId?: string) =>
    acp.cancelWork(sessionId, kind, itemId, childSessionId).then(() => {
      if (!childSessionId && (kind === 'tool_call' || kind === 'terminal')) {
        updateNow(sessionId, (prev) => clearWorkCancel(prev, kind, itemId));
      }
    });

  /**
   * Ends the agent's process for a Stop it did not act on (it waits on a stuck
   * tool before it ends the turn). The process goes whatever other session
   * shares it (a native fork lives in its source's), and each session on it
   * gets the agent's `exit`, so it reads ended and is continued the usual way.
   * Resolves with whether the process was ended.
   */
  const endAgent = (sessionId: string): Promise<boolean> => {
    // Only a running turn is ended by it: the turn end that follows is the user's own stop.
    if (acp.isBusy(sessionId) || backgroundTurnsRef.current.has(sessionId)) endAgentAsked.current.add(sessionId);
    return acp.endAgent(sessionId).then(
      () => true,
      (error: unknown) => {
        endAgentAsked.current.delete(sessionId);
        // Already gone (a second click, or it died meanwhile): what End agent was for is done.
        if (isSessionGoneError(error)) return true;
        reportFailure('Could not end the agent')(error);
        return false;
      },
    );
  };

  const setMode = (sessionId: string, modeId: string) => {
    // Read now, not once the change lands: a request asked meanwhile is in the new mode.
    const askedBefore = new Set(pendingCardsInTurn(transcriptOf(sessionId) ?? []).map((card) => card.id));
    acp
      .setMode(sessionId, modeId)
      .then(() => {
        notePick(sessionId, { modeId });
        // A request made before the switch stays right: the agent is still
        // waiting for its answer, and the card says why it did not go away.
        if (askedBefore.size > 0) updateNow(sessionId, (prev) => noteModeChange(prev, askedBefore));
      })
      .catch(reportFailure('Could not change the mode'));
  };

  /** Resolves to whether the agent took the model; a refusal is reported and leaves the model as it was. */
  const setModel = (sessionId: string, modelId: string) =>
    acp.setModel(sessionId, modelId).then(
      () => {
        notePick(sessionId, { modelId });
        return true;
      },
      (error: unknown) => {
        reportFailure('Could not change the model')(error);
        return false;
      },
    );

  /** Resolves with the options the agent reports after the change, or null when it failed (reported). */
  const setConfigOption = (sessionId: string, configId: string, value: string) =>
    acp.setConfigOption(sessionId, configId, value).then(
      (options) => {
        notePick(sessionId, { config: { [configId]: value } });
        return options;
      },
      (error: unknown) => {
        reportFailure('Could not change the setting')(error);
        return null;
      },
    );

  const { forget } = queued;
  const forgetQueued = useCallback(
    (sessionId: string) => {
      picksRef.current.delete(sessionId);
      forget(sessionId);
    },
    [forget],
  );

  const isBusy = (sessionId: string) =>
    starting.has(sessionId) || preparing.has(sessionId) || acp.isBusy(sessionId) || backgroundTurns.has(sessionId);
  /** Whether a turn is under way or a launch is opening, from refs: true in the tick a prompt goes out, before any render. */
  /** A launch is under way and no prompt has gone out yet: no turn runs, and a failed start leaves none to end. */
  const isStarting = (sessionId: string) => starting.has(sessionId) || startingRef.current.has(sessionId);
  const isPreparing = (sessionId: string) => preparing.has(sessionId);
  const isBackgroundTurn = (sessionId: string) => backgroundTurns.has(sessionId);
  const isTurnUnderWay = (sessionId: string) => unsettledTurn.current.has(sessionId) || startingRef.current.has(sessionId);

  /** Whether the session's last turn failed with a prompt that can be sent again. */
  const hasFailedPrompt = (sessionId: string) => failedPromptRef.current.has(sessionId);

  /**
   * Sends the prompt of a failed turn again, once. Its message is still in the chat, so a running agent is
   * prompted in place and nothing is added; an agent that has exited is reopened, which shows the message
   * anew in place of the old one. A message that does not go out is handed to `giveBack`, as the user left it.
   * Resolves to whether the agent took the message.
   */
  const retryFailedTurn = async (sessionId: string, giveBack?: (message: FirstMessage) => void): Promise<boolean> => {
    // The pair may be busy since the failure: a retry never prompts past it. The
    // message stays in the chat, so nothing goes back to the composer.
    const blocked = promptBlockedReason?.(sessionId) ?? null;
    if (blocked !== null) {
      reportError(blocked);
      return false;
    }
    const failed = failedPromptRef.current.get(sessionId);
    const session = sessions.find((s) => s.id === sessionId);
    if (!failed || !session || isBusy(sessionId)) return false;
    failedPromptRef.current.delete(sessionId);
    const { message, context } = failed;
    const unsent = { text: message.content, attachments: message.attachments, context };
    let isTaken: boolean;
    if (session.status !== 'terminated') {
      // The previous request may still receive a late v2 response. Give the
      // retry its own correlation ID while keeping one row and its checkpoint.
      const retry = protocolRef.current.get(sessionId) === 'v2' ? { ...message, id: createId('msg') } : message;
      if (retry !== message) {
        updateNow(sessionId, (prev) => prev.map((m) => m.id === message.id ? retry : m));
      }
      isTaken = await prompt(sessionId, retry, context);
    } else {
      // Prompting an exited agent would only fail: the session is reopened with the message, which the
      // reopening shows again, so the old one goes first.
      onTurnFailed?.(sessionId, null);
      updateNow(sessionId, (prev) => withoutMessage(prev, message.id));
      isTaken = await retryAfterSignIn(sessionId, unsent);
    }
    if (!isTaken) giveBack?.(unsent);
    return isTaken;
  };

  return {
    info: acp.info,
    start,
    resume,
    importSession,
    listSessions: acp.listSessions,
    retryAfterSignIn,
    hasFailedPrompt,
    retryFailedTurn,
    fork,
    send,
    chooseOption,
    answerElicitation: elicitations.answer,
    reopenElicitationUrl: elicitations.reopen,
    interrupt,
    endAgent,
    /** When the user pressed Stop in the session's current turn, until it ends. */
    stopAskedAt: (sessionId: string): number | undefined => stopAsked[sessionId],
    setMode,
    setModel,
    setConfigOption,
    stop,
    /** Drops a removed session's queued transcript changes before its transcript is deleted, and its picks. */
    forgetQueued,
    /** Lands what the agent already sent, so a change made outside the engine goes after it. */
    flushQueued: queued.flush,
    isBusy,
    isTurnUnderWay,
    isStarting,
    isPreparing,
    isBackgroundTurn,
    busySinceOf: (sessionId: string) => acp.busySinceOf(sessionId) ?? backgroundTurnSinceRef.current.get(sessionId),
    /** The failed requests in a row the session's agent reported, if any. */
    failuresOf: (sessionId: string) => agentFailures.failures[sessionId],
    childTasks,
    /** The message each session's agent predicts the user will write next, while no turn runs. */
    promptSuggestions,
    childChats,
    v2Runtime,
    hasBackgroundWork: (sessionId: string) => hasV2BackgroundWork(v2Runtime[sessionId]),
    cancelWork,
    canFork: acp.canFork,
  };
}

export type AcpEngine = ReturnType<typeof useAcpEngine>;
