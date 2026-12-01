/** Below this length, parsing as one block is already instantaneous. */
const MIN_SPLIT_CHARS = 400;
/** Any reference-style link definition anywhere in the text requires single-document parsing. */
const REF_LINK_DEF = /^\s{0,3}\[[^\]]+\]:\s+/m;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;

function isFenceClose(line: string, marker: string): boolean {
  const char = marker[0];
  const trimmed = line.replace(/^\s{0,3}/, '');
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
 */
export function splitMarkdownBlocks(content: string): string[] {
  if (content.length < MIN_SPLIT_CHARS || REF_LINK_DEF.test(content)) return [content];
  const lines = content.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence !== null) {
      current.push(line);
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const opened = FENCE_OPEN.exec(line);
    if (opened) {
      fence = opened[1];
      current.push(line);
      continue;
    }
    if (line.trim() === '') {
      // Find the next non-blank line to check whether it is an indented continuation.
      let nextIdx = i + 1;
      while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx += 1;
      if (current.length > 0 && nextIdx < lines.length && !isIndentedContinuation(lines[nextIdx])) {
        blocks.push(current.join('\n'));
        current = [];
        i = nextIdx - 1;
        continue;
      }
      if (current.length > 0) current.push(line);
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join('\n'));
  return blocks.length > 0 ? blocks : [content];
}
