import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { parseAuthRequired, type AuthMethod } from '../lib/acp-auth';
import { createId } from '../lib/ids';
import { createPtyOutputStore, type PtyOutputStore } from '../lib/pty-output-store';

export type LoginOutcome =
  | { ok: true }
  | { ok: false; reason: string; cancelled?: boolean; methods?: AuthMethod[] };

export type SignInPhase = 'starting' | 'running' | 'checking' | 'failed';

export interface TerminalSignInState {
  terminalId: string;
  /** The agent signing in, for its logo; absent for a login that is not an agent's (GitHub). */
  profileId?: string;
  agentName: string;
  methodName: string;
  phase: SignInPhase;
  /** The agent's own interactive setup rather than a sign-in: the dialog reads "Set up <Agent>". */
  isSetup?: boolean;
  error?: string;
  /** Replaces the usual line shown while the terminal runs, for a login that needs more said about it. */
  note?: string;
}

export interface TerminalSignInRequest {
  profileId: string;
  cwd: string;
  agentName: string;
  method: AuthMethod;
}

type SignInTerminalEvent =
  | { terminalId: string; kind: 'output'; data: string }
  | { terminalId: string; kind: 'exit'; exitCode: number | null };

const CANCELLED: LoginOutcome = { ok: false, reason: 'Sign-in cancelled', cancelled: true };

interface Run {
  terminalId: string;
  /** The agent's own setup, which the user quits: any exit means it is done, whatever its code. */
  isSetup: boolean;
  isCancelled: boolean;
  isStarted: boolean;
  settle: (outcome: LoginOutcome) => void;
}

/**
 * Runs an agent's terminal sign-in and exposes its dialog state. The login
 * lives in a backend PTY; its screen goes to a store the dialog's terminal
 * replays, and nothing of it is kept once the dialog closes.
 */
export function useTerminalSignIn() {
  const [dialog, setDialog] = useState<TerminalSignInState | null>(null);
  const [output] = useState<PtyOutputStore>(() => createPtyOutputStore());
  const runRef = useRef<Run | null>(null);
  // Every run still live, by its terminal id: an event finds its own run even after a newer one started.
  const runsRef = useRef<Map<string, Run>>(new Map());

  const patch = useCallback((terminalId: string, change: Partial<TerminalSignInState>) => {
    setDialog((current) => (current?.terminalId === terminalId ? { ...current, ...change } : current));
  }, []);

  const finish = useCallback(
    (run: Run, outcome: LoginOutcome) => {
      runsRef.current.delete(run.terminalId);
      run.settle(outcome);
      if (!outcome.ok && !outcome.cancelled) patch(run.terminalId, { phase: 'failed', error: outcome.reason });
    },
    [patch],
  );

  useEffect(() => {
    const unlisten = listen<SignInTerminalEvent>('sign-in-terminal', ({ payload }) => {
      const run = runsRef.current.get(payload.terminalId);
      if (!run) return;
      if (payload.kind === 'output') {
        output.append(payload.terminalId, payload.data);
        return;
      }
      if (run.isCancelled) finish(run, CANCELLED);
      else if (run.isSetup || payload.exitCode === 0) finish(run, { ok: true });
      else finish(run, { ok: false, reason: `The sign-in ended with code ${payload.exitCode}` });
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [output, finish]);

  const run = useCallback(
    ({ profileId, cwd, agentName, method }: TerminalSignInRequest) => {
      // A newer login replaces the older one: that one ends as cancelled instead of hanging forever.
      const previous = runRef.current;
      if (previous) {
        previous.isCancelled = true;
        runsRef.current.delete(previous.terminalId);
        previous.settle(CANCELLED);
        if (previous.isStarted) {
          void invoke('terminate_session', { sessionId: previous.terminalId }).catch(() => {});
        }
        output.forget(previous.terminalId);
      }
      const terminalId = createId('signin');
      const isSetup = method.kind === 'setup';
      output.forget(terminalId);
      return new Promise<LoginOutcome>((resolve) => {
        let isSettled = false;
        const current: Run = {
          terminalId,
          isSetup,
          isCancelled: false,
          isStarted: false,
          settle: (outcome) => {
            if (isSettled) return;
            isSettled = true;
            resolve(outcome);
          },
        };
        runRef.current = current;
        runsRef.current.set(terminalId, current);
        // A setup's method name ("Use OpenAI API key") would mislead: the setup offers every provider.
        const methodName = isSetup ? `${agentName}'s own setup` : method.name;
        setDialog({ terminalId, profileId, agentName, methodName, phase: 'starting', ...(isSetup ? { isSetup } : {}) });

        // The setup names no method: the backend reads the program from the registry alone.
        const start = isSetup
          ? invoke('acp_start_agent_setup', { profileId, cwd, terminalId })
          : invoke('acp_start_terminal_sign_in', { profileId, cwd, methodId: method.id, terminalId });
        start.then(
          () => {
            current.isStarted = true;
            if (current.isCancelled) {
              void invoke('terminate_session', { sessionId: terminalId }).catch(() => {});
              current.settle(CANCELLED);
              return;
            }
            // The login may already have ended (its exit can beat this reply).
            setDialog((state) =>
              state?.terminalId === terminalId && state.phase === 'starting' ? { ...state, phase: 'running' } : state,
            );
          },
          (error: unknown) => {
            if (current.isCancelled) return current.settle(CANCELLED);
            const methods = parseAuthRequired(error);
            const reason = methods ? `${agentName} no longer offers this sign-in` : String(error);
            finish(current, methods ? { ok: false, reason, methods } : { ok: false, reason });
          },
        );
      });
    },
    [output, finish],
  );

  const showChecking = useCallback(() => {
    if (runRef.current) patch(runRef.current.terminalId, { phase: 'checking', error: undefined });
  }, [patch]);

  const fail = useCallback(
    (reason: string) => {
      if (runRef.current) patch(runRef.current.terminalId, { phase: 'failed', error: reason });
    },
    [patch],
  );

  const close = useCallback(() => {
    const current = runRef.current;
    runRef.current = null;
    if (current) runsRef.current.delete(current.terminalId);
    setDialog(null);
    if (!current) return;
    current.isCancelled = true;
    if (current.isStarted) {
      void invoke('terminate_session', { sessionId: current.terminalId }).catch(() => {});
      current.settle(CANCELLED);
    } else {
      // Still starting: the backend ends the agent it reads the method from and starts no terminal.
      // A terminal that started anyway is ended by the start handler.
      void invoke('acp_cancel_terminal_sign_in', { terminalId: current.terminalId }).catch(() => {});
    }
    output.forget(current.terminalId);
  }, [output]);

  const sendInput = useCallback((data: string) => {
    const current = runRef.current;
    if (current) void invoke('send_input', { sessionId: current.terminalId, data }).catch(() => {});
  }, []);

  const resize = useCallback((cols: number, rows: number) => {
    const current = runRef.current;
    if (current) void invoke('resize_session', { sessionId: current.terminalId, cols, rows }).catch(() => {});
  }, []);

  return { dialog, output, run, showChecking, fail, close, sendInput, resize };
}
