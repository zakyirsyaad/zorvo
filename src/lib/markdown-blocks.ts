/** Below this length, parsing as one block is already instantaneous. */
const MIN_SPLIT_CHARS = 400;
/** Any reference-style link definition or footnote outside a fence requires single-document parsing. */
const REF_LINK_DEF = /^\s{0,3}\[[^\]]+\]:\s+/m;
/** A fence, also right after a list marker. Backticks with more of them on the line are inline code. */
const FENCE_OPEN = /^(\s{0,3}(?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}(?=[^`]*$)|~{3,})/;
/** An item of a numbered list: its number, and the delimiter that sets one list apart from the next. */
const ORDERED_ITEM = /^\s{0,3}(\d{1,9})([.)])(?:\s|$)/;
/**
 * Past this length a numbered list goes on in a new block, so its finished items are not parsed on every chunk.
 * The new block counts from its first item's own number, so a list written as all "1." is never split.
 */
const MAX_LIST_CHARS = 2000;

/** `indent` is how far the opening fence stood in: a list item's fence closes at the item's own indent. */
function isFenceClose(line: string, marker: string, indent: number): boolean {
  const char = marker[0];
  const trimmed = line.trimStart();
  if (line.length - trimmed.length > indent + 3) return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === char) count += 1;
  return count >= marker.length && trimmed.slice(count).trim() === '';
}

function isIndentedContinuation(line: string): boolean {
  return line.startsWith('  ') || line.startsWith('\t');
}

/**
 * Splits long Markdown into top-level blocks separated by blank lines outside fenced code blocks
 * and indented list continuations, so completed blocks can be memoized independently while a reply streams.
 * The items of one numbered list stay together, up to a length, so they read as one list.
 */
export function splitMarkdownBlocks(content: string): string[] {
  if (content.length < MIN_SPLIT_CHARS) return [content];
  const lines = content.split('\n');
  const blocks: string[] = [];
  const unfenced: string[] = [];
  let current: string[] = [];
  let fence: { marker: string; indent: number } | null = null;
  let listDelimiter: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence !== null) {
      current.push(line);
      if (isFenceClose(line, fence.marker, fence.indent)) fence = null;
      continue;
    }
    const itemDelimiter = ORDERED_ITEM.exec(line)?.[2];
    if (itemDelimiter) listDelimiter = itemDelimiter;
    const opened = FENCE_OPEN.exec(line);
    if (opened) {
      fence = { marker: opened[2], indent: opened[1].length };
      current.push(line);
      continue;
    }
    if (line.trim() === '') {
      // Find the next non-blank line to check whether it is an indented continuation.
      let nextIdx = i + 1;
      while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx += 1;
      const nextItem = ORDERED_ITEM.exec(lines[nextIdx] ?? '');
      const staysInList =
        nextItem !== null &&
        nextItem[2] === listDelimiter &&
        (Number(nextItem[1]) <= 1 || current.join('\n').length < MAX_LIST_CHARS);
      if (current.length > 0 && nextIdx < lines.length && !isIndentedContinuation(lines[nextIdx]) && !staysInList) {
        blocks.push(current.join('\n'));
        current = [];
        listDelimiter = null;
        i = nextIdx - 1;
        continue;
      }
      if (current.length > 0) current.push(line);
      continue;
    }
    current.push(line);
    unfenced.push(line);
  }
  if (REF_LINK_DEF.test(unfenced.join('\n'))) return [content];
  if (current.length > 0) blocks.push(current.join('\n'));
  return blocks.length > 0 ? blocks : [content];
}
