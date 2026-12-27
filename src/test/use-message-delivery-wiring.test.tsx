import { createRef, type MutableRefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ComposerHandle } from '../components/ComposerDock';
import { useMessageDeliveryWiring, type MessageDeliveryWiringDeps } from '../hooks/useMessageDeliveryWiring';
import { NO_CHOICES } from '../lib/acp-draft';
import type { AgentProfile, Session } from '../types';

const makeAgent = (id: string, name: string, detected = true): AgentProfile => ({
  id,
  name,
  command: id,
  detected,
  acp_args: [],
  source: 'registry',
  version: '1.0.0',
  distribution: 'npx',
  availability: detected ? 'ready' : 'not_installed',
  install_plan: null,
  description: null,
  installed_on_system: detected,
  listed: true,
});

const claude = makeAgent('claude-acp', 'Claude Code', true);

const makeSession = (id: string, overrides: Partial<Session> = {}): Session => ({
  id,
  name: `Session ${id}`,
  profileId: 'claude-acp',
  cwd: '/w/app',
  status: 'running',
  acpSessionId: `acp-${id}`,
  createdAt: 1,
  ...overrides,
});

function makeDeps(overrides: Partial<MessageDeliveryWiringDeps> = {}): MessageDeliveryWiringDeps {
  const composerRef = createRef<ComposerHandle | null>() as MutableRefObject<ComposerHandle | null>;
  composerRef.current = {
    insertPaths: vi.fn(),
    insertText: vi.fn(),
    restore: vi.fn(),
    giveBack: vi.fn(),
    holdsRestored: () => false,
    clear: vi.fn(),
    focus: vi.fn(),
  };
  return {
    sessions: [makeSession('s-1')],
    activeSession: makeSession('s-1'),
    activeSessionId: 's-1',
    isActiveRunning: true,
    isResumable: false,
    agents: [claude],
    agentOptions: undefined,
    transcripts: {},
    startChoices: NO_CHOICES,
    setAcpChoices: vi.fn(),
    isCompare: false,
    delegationMention: null,
    delegation: {
      start: vi.fn().mockResolvedValue(true),
      sendBlockedReason: () => null,
    },
    review: {
      slot: null,
      sendFrom: vi.fn(),
    },
    dropCompareSignIn: vi.fn(),
    sendAcp: vi.fn().mockResolvedValue(true),
    resumeAcp: vi.fn().mockResolvedValue(true),
    isAcpBusy: () => false,
    isTurnUnderWay: () => false,
    isStarting: () => false,
    isRestarting: () => false,
    isSessionWaiting: () => false,
    restartSession: vi.fn().mockResolvedValue(true),
    handleInterrupt: vi.fn(),
    handleNewRun: vi.fn(),
    handleNewSession: vi.fn().mockResolvedValue(undefined),
    patchSession: vi.fn(),
    giveBackMessage: vi.fn(),
    composerRef,
    onNotice: vi.fn(),
    queueTurnSettledRef: { current: () => {} },
    queueAgentEndedRef: { current: () => {} },
    queuePromptStartedRef: { current: () => {} },
    queuePromptUnsentRef: { current: () => {} },
    queueRewoundRef: { current: () => {} },
    agentSwitch: { pendingOf: () => undefined, send: vi.fn().mockResolvedValue(true) },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useMessageDeliveryWiring', () => {
  it('sendTo drops compare sign-in, calls sendAcp, and auto-names first message unless namedByUser', async () => {
    const deps = makeDeps({
      sessions: [
        makeSession('s-1', { name: 'Session #1' }),
        makeSession('s-2', { name: 'Session #2', namedByUser: true }),
      ],
    });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      const ok = await result.current.sendTo('s-1', { text: 'Refactor auth flow' });
      expect(ok).toBe(true);
    });
    expect(deps.dropCompareSignIn).toHaveBeenCalledWith('s-1');
    expect(deps.sendAcp).toHaveBeenCalledWith('s-1', 'Refactor auth flow', undefined);
    expect(deps.patchSession).toHaveBeenCalledWith('s-1', expect.objectContaining({ titleSource: undefined, name: expect.any(String) }));

    vi.mocked(deps.patchSession).mockClear();
    await act(async () => {
      await result.current.sendTo('s-2', { text: 'Do not rename me' });
    });
    expect(deps.patchSession).not.toHaveBeenCalled();
  });

  it('sendFromComposer respects delegation block and giveBack flag', async () => {
    const blockedDeps = makeDeps({
      delegation: {
        start: vi.fn().mockResolvedValue(true),
        sendBlockedReason: () => 'Waiting on worker report',
      },
    });
    const blocked = renderHook(() => useMessageDeliveryWiring(blockedDeps));
    await act(async () => {
      const sent = await blocked.result.current.sendFromComposer('s-1', { text: 'hello' }, true);
      expect(sent).toBe(false);
    });
    expect(blockedDeps.giveBackMessage).toHaveBeenCalledWith('s-1', 'hello', undefined);
    expect(blockedDeps.sendAcp).not.toHaveBeenCalled();

    const rejectedDeps = makeDeps({ sendAcp: vi.fn().mockResolvedValue(false) });
    const rejected = renderHook(() => useMessageDeliveryWiring(rejectedDeps));
    await act(async () => {
      const sent = await rejected.result.current.sendFromComposer('s-1', { text: 'retry' }, false);
      expect(sent).toBe(false);
    });
    expect(rejectedDeps.giveBackMessage).not.toHaveBeenCalled();
  });

  it('handleSendMessage routes @mention, busy queue vs ended turn, compare run, and review slots', async () => {
    // 1. @mention starts delegation and gives back on failure.
    const mentionFail = makeDeps({
      delegationMention: { agentId: 'claude-acp', task: 'check logs' },
      delegation: {
        start: vi.fn().mockResolvedValue(false),
        sendBlockedReason: () => null,
      },
    });
    const mentionHook = renderHook(() => useMessageDeliveryWiring(mentionFail));
    await act(async () => {
      mentionHook.result.current.handleSendMessage('@claude check logs', ['/a.ts']);
    });
    expect(mentionFail.delegation.start).toHaveBeenCalledWith('s-1', 'claude-acp', 'check logs', {
      attachments: ['/a.ts'],
      choices: expect.any(Object),
    });
    expect(mentionFail.giveBackMessage).toHaveBeenCalledWith('s-1', '@claude check logs', ['/a.ts']);

    // 2. Busy turn queues.
    const busyDeps = makeDeps({
      isAcpBusy: () => true,
      isTurnUnderWay: () => true,
    });
    const busyHook = renderHook(() => useMessageDeliveryWiring(busyDeps));
    expect(busyHook.result.current.isQueueingActive).toBe(true);
    act(() => {
      busyHook.result.current.handleSendMessage('queued prompt');
    });
    expect(busyHook.result.current.queue.queueOf('s-1')).toHaveLength(1);

    // 3. Active send calls review.sendFrom; compare draft calls handleNewRun.
    const sendFrom = vi.fn();
    const slot = { sessionId: 's-1', commentIds: ['c-1'] } as unknown as MessageDeliveryWiringDeps['review']['slot'];
    const reviewDeps = makeDeps({
      review: { slot, sendFrom },
    });
    const reviewHook = renderHook(() => useMessageDeliveryWiring(reviewDeps));
    await act(async () => {
      reviewHook.result.current.handleSendMessage('apply review');
    });
    expect(sendFrom).toHaveBeenCalledWith('s-1', 'apply review');
    expect(reviewDeps.sendAcp).toHaveBeenCalledWith('s-1', 'apply review', undefined);

    const compareDeps = makeDeps({
      activeSession: undefined,
      activeSessionId: '',
      isActiveRunning: false,
      isCompare: true,
    });
    const compareHook = renderHook(() => useMessageDeliveryWiring(compareDeps));
    act(() => {
      compareHook.result.current.handleSendMessage('compare prompt');
    });
    expect(compareDeps.handleNewRun).toHaveBeenCalledWith({ text: 'compare prompt', attachments: undefined });
  });
});

describe('sending while another agent is picked', () => {
  const pendingSwitch = (send = vi.fn().mockResolvedValue(true)) => ({
    pendingOf: (sessionId: string) => (sessionId === 's-1' ? { agentId: 'codex-acp', choices: NO_CHOICES } : undefined),
    send,
  });

  it('a pending switch sends through the switch, not to the source', async () => {
    const agentSwitch = pendingSwitch();
    const deps = makeDeps({ agentSwitch });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      result.current.handleSendMessage('Take over', ['/w/a.png']);
    });

    expect(agentSwitch.send).toHaveBeenCalledWith('s-1', { text: 'Take over', attachments: ['/w/a.png'] });
    expect(deps.sendAcp).not.toHaveBeenCalled();
  });

  it('a switch that fails gives the message back', async () => {
    const deps = makeDeps({ agentSwitch: pendingSwitch(vi.fn().mockResolvedValue(false)) });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      result.current.handleSendMessage('Take over', ['/w/a.png']);
    });

    expect(deps.giveBackMessage).toHaveBeenCalledWith('s-1', 'Take over', ['/w/a.png']);
  });

  it('a pending switch sends nothing while the source works or waits', async () => {
    for (const busy of [{ isTurnUnderWay: () => true }, { isSessionWaiting: () => true }]) {
      const agentSwitch = pendingSwitch();
      const deps = makeDeps({ agentSwitch, ...busy });
      const { result } = renderHook(() => useMessageDeliveryWiring(deps));

      await act(async () => {
        result.current.handleSendMessage('Take over');
      });

      expect(agentSwitch.send).not.toHaveBeenCalled();
      expect(deps.sendAcp).not.toHaveBeenCalled();
      expect(deps.giveBackMessage).toHaveBeenCalledWith('s-1', 'Take over', undefined);
    }
  });

  it('an @Agent prefix is not delegated while a switch is pending', async () => {
    const agentSwitch = pendingSwitch();
    const deps = makeDeps({ agentSwitch, delegationMention: { agentId: 'codex-acp', task: 'do it' } });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      result.current.handleSendMessage('@Codex do it');
    });

    expect(deps.delegation.start).not.toHaveBeenCalled();
    expect(agentSwitch.send).toHaveBeenCalled();
  });

  it('comments held for this session never go to the picked agent', async () => {
    const agentSwitch = pendingSwitch();
    const deps = makeDeps({
      agentSwitch,
      review: { slot: { sessionId: 's-1', commentIds: ['c-1'], lastTarget: null } as never, sendFrom: vi.fn() },
    });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      result.current.handleSendMessage('Review these');
    });

    expect(agentSwitch.send).not.toHaveBeenCalled();
    expect(deps.giveBackMessage).toHaveBeenCalledWith('s-1', 'Review these', undefined);
    expect(deps.onNotice).toHaveBeenCalledWith('Send or clear the review comments first.');
  });
});

describe('an old private session', () => {
  const oldPrivate = makeSession('s-1', { status: 'terminated', wasPrivate: true });

  it('is never resumed or restarted, and its message comes back', async () => {
    for (const acpSessionId of ['acp-s-1', null]) {
      const session = { ...oldPrivate, acpSessionId };
      const deps = makeDeps({ sessions: [session], activeSession: session, isActiveRunning: false, isResumable: true });
      const { result } = renderHook(() => useMessageDeliveryWiring(deps));

      await act(async () => {
        expect(await result.current.resumeSession(session, { text: 'go on' })).toBe(false);
      });

      expect(deps.resumeAcp).not.toHaveBeenCalled();
      expect(deps.restartSession).not.toHaveBeenCalled();
      expect(deps.patchSession).not.toHaveBeenCalled();
      expect(deps.giveBackMessage).toHaveBeenCalledWith('s-1', 'go on', undefined);
      expect(deps.onNotice).toHaveBeenCalledWith('Private mode was removed, so this session can only be read.');
    }
  });

  it('takes no message, and starts no new session with it', async () => {
    const deps = makeDeps({ sessions: [oldPrivate], activeSession: oldPrivate, isActiveRunning: false });
    const { result } = renderHook(() => useMessageDeliveryWiring(deps));

    await act(async () => {
      result.current.handleSendMessage('go on', ['/a.ts']);
    });

    expect(deps.handleNewSession).not.toHaveBeenCalled();
    expect(deps.sendAcp).not.toHaveBeenCalled();
    expect(deps.giveBackMessage).toHaveBeenCalledWith('s-1', 'go on', ['/a.ts']);
  });
});
