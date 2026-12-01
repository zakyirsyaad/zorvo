import { describe, expect, it } from 'vitest';
import {
  backgroundTurnSettleMs,
  CANCEL_SETTLE_MS,
  hasOpenRunningTool,
  isBackgroundTurnStartUpdate,
  isLiveWorkUpdate,
  isOpenTurnToolUpdate,
  isTurnActivePhase,
  isWorkingInSidebar,
  sessionPhaseOf,
  TEXT_IDLE_SETTLE_MS,
  TOOL_IDLE_SETTLE_MS,
  USAGE_SETTLE_MS,
  type SessionActivityInputs,
  type SessionPhase,
} from '../lib/session-activity';
import type { ChatMessage } from '../types';

const idleInputs: SessionActivityInputs = {
  isStarting: false,
  isRestarting: false,
  isPreparing: false,
  isPrompting: false,
  isBackgroundTurn: false,
  hasBackgroundTasks: false,
};

function agentMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'a-1', role: 'agent', content: '', timestamp: 2, ...overrides };
}

describe('sessionPhaseOf', () => {
  it('enforces strict phase precedence', () => {
    expect(sessionPhaseOf(idleInputs)).toBe('idle');
    expect(sessionPhaseOf({ ...idleInputs, hasBackgroundTasks: true })).toBe('background-tasks');
    expect(sessionPhaseOf({ ...idleInputs, hasBackgroundTasks: true, isBackgroundTurn: true })).toBe('background-turn');
    expect(
      sessionPhaseOf({ ...idleInputs, hasBackgroundTasks: true, isBackgroundTurn: true, isPrompting: true }),
    ).toBe('prompting');
    expect(
      sessionPhaseOf({
        ...idleInputs,
        hasBackgroundTasks: true,
        isBackgroundTurn: true,
        isPrompting: true,
        isPreparing: true,
      }),
    ).toBe('preparing');
    expect(
      sessionPhaseOf({
        ...idleInputs,
        hasBackgroundTasks: true,
        isBackgroundTurn: true,
        isPrompting: true,
        isPreparing: true,
        isStarting: true,
      }),
    ).toBe('starting');
    expect(
      sessionPhaseOf({
        ...idleInputs,
        isPreparing: true,
        isRestarting: true,
      }),
    ).toBe('starting');
  });
});

describe('phase predicates', () => {
  const allPhases: SessionPhase[] = ['starting', 'preparing', 'prompting', 'background-turn', 'background-tasks', 'idle'];

  it('marks only active turns as turn-active', () => {
    expect(allPhases.filter(isTurnActivePhase)).toEqual(['starting', 'preparing', 'prompting', 'background-turn']);
  });

  it('includes background-tasks in sidebar working', () => {
    expect(allPhases.filter(isWorkingInSidebar)).toEqual([
      'starting',
      'preparing',
      'prompting',
      'background-turn',
      'background-tasks',
    ]);
  });
});

describe('isBackgroundTurnStartUpdate and isLiveWorkUpdate', () => {
  it('recognizes updates that start a background turn', () => {
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'tool_call', toolCallId: 't-1' })).toBe(true);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'plan', entries: [] })).toBe(true);
    expect(
      isBackgroundTurnStartUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }),
    ).toBe(true);
    expect(
      isBackgroundTurnStartUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }),
    ).toBe(true);
  });

  it('rejects tool_call_update, empty chunks, metadata updates, and malformed values as background-turn starters', () => {
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't-1' })).toBe(false);
    expect(
      isBackgroundTurnStartUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } }),
    ).toBe(false);
    expect(
      isBackgroundTurnStartUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } }),
    ).toBe(false);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100 })).toBe(false);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] })).toBe(false);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'code' })).toBe(false);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'config_option_update', configOptions: [] })).toBe(false);
    expect(isBackgroundTurnStartUpdate({ sessionUpdate: 'session_info_update', title: 'New' })).toBe(false);
    expect(isBackgroundTurnStartUpdate(null)).toBe(false);
    expect(isBackgroundTurnStartUpdate('tool_call')).toBe(false);
    expect(isBackgroundTurnStartUpdate([])).toBe(false);
  });

  it('treats tool_call_update as live work for refreshing an active background turn', () => {
    expect(isLiveWorkUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't-1' })).toBe(true);
    expect(isLiveWorkUpdate({ sessionUpdate: 'tool_call', toolCallId: 't-1' })).toBe(true);
    expect(isLiveWorkUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100 })).toBe(false);
  });

  it('matches isOpenTurnToolUpdate only when toolCallId belongs to an open reply', () => {
    const completed = agentMessage({
      id: 'a-old',
      isComplete: true,
      tools: [{ id: 'bg-1', name: 'cargo test', status: 'running', kind: 'execute' }],
    });
    const open = agentMessage({
      id: 'a-new',
      tools: [{ id: 't-2', name: 'git push', status: 'running', kind: 'execute' }],
    });
    expect(isOpenTurnToolUpdate([completed, open], { sessionUpdate: 'tool_call_update', toolCallId: 'bg-1' })).toBe(false);
    expect(isOpenTurnToolUpdate([completed, open], { sessionUpdate: 'tool_call_update', toolCallId: 't-2' })).toBe(true);
    expect(isOpenTurnToolUpdate([completed, open], { sessionUpdate: 'tool_call', toolCallId: 't-2' })).toBe(false);
  });
});

describe('hasOpenRunningTool', () => {
  it('detects running tools only in open replies, ignoring completed replies', () => {
    const completedWithRunning = agentMessage({
      id: 'a-old',
      isComplete: true,
      tools: [{ id: 'bg-1', name: 'cargo test', status: 'running', kind: 'execute' }],
    });
    expect(hasOpenRunningTool([completedWithRunning])).toBe(false);

    const openWithRunning = agentMessage({
      id: 'a-new',
      tools: [{ id: 't-2', name: 'git push', status: 'running', kind: 'execute' }],
    });
    expect(hasOpenRunningTool([completedWithRunning, openWithRunning])).toBe(true);

    const openCompletedTool = agentMessage({
      id: 'a-new',
      tools: [{ id: 't-2', name: 'git push', status: 'completed', kind: 'execute' }],
    });
    expect(hasOpenRunningTool([completedWithRunning, openCompletedTool])).toBe(false);
  });
});

describe('backgroundTurnSettleMs', () => {
  it('exports the pinned settle constants', () => {
    expect(USAGE_SETTLE_MS).toBe(1_500);
    expect(TEXT_IDLE_SETTLE_MS).toBe(5_000);
    expect(TOOL_IDLE_SETTLE_MS).toBe(45_000);
    expect(CANCEL_SETTLE_MS).toBe(1_500);
  });

  it('holds (returns null) while a tool is running in an open reply or user input is awaited', () => {
    const running = [
      agentMessage({
        content: 'working',
        tools: [{ id: 't-1', name: 'cargo test', status: 'running', kind: 'execute' }],
      }),
    ];
    expect(backgroundTurnSettleMs(running, { sessionUpdate: 'usage_update' }, false)).toBeNull();
    expect(
      backgroundTurnSettleMs(running, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, false),
    ).toBeNull();

    const clean = [agentMessage({ content: 'done' })];
    expect(backgroundTurnSettleMs(clean, { sessionUpdate: 'usage_update' }, true)).toBeNull();
  });

  it('uses fast settle on usage_update when not held', () => {
    const clean = [agentMessage({ content: 'done' })];
    expect(backgroundTurnSettleMs(clean, { sessionUpdate: 'usage_update', used: 10, size: 100 }, false)).toBe(USAGE_SETTLE_MS);
  });

  it('uses short idle settle after streamed assistant text and long settle after tool/thought/plan without text', () => {
    const withText = [agentMessage({ content: 'All checks passed.' })];
    expect(
      backgroundTurnSettleMs(
        withText,
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } },
        false,
      ),
    ).toBe(TEXT_IDLE_SETTLE_MS);

    const noText = [
      agentMessage({
        content: '',
        tools: [{ id: 't-1', name: 'git status', status: 'completed', kind: 'execute' }],
      }),
    ];
    expect(backgroundTurnSettleMs(noText, { sessionUpdate: 'tool_call_update', toolCallId: 't-1' }, false)).toBe(
      TOOL_IDLE_SETTLE_MS,
    );
    expect(
      backgroundTurnSettleMs(
        noText,
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } },
        false,
      ),
    ).toBe(TOOL_IDLE_SETTLE_MS);
    expect(backgroundTurnSettleMs(noText, { sessionUpdate: 'plan', entries: [] }, false)).toBe(TOOL_IDLE_SETTLE_MS);
  });
});
