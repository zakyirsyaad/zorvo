import { useEffect, useRef } from 'react';
import { agentWorkOf, isSameAgentWork, mergedAgentWork } from '../lib/agent-work';
import type { ChatMessage, Session } from '../types';

/**
 * Records on each session the branches and pull requests its agent made, read from every loaded
 * transcript whenever it changes, so the sidebar can show them after a restart without loading
 * the transcript again. Caches the last scanned message array reference per session so streaming
 * in one session never rescans all other loaded transcripts on every frame.
 */
export function useAgentWork(
  sessions: readonly Session[],
  transcripts: Readonly<Record<string, readonly ChatMessage[] | undefined>>,
  patchSession: (sessionId: string, patch: Partial<Session>) => void,
): void {
  const scannedRef = useRef<Map<string, readonly ChatMessage[]>>(new Map());
  useEffect(() => {
    const scanned = scannedRef.current;
    const liveIds = new Set<string>();
    for (const session of sessions) {
      liveIds.add(session.id);
      const messages = transcripts[session.id];
      if (!messages || scanned.get(session.id) === messages) continue;
      scanned.set(session.id, messages);
      const next = mergedAgentWork(session.agentWork, agentWorkOf(messages));
      if (next && !isSameAgentWork(session.agentWork, next)) patchSession(session.id, { agentWork: next });
    }
    for (const id of scanned.keys()) {
      if (!liveIds.has(id)) scanned.delete(id);
    }
  }, [sessions, transcripts, patchSession]);
}
