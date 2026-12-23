import { useCallback, useEffect, useRef } from 'react';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { AgentProfile, ChatMessage, Session } from '../types';
import { removedAgentNameFor, type EnabledSettings } from '../lib/enabled-agents';
import {
  POPOUT_ACTION_EVENT,
  POPOUT_CLOSED_EVENT,
  POPOUT_HOST_READY_EVENT,
  POPOUT_READY_EVENT,
  SESSION_SNAPSHOT_EVENT,
  type PopoutAction,
  type PopoutActionPayload,
  type PopoutReadyPayload,
  type SessionLiveStatus,
  type SessionSnapshotPayload,
  IDLE_STATUS,
  buildSessionSnapshot,
  changedSince,
} from '../lib/popout-bridge';
import { wellFormed } from '../lib/well-formed';
import { useLatest } from './useLatest';

export interface PopoutHostOptions {
  sessions: readonly Session[];
  /** Whether the saved sessions are read. Until then no popout is called, or it would hear that its session is gone. */
  isLoaded?: boolean;
  transcripts: Record<string, ChatMessage[]>;
  ensureLoaded: (sessionId: string) => void;
  onAction: (sessionId: string, action: Exclude<PopoutAction, { kind: 'add-agent' }>) => void;
  /** The agent's live status (busy, waiting, context use), sent along with each snapshot. */
  statusOf?: (sessionId: string) => SessionLiveStatus;
  /**
   * What a popout needs to offer Add for a session whose agent was removed: it is sent the agent's name,
   * and its Add is performed here with `addAgent`.
   */
  agentCatalog?: {
    agents: readonly AgentProfile[];
    settings: EnabledSettings;
    addAgent: (agentId: string) => void;
  };
}

/** How often a popout hears of a session that keeps changing: a streaming agent changes it every frame. */
const SNAPSHOT_INTERVAL_MS = 100;

interface SentSnapshot {
  session: Session | undefined;
  messages: ChatMessage[] | undefined;
  statusKey: string;
  /** `performance.now()` when it went out. */
  sentAt: number;
}

/** The name of the session's agent when it was removed and the session is not running, else null. */
function removedAgentNameOf(
  session: Session | undefined,
  catalog: PopoutHostOptions['agentCatalog'],
): string | null {
  return catalog ? removedAgentNameFor(session, catalog.agents, catalog.settings) : null;
}

const statusKeyOf = (status: SessionLiveStatus, removedAgentName: string | null) =>
  JSON.stringify([status, removedAgentName]);

/**
 * Main-window side of the popout bridge: answers popouts with snapshots of
 * their session, re-sends a snapshot whenever that session changes, and
 * performs the actions popouts forward.
 */
export function usePopoutHost({
  sessions,
  isLoaded = true,
  transcripts,
  ensureLoaded,
  onAction,
  statusOf = () => IDLE_STATUS,
  agentCatalog,
}: PopoutHostOptions): void {
  // Open popouts, with what each was last sent: a snapshot goes out only when
  // that session, its transcript (both replaced, never mutated) or its agent's
  // live status changed.
  const poppedOutRef = useRef(new Map<string, SentSnapshot>());
  const latest = useLatest({ sessions, transcripts, ensureLoaded, onAction, statusOf, agentCatalog });
  // The changes that wait for their interval to pass, one timer per session.
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Settles once a popout's request would be heard.
  const listeningRef = useRef<Promise<unknown>>(Promise.resolve());
  // Settles once the last snapshot has reached the popouts.
  const sendingRef = useRef<Promise<unknown>>(Promise.resolve());

  /**
   * Sends snapshots one after another. Tauri runs each `emit` as a task of its own, so a small update
   * could overtake the whole conversation it builds on, which would then put the old messages back.
   */
  const send = useCallback((payload: SessionSnapshotPayload) => {
    const snapshot = wellFormed(payload);
    sendingRef.current = sendingRef.current.then(() => emit(SESSION_SNAPSHOT_EVENT, snapshot)).catch(() => {});
  }, []);

  const snapshotNow = useCallback(
    (sessionId: string) => {
      const { sessions: current, transcripts: messages, statusOf: liveStatusOf, agentCatalog: catalog } = latest.current;
      const session = current.find((s) => s.id === sessionId);
      const status = liveStatusOf(sessionId);
      const removedName = removedAgentNameOf(session, catalog);
      return {
        payload: buildSessionSnapshot(sessionId, current, messages, status, removedName),
        state: { session, messages: messages[sessionId], statusKey: statusKeyOf(status, removedName) },
      };
    },
    [latest],
  );

  /** Answers a popout that asked, with the whole conversation. The next change need not wait for the interval. */
  const answer = useCallback(
    (sessionId: string) => {
      const { payload, state } = snapshotNow(sessionId);
      poppedOutRef.current.set(sessionId, { ...state, sentAt: -Infinity });
      send(payload);
    },
    [snapshotNow, send],
  );

  /** Sends an open popout what changed, now or once the interval has passed. */
  const sync = useCallback(
    (sessionId: string) => {
      const timers = timersRef.current;
      const run = () => {
        const last = poppedOutRef.current.get(sessionId);
        if (!last) return;
        const { payload, state } = snapshotNow(sessionId);
        if (state.session === last.session && state.messages === last.messages && state.statusKey === last.statusKey) return;
        const now = performance.now();
        const wait = last.sentAt + SNAPSHOT_INTERVAL_MS - now;
        if (wait <= 0) {
          poppedOutRef.current.set(sessionId, { ...state, sentAt: now });
          send(changedSince(payload, last.messages ?? []));
        } else if (!timers.has(sessionId)) {
          const runLater = () => {
            timers.delete(sessionId);
            run();
          };
          timers.set(sessionId, setTimeout(runLater, wait));
        }
      };
      run();
    },
    [snapshotNow, send],
  );

  useEffect(() => {
    const timers = timersRef.current;
    let isCancelled = false;
    const unlisteners: UnlistenFn[] = [];
    const keep = (unlisten: UnlistenFn) => (isCancelled ? unlisten() : unlisteners.push(unlisten));

    listeningRef.current = listen<PopoutReadyPayload>(POPOUT_READY_EVENT, ({ payload }) => {
      latest.current.ensureLoaded(payload.sessionId);
      answer(payload.sessionId);
    })
      .then(keep)
      .catch(() => {});

    listen<PopoutReadyPayload>(POPOUT_CLOSED_EVENT, ({ payload }) => {
      poppedOutRef.current.delete(payload.sessionId);
    })
      .then(keep)
      .catch(() => {});

    listen<PopoutActionPayload>(POPOUT_ACTION_EVENT, ({ payload }) => {
      const { action } = payload;
      if (action.kind !== 'add-agent') return latest.current.onAction(payload.sessionId, action);
      const session = latest.current.sessions.find((s) => s.id === payload.sessionId);
      if (session) latest.current.agentCatalog?.addAgent(session.profileId);
    })
      .then(keep)
      .catch(() => {});

    return () => {
      isCancelled = true;
      unlisteners.forEach((unlisten) => unlisten());
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, [latest, answer]);

  // The open popouts are known only in memory, so a page that starts anew calls them.
  useEffect(() => {
    if (!isLoaded) return;
    let isCancelled = false;
    listeningRef.current
      .then(() => (isCancelled ? undefined : emit(POPOUT_HOST_READY_EVENT)))
      .catch(() => {});
    return () => {
      isCancelled = true;
    };
  }, [isLoaded]);

  // Keep every open popout in sync, sending only what changed. Runs after
  // every render: the live status lives outside sessions and transcripts.
  useEffect(() => {
    [...poppedOutRef.current.keys()].forEach(sync);
  });
}
