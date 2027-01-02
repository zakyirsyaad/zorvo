import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { historyOf } from '../lib/child-history';
import type { ChatMessage } from '../types';

const READ_MS = 3_000;
/** The wait once `MAX_FAILURES` reads in a row failed. */
const SLOW_READ_MS = 30_000;
const MAX_FAILURES = 3;

/**
 * Everything the background agent on screen did, for an agent that only lists its newest steps over
 * ACP (Qwen Code). Read while its tab shows: every few seconds as long as it works, once when it ended.
 */
export function useAgentTaskChat({
  sessionId,
  taskId,
  isWorking,
}: {
  sessionId: string | null;
  /** Null while no such tab shows. */
  taskId: string | null;
  isWorking: boolean;
}): readonly ChatMessage[] | undefined {
  const [chat, setChat] = useState<{ key: string; answer: string; messages: ChatMessage[] } | null>(null);
  const key = sessionId !== null && taskId !== null ? JSON.stringify([sessionId, taskId]) : null;

  useEffect(() => {
    if (key === null) return;
    const [session, childId] = JSON.parse(key) as [string, string];
    let isCancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const read = async () => {
      const messages = await invoke('acp_child_history', { sessionId: session, childId }).then(historyOf, () => null);
      if (isCancelled) return;
      failures = messages ? 0 : failures + 1;
      if (messages) {
        const answer = JSON.stringify(messages);
        // The same run again keeps its messages, so nothing is drawn anew.
        setChat((prev) => (prev?.key === key && prev.answer === answer ? prev : { key, answer, messages }));
      }
      if (isWorking) timer = setTimeout(() => void read(), failures < MAX_FAILURES ? READ_MS : SLOW_READ_MS);
    };
    void read();
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [key, isWorking]);

  return chat && chat.key === key ? chat.messages : undefined;
}
