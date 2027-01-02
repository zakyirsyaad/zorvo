import { partsOf } from './acp-events';
import type { ChatMessage, ChatMessagePart, TerminalState, ToolExecution } from '../types';

/**
 * One row of the chat. An ACP v2 agent sends every sentence, tool call and terminal of a turn as a
 * message of its own, where an ACP v1 agent writes one reply. Both are drawn as one reply; only the
 * drawing is folded, so the transcript keeps what the agent sent and older sessions read the same.
 */
export interface ChatRow {
  /** The id of the row's first message: it stays the same while the turn adds to the row. */
  key: string;
  /** What is drawn. A folded reply has the id of its newest message. */
  message: ChatMessage;
  /** Every message the row draws. */
  messageIds: readonly string[];
  /** For a folded reply, the messages that start in each of its parts. */
  partMessageIds?: readonly (readonly string[])[];
  /** An earlier row of the same turn already has the agent's header. */
  isContinued: boolean;
  /** Something came after the newest reasoning, so the agent is not at it any more. */
  isThoughtDone: boolean;
  /** The turn goes on in a later reply, which has the turn's actions. */
  isFollowed: boolean;
  /** On the last reply of a turn drawn in several rows, the text of them all, for Copy and Read aloud. */
  turnText?: string;
}

type DrawnReply = Pick<ChatRow, 'key' | 'message' | 'messageIds' | 'partMessageIds'>;
type Terminals = ReadonlyMap<string, TerminalState>;

/** A row that is not the agent's reply: your message, or a line of its own in the chat. */
const standsAlone = (message: ChatMessage): boolean =>
  message.role === 'user' || Boolean(message.compaction || message.note || message.terminal || message.sessionMessage);

/** A card is drawn under its reply's text, so what the agent says after it starts a new row. */
const endsRow = (message: ChatMessage): boolean =>
  Boolean(message.isComplete || message.actionCard || message.elicitation || message.artifactCard);

// The rows are worked out on every streamed frame. What did not change keeps its object, or every
// memoized row of a long conversation would be drawn again.
const toolCache = new WeakMap<ToolExecution, { state: TerminalState; tool: ToolExecution }>();
const replyCache = new WeakMap<
  ChatMessage,
  { sources: readonly ChatMessage[]; states: readonly (TerminalState | undefined)[]; row: DrawnReply }
>();

function withTerminal(tool: ToolExecution, state: TerminalState | undefined): ToolExecution {
  if (!state) return tool;
  const cached = toolCache.get(tool);
  if (cached?.state === state) return cached.tool;
  const drawn: ToolExecution = { ...tool, command: tool.command ?? state.command, terminal: state };
  toolCache.set(tool, { state, tool: drawn });
  return drawn;
}

const isSameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** The parts of all the messages in order, tool calls that follow each other in one part. */
function foldedParts(sources: readonly ChatMessage[]): { parts: ChatMessagePart[]; partMessageIds: string[][] } {
  const parts: ChatMessagePart[] = [];
  const partMessageIds: string[][] = [];
  for (const source of sources) {
    const own = partsOf(source).filter((part) => part.kind !== 'text' || part.text.trim() !== '');
    own.forEach((part, index) => {
      const last = parts[parts.length - 1];
      if (part.kind === 'tools' && last?.kind === 'tools') {
        parts[parts.length - 1] = { kind: 'tools', toolIds: [...last.toolIds, ...part.toolIds] };
      } else {
        parts.push(part);
        partMessageIds.push([]);
      }
      if (index === 0) partMessageIds[parts.length - 1].push(source.id);
    });
  }
  return { parts, partMessageIds };
}

const joined = (texts: readonly (string | undefined)[]): string => texts.filter((text) => text?.trim()).join('\n\n');

/** One reply made of several messages: it began with the first and ends as the last one does. */
function foldedReply(sources: readonly ChatMessage[], tools: ToolExecution[]): DrawnReply {
  const first = sources[0];
  const last = sources[sources.length - 1];
  const { parts, partMessageIds } = foldedParts(sources);
  return {
    key: first.id,
    message: {
      ...last,
      timestamp: first.timestamp,
      hasKnownTime: first.hasKnownTime,
      content: joined(sources.map((source) => source.content)),
      tools,
      parts,
      thinking: joined(sources.map((source) => source.thinking)) || undefined,
      plan: [...sources].reverse().find((source) => source.plan?.length)?.plan,
    },
    messageIds: sources.map((source) => source.id),
    partMessageIds,
  };
}

function drawnReply(sources: readonly ChatMessage[], terminals: Terminals): DrawnReply {
  const first = sources[0];
  const tools = sources.flatMap((source) => source.tools ?? []);
  const states = tools.map((tool) => terminals.get(tool.id));
  const isSingle = sources.length === 1;
  if (isSingle && states.every((state) => state === undefined)) return { key: first.id, message: first, messageIds: [first.id] };

  const cached = replyCache.get(first);
  if (cached && isSameList(cached.sources, sources) && isSameList(cached.states, states)) return cached.row;

  const drawnTools = tools.map((tool, index) => withTerminal(tool, states[index]));
  const row: DrawnReply = isSingle
    ? { key: first.id, message: { ...first, tools: drawnTools }, messageIds: [first.id] }
    : foldedReply(sources, drawnTools);
  replyCache.set(first, { sources, states, row });
  return row;
}

/** The terminals a tool call ran in: an ACP v2 agent gives both the same id. */
function terminalsOfTools(messages: readonly ChatMessage[]): Terminals {
  const toolIds = new Set(messages.flatMap((message) => message.tools?.map((tool) => tool.id) ?? []));
  return new Map(
    messages.flatMap(({ terminal }) => (terminal && toolIds.has(terminal.terminalId) ? [[terminal.terminalId, terminal] as const] : [])),
  );
}

/** The chat's rows: each turn's replies folded into one, and each terminal inside the tool call that ran it. */
export function chatRowsOf(messages: readonly ChatMessage[]): ChatRow[] {
  const terminals = terminalsOfTools(messages);
  const rows: ChatRow[] = [];
  let open: ChatMessage[] = [];
  // The replies of the turn so far, as indexes of `rows`.
  let turn: number[] = [];
  const closeRow = () => {
    if (open.length === 0) return;
    const reply = drawnReply(open, terminals);
    const before = turn.map((index) => rows[index].message.content);
    const previous = turn[turn.length - 1];
    if (previous !== undefined) rows[previous] = { ...rows[previous], isFollowed: true, turnText: undefined };
    rows.push({
      ...reply,
      isContinued: turn.length > 0,
      isThoughtDone: open.length > 1 && !open[open.length - 1].thinking,
      isFollowed: false,
      ...(before.some((text) => text.trim()) ? { turnText: joined([...before, reply.message.content]) } : {}),
    });
    // `closeTurn` marks a turn's last reply complete: what comes next without your message is another turn.
    turn = open[open.length - 1].isComplete ? [] : [...turn, rows.length - 1];
    open = [];
  };

  for (const message of messages) {
    if (message.terminal && terminals.has(message.terminal.terminalId)) continue;
    if (standsAlone(message)) {
      closeRow();
      if (message.role === 'user') turn = [];
      rows.push({ key: message.id, message, messageIds: [message.id], isContinued: turn.length > 0, isThoughtDone: true, isFollowed: false });
      continue;
    }
    open.push(message);
    if (endsRow(message)) closeRow();
  }
  closeRow();
  return rows;
}
