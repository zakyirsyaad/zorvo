import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Debounce before pre-warming a draft agent so rapid picker changes do not spawn unused processes. */
export const PREWARM_DEBOUNCE_MS = 500;

export interface DraftPrewarmInput {
  /** True only for a single-agent, non-private, ready new-session draft. */
  enabled: boolean;
  profileId?: string;
  cwd?: string;
}

/**
 * Best-effort draft pre-warming: asks the backend to run `spawn` + `initialize` (never `session/new`)
 * while the user is composing on a new-session draft, shaving cold-start latency off the first send.
 */
export function useDraftPrewarm({ enabled, profileId, cwd }: DraftPrewarmInput): void {
  useEffect(() => {
    if (!enabled || !profileId || !cwd) return;
    const timer = setTimeout(() => {
      invoke("acp_prewarm_agent", { profileId, cwd }).catch(() => {});
    }, PREWARM_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [enabled, profileId, cwd]);
}
