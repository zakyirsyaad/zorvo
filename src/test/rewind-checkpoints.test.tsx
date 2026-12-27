import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatCanvas } from '../components/ChatCanvas';
import { useSessionRewind, type SessionRewindDeps } from '../hooks/useSessionRewind';
import { NO_CHOICES } from '../lib/acp-draft';
import { changedFilesOf, createTurnCheckpoint, isValidCheckpoint, type RestoredFiles } from '../lib/turn-checkpoints';
import type { ChatMessage, Session } from '../types';

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const tauriInternals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;

const VALID_SHA = 'a'.repeat(40);

const session: Session = {
  id: 's1',
  name: 'Session 1',
  profileId: 'claude-acp',
  cwd: '/w/repo',
  status: 'running',
  acpSessionId: 'acp-1',
  createdAt: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('turn-checkpoints helper', () => {
  it('validates tree hashes and returns null outside a git repo or on failure', async () => {
    expect(isValidCheckpoint(VALID_SHA)).toBe(true);
    expect(isValidCheckpoint('not-a-hash')).toBe(false);

    vi.spyOn(tauriInternals(), 'invoke').mockResolvedValueOnce(VALID_SHA);
    expect(await createTurnCheckpoint('/w/repo')).toBe(VALID_SHA);

    vi.spyOn(tauriInternals(), 'invoke').mockRejectedValueOnce(new Error('not git'));
    expect(await createTurnCheckpoint('/tmp/plain')).toBeNull();
  });
});

describe('useSessionRewind file restore', () => {
  const userMsg: ChatMessage = {
    id: 'm1',
    role: 'user',
    content: 'edit app.ts',
    timestamp: 10,
    checkpoint: VALID_SHA,
  };
  const agentMsg: ChatMessage = {
    id: 'm2',
    role: 'agent',
    content: 'done',
    timestamp: 20,
    tools: [
      { id: 't1', name: 'Edit', kind: 'edit', status: 'completed', details: [{ kind: 'diff', path: '/w/repo/src/app.ts', isNewFile: false, rows: [{ kind: 'removed', text: 'old' }] }] },
      { id: 't2', name: 'Read', kind: 'read', status: 'completed', details: [{ kind: 'changed', path: '/w/repo/README.md' }] },
    ],
  };

  function setup(overrides: Partial<SessionRewindDeps> = {}) {
    const deps: SessionRewindDeps = {
      agents: [],
      transcripts: { s1: [userMsg, agentMsg] },
      acp: { info: {}, start: vi.fn().mockResolvedValue(true), stop: vi.fn().mockResolvedValue(true) },
      patchSession: vi.fn(),
      updateMessages: vi.fn(),
      onRestore: vi.fn(),
      onGiveBack: vi.fn(),
      onNotice: vi.fn(),
      onRewound: vi.fn(),
      onFilesRestored: vi.fn(),
      ...overrides,
    };
    return { deps, ...renderHook(() => useSessionRewind(deps)) };
  }

  it('does not restore files on a plain chat rewind', async () => {
    const spy = vi.spyOn(tauriInternals(), 'invoke');
    const { result } = setup();

    act(() => result.current.rewind(session, 'm1'));
    await act(async () => Promise.resolve());

    expect(spy).not.toHaveBeenCalledWith('restore_turn_checkpoint', expect.anything(), undefined);
  });

  it('waits for acp.stop, restores checkpoint files, reloads Changes, and blocks restart until restore settles', async () => {
    let resolveStop!: (v: boolean) => void;
    const stopPromise = new Promise<boolean>((res) => {
      resolveStop = res;
    });
    let resolveRestore!: (restored: RestoredFiles) => void;
    const restorePromise = new Promise<RestoredFiles>((res) => {
      resolveRestore = res;
    });

    const spy = vi.spyOn(tauriInternals(), 'invoke').mockImplementation((cmd) => {
      if (cmd === 'restore_turn_checkpoint') return restorePromise;
      if (cmd === 'write_fork_handoff') return Promise.resolve('/tmp/rewind-handoff.md');
      return Promise.resolve(undefined);
    });
    const startMock = vi.fn().mockResolvedValue(true);
    const { result, deps } = setup({
      acp: { info: {}, start: startMock, stop: vi.fn(() => stopPromise) },
    });

    act(() => {
      result.current.rewind(session, 'm1', { restoreFiles: true });
    });

    // Must not restore files while agent process is still stopping.
    expect(spy).not.toHaveBeenCalledWith('restore_turn_checkpoint', expect.anything(), undefined);

    await act(async () => {
      resolveStop(true);
      await Promise.resolve();
    });
    expect(spy).toHaveBeenCalledWith(
      'restore_turn_checkpoint',
      {
        path: '/w/repo',
        checkpoint: VALID_SHA,
        files: [
          { path: '/w/repo/src/app.ts', firstCheckpoint: VALID_SHA, isNewFile: false },
          { path: '/w/repo/README.md', firstCheckpoint: VALID_SHA, isNewFile: false },
        ],
      },
      undefined,
    );

    // Triggering restart before restore finishes must wait for restore to complete first.
    let restartDone = false;
    await act(async () => {
      void result.current
        .restart({ ...session, status: 'terminated', acpSessionId: null }, { text: 'retry' }, NO_CHOICES)
        .then(() => {
          restartDone = true;
        });
      await Promise.resolve();
    });
    expect(startMock).not.toHaveBeenCalled();
    expect(restartDone).toBe(false);

    await act(async () => {
      resolveRestore({ changed: 3, kept: [] });
      await restorePromise;
    });

    expect(deps.onFilesRestored).toHaveBeenCalledTimes(1);
    expect(deps.onNotice).toHaveBeenCalledWith('Rewound chat and restored 3 files.', 'info');
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ changed: 2, kept: ['notes.md'] }, 'Rewound chat and restored 2 files. Kept notes.md: it is not in the checkpoint and may be yours.'],
    [{ changed: 0, kept: ['a.md', 'b.md'] }, 'Rewound chat. Kept a.md and b.md: they are not in the checkpoint and may be yours.'],
    [
      { changed: 1, kept: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'] },
      'Rewound chat and restored 1 file. Kept a.md, b.md, c.md and 2 more: they are not in the checkpoint and may be yours.',
    ],
  ])('names the files it kept because they may be the user\'s', async (restored, notice) => {
    vi.spyOn(tauriInternals(), 'invoke').mockImplementation((cmd) =>
      Promise.resolve(cmd === 'restore_turn_checkpoint' ? restored : undefined),
    );
    const { result, deps } = setup();

    await act(async () => {
      result.current.rewind(session, 'm1', { restoreFiles: true });
    });

    expect(deps.onNotice).toHaveBeenCalledWith(notice, 'warning');
  });

  it('keeps chat rewound and notifies with an error if restore fails', async () => {
    vi.spyOn(tauriInternals(), 'invoke').mockImplementation((cmd) =>
      cmd === 'restore_turn_checkpoint' ? Promise.reject('missing tree object') : Promise.resolve(undefined),
    );
    const { result, deps } = setup();

    await act(async () => {
      result.current.rewind(session, 'm1', { restoreFiles: true });
    });

    expect(deps.onRewound).toHaveBeenCalledWith('s1');
    expect(deps.onNotice).toHaveBeenCalledWith('Rewound chat, but could not restore files: missing tree object');
  });
});

describe('restore scope', () => {
  it('restores nothing when the agent reported no changed files', async () => {
    const spy = vi.spyOn(tauriInternals(), 'invoke').mockResolvedValue(undefined);
    const deps: SessionRewindDeps = {
      agents: [],
      transcripts: { s1: [{ id: 'm1', role: 'user', content: 'look', timestamp: 1, checkpoint: VALID_SHA }, { id: 'm2', role: 'agent', content: 'ok', timestamp: 2 }] },
      acp: { info: {}, start: vi.fn().mockResolvedValue(true), stop: vi.fn().mockResolvedValue(true) },
      patchSession: vi.fn(),
      updateMessages: vi.fn(),
      onRestore: vi.fn(),
      onGiveBack: vi.fn(),
      onNotice: vi.fn(),
    };
    const { result } = renderHook(() => useSessionRewind(deps));
    await act(async () => {
      result.current.rewind(session, 'm1', { restoreFiles: true });
      await Promise.resolve();
    });
    expect(spy).not.toHaveBeenCalledWith('restore_turn_checkpoint', expect.anything(), undefined);
    expect(deps.onNotice).toHaveBeenCalledWith('Rewound chat. The agent reported no file changes after that message.', 'info');
  });

  it('lists only files the agent changed, never ones it read', () => {
    const messages: ChatMessage[] = [
      {
        id: 'a',
        role: 'agent',
        content: '',
        timestamp: 1,
        tools: [
          { id: '1', name: 'Write', kind: 'edit', status: 'completed', details: [{ kind: 'diff', path: 'new.ts', isNewFile: true, rows: [] }] },
          { id: '2', name: 'Read', kind: 'read', status: 'completed', locations: ['docs.md'] },
          { id: '3', name: 'Edit', kind: 'edit', status: 'failed', details: [{ kind: 'diff', path: 'new.ts', isNewFile: false, rows: [] }] },
        ],
      },
    ];
    expect(changedFilesOf(messages)).toEqual([{ path: 'new.ts', firstCheckpoint: null, isNewFile: true }]);
  });

  it('says for each file which turn changed it first and whether it was there before', () => {
    const LATER_SHA = 'b'.repeat(40);
    const user = (id: string, checkpoint?: string): ChatMessage => ({ id, role: 'user', content: id, timestamp: 1, ...(checkpoint ? { checkpoint } : {}) });
    const edits = (id: string, ...details: NonNullable<NonNullable<ChatMessage['tools']>[number]['details']>): ChatMessage => ({
      id,
      role: 'agent',
      content: '',
      timestamp: 1,
      tools: details.map((detail, index) => ({ id: `${id}-${index}`, name: 'Edit', kind: 'edit', status: 'completed', details: [detail] })),
    });
    const added = { kind: 'added', text: 'x' } as const;

    expect(
      changedFilesOf([
        user('u1', VALID_SHA),
        edits('a1', { kind: 'diff', path: 'made.ts', isNewFile: true, rows: [added] }),
        user('u2', LATER_SHA),
        edits(
          'a2',
          // The agent changes its own file again: its first change still says it made it.
          { kind: 'diff', path: 'made.ts', isNewFile: false, rows: [{ kind: 'removed', text: 'x' }] },
          { kind: 'diff', path: 'notes.md', isNewFile: false, rows: [{ kind: 'context', text: 'mine' }, added] },
          // Some agents send an empty old text for a new file, so nothing old in it says nothing.
          { kind: 'diff', path: 'empty-before.md', isNewFile: false, rows: [added] },
          // A change too large to keep was to a file that had text.
          { kind: 'changed', path: 'large.csv' },
          { kind: 'changed', path: 'large-new.csv', isNewFile: true },
        ),
        // A turn whose checkpoint could not be taken: nothing says what was there before it.
        user('u3'),
        edits('a3', { kind: 'diff', path: 'late.md', isNewFile: true, rows: [added] }),
      ]),
    ).toEqual([
      { path: 'made.ts', firstCheckpoint: VALID_SHA, isNewFile: true },
      { path: 'notes.md', firstCheckpoint: LATER_SHA, isNewFile: false },
      { path: 'empty-before.md', firstCheckpoint: LATER_SHA, isNewFile: null },
      { path: 'large.csv', firstCheckpoint: LATER_SHA, isNewFile: false },
      { path: 'large-new.csv', firstCheckpoint: LATER_SHA, isNewFile: true },
      { path: 'late.md', firstCheckpoint: null, isNewFile: true },
    ]);
  });

  it('knows nothing about a file a tool named without a diff', () => {
    expect(
      changedFilesOf([
        { id: 'u', role: 'user', content: 'x', timestamp: 1, checkpoint: VALID_SHA },
        { id: 'a', role: 'agent', content: '', timestamp: 1, tools: [{ id: '1', name: 'Move', kind: 'move', status: 'completed', locations: ['a.md', 'b/a.md'] }] },
      ]),
    ).toEqual([
      { path: 'a.md', firstCheckpoint: VALID_SHA, isNewFile: null },
      { path: 'b/a.md', firstCheckpoint: VALID_SHA, isNewFile: null },
    ]);
  });
});

describe('files an agent moved or copied (ACP v2)', () => {
  type Details = NonNullable<NonNullable<ChatMessage['tools']>[number]['details']>;
  const turn = (...tools: Details[]): ChatMessage[] => [
    { id: 'u', role: 'user', content: 'x', timestamp: 1, checkpoint: VALID_SHA },
    {
      id: 'a',
      role: 'agent',
      content: '',
      timestamp: 1,
      tools: tools.map((details, index) => ({ id: `${index}`, name: 'Edit', kind: 'edit', status: 'completed', details })),
    },
  ];
  const rows = [{ kind: 'context', text: 'same' }, { kind: 'added', text: 'more' }] as const;

  it.each<[string, Details[number]]>([
    ['without lines', { kind: 'changed', path: 'b.ts', oldPath: 'a.ts', operation: 'move' }],
    ['with an edit', { kind: 'diff', path: 'b.ts', oldPath: 'a.ts', operation: 'move', isNewFile: false, rows: [...rows] }],
  ])('names both ends of a move %s, and never says the new one was there before', (_, detail) => {
    expect(changedFilesOf(turn([detail]))).toEqual([
      { path: 'b.ts', firstCheckpoint: VALID_SHA, isNewFile: null, movedFrom: 'a.ts' },
      { path: 'a.ts', firstCheckpoint: VALID_SHA, isNewFile: null },
    ]);
  });

  it.each<[string, Details[number]]>([
    ['without lines', { kind: 'changed', path: 'b.ts', oldPath: 'a.ts', operation: 'copy' }],
    ['with an edit', { kind: 'diff', path: 'b.ts', oldPath: 'a.ts', operation: 'copy', isNewFile: false, rows: [...rows] }],
  ])('names only the copy %s, since its source did not change', (_, detail) => {
    expect(changedFilesOf(turn([detail]))).toEqual([{ path: 'b.ts', firstCheckpoint: VALID_SHA, isNewFile: null }]);
  });

  it('needs no source for a file the agent made itself before it moved it', () => {
    expect(
      changedFilesOf(
        turn(
          [{ kind: 'changed', path: 'draft.ts', operation: 'add', isNewFile: true }],
          [{ kind: 'changed', path: 'final.ts', oldPath: 'draft.ts', operation: 'move' }],
        ),
      ),
    ).toEqual([
      { path: 'draft.ts', firstCheckpoint: VALID_SHA, isNewFile: true },
      { path: 'final.ts', firstCheckpoint: VALID_SHA, isNewFile: null },
    ]);
  });

  it('still says a modified or deleted file was there before', () => {
    expect(
      changedFilesOf(
        turn([
          { kind: 'changed', path: 'icon.png', operation: 'modify', fileType: 'binary' },
          { kind: 'changed', path: 'gone.bin', operation: 'delete' },
        ]),
      ).map((file) => file.isNewFile),
    ).toEqual([false, false]);
  });
});

describe('ChatCanvas Rewind + files? confirmation', () => {
  it('offers both Rewind? and Rewind + files? only when a message has a checkpoint, and cancels on Escape', () => {
    const withCheckpoint: ChatMessage[] = [
      { id: 'u-cp', role: 'user', content: 'first prompt', timestamp: 1, checkpoint: VALID_SHA },
      { id: 'u-plain', role: 'user', content: 'second prompt', timestamp: 2 },
    ];
    const onRewind = vi.fn();
    render(<ChatCanvas messages={withCheckpoint} agentName="Claude Code" onRewind={onRewind} />);

    // Message without checkpoint offers only Rewind?.
    const plain = within(screen.getByTestId('chat-message-u-plain'));
    fireEvent.click(plain.getByRole('button', { name: 'Rewind to here' }));
    expect(plain.getByRole('button', { name: 'Confirm rewind' })).toBeDefined();
    expect(plain.queryByRole('button', { name: 'Confirm rewind and restore files' })).toBeNull();

    // Message with checkpoint offers both; Escape cancels and returns focus to Rewind to here.
    const cpRow = within(screen.getByTestId('chat-message-u-cp'));
    const trigger = cpRow.getByRole('button', { name: 'Rewind to here' });
    fireEvent.click(trigger);
    const restoreBtn = cpRow.getByRole('button', { name: 'Confirm rewind and restore files' });
    expect(restoreBtn.textContent).toBe('Rewind + files?');

    fireEvent.keyDown(restoreBtn, { key: 'Escape' });
    expect(cpRow.queryByRole('button', { name: 'Confirm rewind and restore files' })).toBeNull();
    expect(document.activeElement).toBe(cpRow.getByRole('button', { name: 'Rewind to here' }));
    expect(onRewind).not.toHaveBeenCalled();

    // Clicking Rewind + files? forwards { restoreFiles: true }.
    fireEvent.click(cpRow.getByRole('button', { name: 'Rewind to here' }));
    fireEvent.click(cpRow.getByRole('button', { name: 'Confirm rewind and restore files' }));
    expect(onRewind).toHaveBeenCalledWith('u-cp', { restoreFiles: true });
  });
});
