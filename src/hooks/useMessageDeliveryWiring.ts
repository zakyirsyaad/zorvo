import { useEffect, type MutableRefObject, type RefObject } from 'react';
import type { ComposerHandle } from '../components/ComposerDock';
import { NO_CHOICES, type AcpChoices, type AgentOptions } from '../lib/acp-draft';
import { SWITCH_TEXT } from '../lib/agent-switch';
import { delegationChoicesFor as delegationChoicesForOptions } from '../lib/delegation-start';
import { OLD_PRIVATE_SESSION_NOTE } from '../lib/old-private-session';
import type { QueuedMessage } from '../lib/queued-messages';
import { isAutoName } from '../lib/session-helpers';
import { namingFor, titlePlaceOf } from '../lib/session-start';
import type { AgentProfile, ChatMessage, Session, WorkerTurnEnd } from '../types';
import type { FirstMessage } from './session-engine/useAcpEngine';
import type { AgentSwitch } from './useAgentSwitch';
import type { useDelegation } from './useDelegation';
import { useQueuedMessages } from './useQueuedMessages';
import type { ReviewWiring } from './useReviewWiring';

export interface MessageDeliveryWiringDeps {
  sessions: readonly Session[];
  activeSession: Session | undefined;
  activeSessionId: string;
  isActiveRunning: boolean;
  isResumable: boolean;
  agents: readonly AgentProfile[];
  agentOptions: Readonly<Record<string, AgentOptions>> | undefined;
  transcripts: Readonly<Record<string, ChatMessage[]>>;
  startChoices: AcpChoices;
  setAcpChoices: (choices: AcpChoices) => void;
  isCompare: boolean;
  delegationMention: { agentId: string; task: string } | null;
  delegation: Pick<ReturnType<typeof useDelegation>, 'start' | 'sendBlockedReason'>;
  review: Pick<ReviewWiring, 'slot' | 'sendFrom'>;
  dropCompareSignIn: (sessionId: string) => void;
  sendAcp: (sessionId: string, text: string, attachments?: readonly string[]) => Promise<boolean>;
  resumeAcp: (session: Session, acpSessionId: string, message: FirstMessage, choices: AcpChoices) => Promise<boolean>;
  isAcpBusy: (sessionId: string) => boolean;
  isTurnUnderWay: (sessionId: string) => boolean;
  isStarting: (sessionId: string) => boolean;
  isRestarting: (sessionId: string) => boolean;
  isSessionWaiting: (sessionId: string) => boolean;
  restartSession: (session: Session, message: FirstMessage, choices: AcpChoices) => Promise<unknown>;
  handleInterrupt: (sessionId: string) => void;
  handleNewRun: (first: FirstMessage) => void;
  handleNewSession: (first?: FirstMessage) => Promise<void>;
  patchSession: (sessionId: string, patch: Partial<Session>) => void;
  giveBackMessage: (sessionId: string, text: string, attachments?: readonly string[]) => void;
  composerRef: RefObject<ComposerHandle | null>;
  onNotice: (message: string) => void;
  queueTurnSettledRef: MutableRefObject<(sessionId: string, end: { how: WorkerTurnEnd }) => void>;
  queueAgentEndedRef: MutableRefObject<(sessionId: string) => void>;
  queuePromptStartedRef: MutableRefObject<(sessionId: string) => void>;
  queuePromptUnsentRef: MutableRefObject<(sessionId: string, how: 'cancelled' | 'refused') => void>;
  queueRewoundRef: MutableRefObject<(sessionId: string) => void>;
  /** Another agent picked in the composer: the message starts its session instead of reaching this one. */
  agentSwitch: Pick<AgentSwitch, 'pendingOf' | 'send'>;
}

/**
 * Coordinates direct sends, session resumption, queued message delivery, and
 * composer send routing (delegation mentions, queueing, and review slots).
 */
export function useMessageDeliveryWiring(deps: MessageDeliveryWiringDeps) {
  const {
    sessions,
    activeSession,
    activeSessionId,
    isActiveRunning,
    isResumable,
    agents,
    agentOptions,
    transcripts,
    startChoices,
    setAcpChoices,
    isCompare,
    delegationMention,
    delegation,
    review,
    dropCompareSignIn,
    sendAcp,
    resumeAcp,
    isAcpBusy,
    isTurnUnderWay,
    isStarting,
    isRestarting,
    isSessionWaiting,
    restartSession,
    handleInterrupt,
    handleNewRun,
    handleNewSession,
    patchSession,
    giveBackMessage,
    composerRef,
    onNotice,
    agentSwitch,
    queueTurnSettledRef,
    queueAgentEndedRef,
    queuePromptStartedRef,
    queuePromptUnsentRef,
    queueRewoundRef,
  } = deps;

  const sessionById = (sessionId: string) => sessions.find((s) => s.id === sessionId);

  /** Resolves to whether the agent took the message. */
  const sendTo = async (sessionId: string, message: FirstMessage): Promise<boolean> => {
    dropCompareSignIn(sessionId);
    const session = sessionById(sessionId);
    // A numbered session takes its title from the first thing the user asks.
    const isFirstMessage = !(transcripts[sessionId]?.some((m) => m.role === 'user') ?? false);
    const sent = await sendAcp(sessionId, message.text, message.attachments);
    if (sent && session && isFirstMessage && isAutoName(session.name) && !session.namedByUser) {
      patchSession(sessionId, { titleSource: undefined, ...namingFor(message, titlePlaceOf(session, agents)) });
    }
    return sent;
  };

  /**
   * Resolves true when the agent took the message. One it did not take goes back to the composer,
   * unless `giveBack` is false: a next-step press stays a press, and the draft in the box is left alone.
   */
  const sendFromComposer = (sessionId: string, message: FirstMessage, giveBack = true): Promise<boolean> => {
    if (delegation.sendBlockedReason(sessionId) !== null) {
      if (giveBack) giveBackMessage(sessionId, message.text, message.attachments);
      return Promise.resolve(false);
    }
    return sendTo(sessionId, message).then((isTaken) => {
      if (!isTaken && giveBack) giveBackMessage(sessionId, message.text, message.attachments);
      return isTaken;
    });
  };

  /**
   * Continues an ended ACP session: a fresh agent process loads it, then gets
   * the message. A rewound one has no agent session left to load.
   */
  const resumeSession = (
    session: Session,
    message: FirstMessage,
    options?: { keepUnsent?: boolean },
  ): Promise<boolean | null> => {
    if (session.wasPrivate) {
      onNotice(OLD_PRIVATE_SESSION_NOTE);
      if (!options?.keepUnsent) giveBackMessage(session.id, message.text, message.attachments);
      return Promise.resolve(false);
    }
    dropCompareSignIn(session.id);
    if (!session.acpSessionId) {
      // A rewound session: `restart` gives the message back itself.
      void restartSession(session, message, startChoices);
      setAcpChoices(NO_CHOICES);
      // The outcome is not known here, so the queue announces nothing for it.
      return Promise.resolve(null);
    }
    // Continuing an archived session brings it back into the list.
    patchSession(session.id, { status: 'running', endedAt: null, exitCode: null, archivedAt: null });
    const taken = resumeAcp(session, session.acpSessionId, message, startChoices).then((isTaken) => {
      // The queue gives back and announces for itself (`keepUnsent`): it must know whether the agent took the message.
      if (!isTaken && !options?.keepUnsent) giveBackMessage(session.id, message.text, message.attachments);
      return isTaken;
    });
    setAcpChoices(NO_CHOICES);
    return taken;
  };

  /** Sends one queued message the way the composer's Send does; false when the agent or the delegation pair refused it. */
  const deliverQueued = async (sessionId: string, queued: QueuedMessage, mode: 'send' | 'resume') => {
    const session = sessionById(sessionId);
    if (!session) return false;
    const message = { text: queued.text, attachments: [...queued.attachments] };
    if (mode === 'resume') {
      return resumeSession(session, message, { keepUnsent: true });
    }
    if (delegation.sendBlockedReason(sessionId) !== null) return false;
    return sendTo(sessionId, message);
  };

  /** The composer's own rule for continuing an ended session: its agent is ready. */
  const canResumeSession = (sessionId: string) => {
    const session = sessionById(sessionId);
    return session !== undefined && !session.wasPrivate && session.status !== 'running' && agents.find((a) => a.id === session.profileId)?.detected === true;
  };

  const queue = useQueuedMessages({
    sessionIds: sessions.map((s) => s.id),
    deliver: deliverQueued,
    stop: handleInterrupt,
    giveBack: giveBackMessage,
    focusComposer: () => composerRef.current?.focus(),
    isWaiting: isSessionWaiting,
    isTurnUnderWay,
    isStarting,
    isEnded: (sessionId) => sessionById(sessionId)?.status !== 'running',
    canResume: canResumeSession,
    agentNameOf: (sessionId) => agents.find((a) => a.id === sessionById(sessionId)?.profileId)?.name ?? 'The agent',
    onNotice,
  });

  queueTurnSettledRef.current = queue.onTurnSettled;
  queueAgentEndedRef.current = queue.onAgentEnded;
  queuePromptStartedRef.current = queue.onPromptStarted;
  queuePromptUnsentRef.current = queue.onPromptUnsent;
  queueRewoundRef.current = queue.clearForRewind;

  // What was announced belongs to the session on screen: another session starts quiet.
  const { clearAnnouncement } = queue;
  useEffect(() => clearAnnouncement(), [activeSessionId, clearAnnouncement]);

  // A message sent while the agent works waits in a queue, unless review comments are held: those are marked Sent at Send.
  const canQueueActive =
    activeSession !== undefined &&
    isActiveRunning &&
    isAcpBusy(activeSessionId) &&
    !isStarting(activeSessionId) &&
    !isRestarting(activeSessionId);
  const isQueueingActive = canQueueActive && review.slot === null;
  const isQueueFull = isQueueingActive && queue.isFull(activeSessionId);

  /** What a delegation to an agent starts with: the picks, and the agent's remembered model and effort. */
  const delegationChoicesFor = (agentId: string): AcpChoices => delegationChoicesForOptions(agentOptions?.[agentId]);

  /** True when a message sent now joins the session's queue: a turn is under way (read from refs) and no comments are held. */
  const isQueueingNow = (sessionId: string) =>
    isQueueingActive && sessionId === activeSessionId && isTurnUnderWay(sessionId) && !isStarting(sessionId);

  /** Sends to the active session, continues it when it can be resumed, or starts a new one (or a run). */
  const handleSendMessage = (text: string, attachments?: string[]) => {
    const message = { text, attachments };
    // Not resumable, so it would fall through below and start a new session with the message.
    if (activeSession?.wasPrivate) {
      onNotice(OLD_PRIVATE_SESSION_NOTE);
      giveBackMessage(activeSession.id, text, attachments);
      return;
    }
    // Another agent is picked: the message starts its session with this conversation, and an @Agent at its start
    // is part of what that agent reads. Nothing goes out while this session's agent is in its turn or waits.
    if (activeSession !== undefined && agentSwitch.pendingOf(activeSession.id) !== undefined) {
      const sourceId = activeSession.id;
      if (isTurnUnderWay(sourceId) || isSessionWaiting(sourceId)) {
        giveBackMessage(sourceId, text, attachments);
        return;
      }
      // Comments written for this session's agent were added after the pick: they never go to another agent.
      if (review.slot?.sessionId === sourceId) {
        giveBackMessage(sourceId, text, attachments);
        onNotice(SWITCH_TEXT.reviewLock);
        return;
      }
      void agentSwitch.send(sourceId, attachments?.length ? { text, attachments } : { text }).then((isStarted) => {
        if (!isStarted) giveBackMessage(sourceId, text, attachments);
      });
      return;
    }
    // A mention is the whole message: it starts the other agent instead of sending this one.
    if (delegationMention !== null && activeSession !== undefined) {
      const sourceId = activeSession.id;
      const { agentId, task } = delegationMention;
      void delegation
        .start(sourceId, agentId, task, {
          attachments,
          choices: delegationChoicesFor(agentId),
        })
        .then((isStarted) => {
          if (!isStarted) giveBackMessage(sourceId, text, attachments);
        });
      return;
    }
    // While a turn runs, a message waits in the session's queue.
    if (activeSession !== undefined && isQueueingNow(activeSession.id)) {
      if (!queue.add(activeSession.id, text, attachments ?? [])) giveBackMessage(activeSession.id, text, attachments);
      return;
    }
    // The pair's report hand-over blocks both sides; nothing goes out, and held review comments stay held.
    if (activeSession !== undefined && delegation.sendBlockedReason(activeSession.id) !== null) {
      giveBackMessage(activeSession.id, text, attachments);
      return;
    }
    if (activeSession && isActiveRunning) {
      review.sendFrom(activeSession.id, text);
      void sendFromComposer(activeSession.id, message);
    } else if (activeSession && isResumable) {
      review.sendFrom(activeSession.id, text);
      void resumeSession(activeSession, message);
    } else if (isCompare) handleNewRun(message);
    else void handleNewSession(message);
  };

  return {
    queue,
    sendTo,
    sendFromComposer,
    resumeSession,
    canQueueActive,
    isQueueingActive,
    isQueueFull,
    handleSendMessage,
  };
}
