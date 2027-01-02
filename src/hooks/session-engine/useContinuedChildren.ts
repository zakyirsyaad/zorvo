import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { continuedChildOf, hasAnswered, historyOf } from '../../lib/child-history';
import type { ChatMessage } from '../../types';
import { useLatest } from '../useLatest';

const FIRST_READ_MS = 5_000;
const READ_MS = 10_000;
/** The wait once a run reads as done, or has not changed for `QUIET_AFTER_MS`. */
const QUIET_READ_MS = 60_000;
const QUIET_AFTER_MS = 5 * 60_000;
/** How long an answer must stand before the subagent reads as done. */
const ANSWER_STANDS_MS = 30_000;
/** How long one without an answer may stand still before it is let go. */
const LOST_AFTER_MS = 30 * 60_000;
/** Reads that fail in a row before the subagent is let go. */
const MAX_FAILURES = 3;

/** What the agent itself would have sent as `opencode/session/child_update`. */
export interface ChildReport {
  childSessionId: string;
  title?: string;
  type: 'status' | 'update';
  status?: 'running' | 'completed';
}

export interface ContinuedChildrenCallbacks {
  onReport: (sessionId: string, report: ChildReport) => void;
  onHistory: (sessionId: string, childId: string, messages: ChatMessage[]) => void;
  /** Its run can no longer be read, so nothing is known about it. */
  onLost: (sessionId: string, childId: string) => void;
}

export interface ContinuedChildren {
  /** Call for each live ACP v1 update of a session. */
  noteUpdate: (sessionId: string, update: unknown) => void;
  /** The agent reports this child itself. */
  noteReported: (sessionId: string, childId: string) => void;
  /** The session's agent process is gone. */
  forget: (sessionId: string) => void;
}

interface SessionChildren {
  reported: Set<string>;
  /** The calls that go on with a child: call id -> child id. */
  calls: Map<string, string>;
  stops: Map<string, () => void>;
}

/**
 * OpenCode reports only the subagents its running process started. One of an earlier process that it
 * goes on with says nothing, not even that it ended, so Zorvo reads its run. It reads as done once an
 * answer stands, and as working again when more follows.
 */
export function useContinuedChildren(callbacks: ContinuedChildrenCallbacks): ContinuedChildren {
  const latest = useLatest(callbacks);
  const [children] = useState(() => createContinuedChildren(latest));
  useEffect(() => children.stopAll, [children]);
  return children;
}

function createContinuedChildren(latest: { readonly current: ContinuedChildrenCallbacks }) {
  const sessions = new Map<string, SessionChildren>();

  const of = (sessionId: string): SessionChildren => {
    const known = sessions.get(sessionId);
    if (known) return known;
    const created: SessionChildren = { reported: new Set(), calls: new Map(), stops: new Map() };
    sessions.set(sessionId, created);
    return created;
  };

  const follow = (sessionId: string, childId: string, title: string | undefined): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isStopped = false;
    let failures = 0;
    let seen: string | undefined;
    let changedAt = Date.now();
    let isDone = false;
    const report = (rest: Pick<ChildReport, 'type' | 'status'>) =>
      latest.current.onReport(sessionId, { childSessionId: childId, ...(title === undefined ? {} : { title }), ...rest });
    const stop = () => {
      isStopped = true;
      clearTimeout(timer);
      of(sessionId).stops.delete(childId);
    };

    const letGo = () => {
      stop();
      latest.current.onLost(sessionId, childId);
    };

    const read = async () => {
      const messages = await invoke('acp_child_history', { sessionId, childId }).then(historyOf, () => null);
      if (isStopped) return;
      if (!messages) {
        failures += 1;
        if (failures >= MAX_FAILURES) {
          letGo();
          return;
        }
      } else {
        failures = 0;
        const now = JSON.stringify(messages);
        if (now !== seen) {
          seen = now;
          changedAt = Date.now();
          latest.current.onHistory(sessionId, childId, messages);
          report(isDone ? { type: 'status', status: 'running' } : { type: 'update' });
          isDone = false;
        } else if (!isDone && Date.now() - changedAt >= ANSWER_STANDS_MS && hasAnswered(messages)) {
          isDone = true;
          report({ type: 'status', status: 'completed' });
        }
      }
      const unchangedFor = Date.now() - changedAt;
      if (isDone && unchangedFor >= QUIET_AFTER_MS) {
        stop();
        return;
      }
      if (unchangedFor >= LOST_AFTER_MS) {
        letGo();
        return;
      }
      timer = setTimeout(() => void read(), isDone || unchangedFor >= QUIET_AFTER_MS ? QUIET_READ_MS : READ_MS);
    };

    report({ type: 'status', status: 'running' });
    timer = setTimeout(() => void read(), FIRST_READ_MS);
    return stop;
  };

  return {
    noteUpdate: (sessionId: string, update: unknown) => {
      if (typeof update !== 'object' || update === null) return;
      const { toolCallId, status } = update as { toolCallId?: unknown; status?: unknown };
      if (typeof toolCallId !== 'string') return;
      const going = sessions.get(sessionId)?.calls.get(toolCallId);
      if (going !== undefined) {
        const stop = status === 'failed' ? of(sessionId).stops.get(going) : undefined;
        if (!stop) return;
        stop();
        latest.current.onLost(sessionId, going);
        return;
      }
      const child = continuedChildOf(update);
      if (!child || status === 'failed') return;
      const { reported, calls, stops } = of(sessionId);
      if (reported.has(child.childId)) return;
      calls.set(toolCallId, child.childId);
      stops.get(child.childId)?.();
      stops.set(child.childId, follow(sessionId, child.childId, child.title));
    },
    noteReported: (sessionId: string, childId: string) => {
      const { reported, stops } = of(sessionId);
      reported.add(childId);
      stops.get(childId)?.();
    },
    forget: (sessionId: string) => {
      const known = sessions.get(sessionId);
      if (known) [...known.stops.values()].forEach((stop) => stop());
      sessions.delete(sessionId);
    },
    stopAll: () => {
      for (const { stops } of sessions.values()) [...stops.values()].forEach((stop) => stop());
    },
  };
}
