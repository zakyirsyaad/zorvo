import type { ChatMessage } from '../types';
import { buttonsOf, MAX_SUGGESTION_CHARS, shownFacts, type NextStepFacts } from './next-step';
import { escapeVisible } from './visible-text';

/** A suggestion as the empty prompt shows it. */
export interface ComposerSuggestion {
  /** The turn it follows and its words: what Escape dismisses. */
  key: string;
  text: string;
}

/** The finished turn the next-step box stands under. */
interface FinishedTurn {
  messageId: string;
  facts: NextStepFacts;
  turnChanged: boolean;
}

/**
 * An agent's suggestion as one line of text, or undefined when it cannot be offered. One with a
 * hidden or reordering character is refused, not escaped: Tab puts these exact words in the prompt.
 */
export function cleanSuggestion(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\s+/g, ' ').trim();
  return text !== '' && [...text].length <= MAX_SUGGESTION_CHARS && escapeVisible(text) === text ? text : undefined;
}

/** The text of a suggested prompt; undefined when it holds anything but text, such as a link to a file. */
function textOfPrompt(suggestion: unknown): string | undefined {
  const blocks = (suggestion as { prompt?: unknown } | null)?.prompt;
  if (!Array.isArray(blocks)) return undefined;
  const texts = blocks.map((block: { type?: unknown; text?: unknown } | null) => (block?.type === 'text' ? block.text : undefined));
  return texts.every((text) => typeof text === 'string') ? cleanSuggestion(texts.join('')) : undefined;
}

/**
 * What ACP's `prompt_suggestions_update` leaves to offer: its most likely suggestion, or null when it
 * withdraws the list or holds none that can be used. Undefined for any other update.
 */
export function suggestionOfUpdate(update: unknown): string | null | undefined {
  const record = update as { sessionUpdate?: unknown; suggestions?: unknown } | null;
  if (record?.sessionUpdate !== 'prompt_suggestions_update') return undefined;
  if (!Array.isArray(record.suggestions)) return null;
  for (const suggestion of record.suggestions) {
    const text = textOfPrompt(suggestion);
    if (text !== undefined) return text;
  }
  return null;
}

/** Words alone, so "Commit" and "commit." are the same. */
const wordsOf = (text: string) => text.toLowerCase().replace(/[.!?]+$/, '');

/**
 * The message to suggest after the turn the next-step box stands under: the agent's own prediction
 * (`native`), else the one in its `wrap_up`. One that a button of the box already sends is left out.
 */
export function composerSuggestion({
  sessionId,
  view,
  messages,
  native,
}: {
  sessionId: string;
  view: FinishedTurn | null;
  messages: readonly ChatMessage[];
  native: string | undefined;
}): ComposerSuggestion | undefined {
  if (view === null) return undefined;
  const step = messages.find((message) => message.id === view.messageId)?.nextStep;
  const offered = [native, cleanSuggestion(step?.suggestion)].filter((text) => text !== undefined);
  if (offered.length === 0) return undefined;
  const buttons = buttonsOf(step, shownFacts(step, view.facts, view.turnChanged), { turnChanged: view.turnChanged });
  const taken = new Set(buttons.flatMap((button) => [button.label, button.message ?? button.label]).map(wordsOf));
  const text = offered.find((candidate) => !taken.has(wordsOf(candidate)));
  // A fork keeps its source's message ids, so the reply alone would not tell the two apart.
  return text === undefined ? undefined : { key: `${sessionId}:${view.messageId}:${text}`, text };
}
