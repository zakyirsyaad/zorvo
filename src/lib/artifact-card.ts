import type { ArtifactCard, ChatMessage } from '../types';
import { openReplyIndex, runningTurnReplyIndexes, withOpenReply, type AcpReducerContext } from './acp-events';
import { cardIdOf, type ShownArtifact } from './artifacts';
import { artboardCount, type CanvasRead } from './canvas';
import type { MotionRead, VideoEntry } from './motion';
import type { DesignSystemRead } from './design-system-read';

/**
 * Marks in the chat where the agent showed a page: on its open reply, or on a
 * new agent message when that reply already carries a card, so each version
 * shown keeps a row of its own.
 */
export function withArtifactCard(messages: ChatMessage[], shown: ShownArtifact, ctx: AcpReducerContext): ChatMessage[] {
  return withCard(messages, { artifactId: shown.artifact.id, title: shown.artifact.title, version: shown.version }, ctx);
}

/** Marks in the chat where the agent showed a canvas, with its title and artboard count then. */
export function withCanvasCard(messages: ChatMessage[], read: CanvasRead, ctx: AcpReducerContext): ChatMessage[] {
  const title = read.canvas?.title ?? read.entry.title;
  const artboards = read.canvas ? artboardCount(read.canvas) : read.entry.artboards;
  return withCard(messages, { kind: 'canvas', canvasKey: read.entry.key, title, artboards }, ctx);
}

/** Marks in the chat where the agent showed a motion, with its length and format count then. */
export function withMotionCard(messages: ChatMessage[], read: MotionRead, ctx: AcpReducerContext): ChatMessage[] {
  return withCard(messages, { kind: 'motion', motionKey: read.entry.key, title: read.title, duration: read.duration, formats: read.formats.length }, ctx);
}

/** Marks in the chat where the agent showed a video file. */
export function withVideoCard(messages: ChatMessage[], entry: VideoEntry, ctx: AcpReducerContext): ChatMessage[] {
  return withCard(messages, { kind: 'video', videoKey: entry.key, title: entry.title }, ctx);
}

/** Marks in the chat where the agent showed a design system, with its counts then. */
export function withDesignSystemCard(messages: ChatMessage[], read: DesignSystemRead, ctx: AcpReducerContext): ChatMessage[] {
  const { key, title, tokens, components } = read.entry;
  return withCard(messages, { kind: 'design-system', designSystemKey: key, title, tokens, components }, ctx);
}

/**
 * Takes off the card this turn already has for the same canvas, motion, video or design system: an agent
 * shows a canvas after every artboard, and the newest card says it all. A page keeps a row per version.
 */
function withoutEarlierCard(messages: ChatMessage[], card: ArtifactCard): ChatMessage[] {
  if (card.kind === undefined) return messages;
  const earlier = runningTurnReplyIndexes(messages).find((index) => {
    const shown = messages[index].artifactCard;
    return shown !== undefined && cardIdOf(shown) === cardIdOf(card);
  });
  if (earlier === undefined) return messages;
  return messages.map((message, index) => {
    if (index !== earlier) return message;
    const { artifactCard: _earlier, ...rest } = message;
    return rest;
  });
}

function withCard(shownBefore: ChatMessage[], card: ArtifactCard, ctx: AcpReducerContext): ChatMessage[] {
  const messages = withoutEarlierCard(shownBefore, card);
  const open = messages[openReplyIndex(messages)];
  if (open?.artifactCard) {
    return [...messages, { id: ctx.createId('msg'), role: 'agent', content: '', timestamp: ctx.now, artifactCard: card }];
  }
  return withOpenReply(messages, ctx, (reply) => ({ ...reply, artifactCard: card }));
}
