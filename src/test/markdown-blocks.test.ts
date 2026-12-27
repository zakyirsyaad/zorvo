import { describe, expect, it } from 'vitest';
import { splitMarkdownBlocks } from '../lib/markdown-blocks';

describe('splitMarkdownBlocks', () => {
  it('returns short text as a single block without splitting', () => {
    const short = 'First paragraph.\n\nSecond paragraph.';
    expect(splitMarkdownBlocks(short)).toEqual([short]);
  });

  it('splits long text on top-level blank lines while preserving stable prefixes as the tail grows', () => {
    const p1 = 'A'.repeat(250);
    const p2 = 'B'.repeat(250);
    const before = `${p1}\n\n${p2}\n\nTail start`;
    const after = `${p1}\n\n${p2}\n\nTail start and more streamed text`;
    const b1 = splitMarkdownBlocks(before);
    const b2 = splitMarkdownBlocks(after);
    expect(b1).toEqual([p1, p2, 'Tail start']);
    expect(b2).toEqual([p1, p2, 'Tail start and more streamed text']);
    expect(b1[0]).toBe(b2[0]);
    expect(b1[1]).toBe(b2[1]);
  });

  it('never splits inside backtick or tilde fenced code blocks containing blank lines', () => {
    const intro = 'Intro '.repeat(60).trim();
    const fence = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
    const tilde = '~~~\nline 1\n\nline 2\n~~~';
    const blocks = splitMarkdownBlocks(`${intro}\n\n${fence}\n\n${tilde}`);
    expect(blocks).toEqual([intro, fence, tilde]);
  });

  it('keeps documents with reference link definitions as a single block', () => {
    const body = 'See [docs][ref] for details.\n\n' + 'Padding '.repeat(70) + '\n\n[ref]: https://example.com';
    expect(splitMarkdownBlocks(body)).toEqual([body]);
  });

  it('looks for link definitions outside fences only', () => {
    const paragraphs = Array.from({ length: 6 }, (_, index) => `Paragraph ${index} ${'word '.repeat(20).trim()}`);
    const fence = '```\n[tool]: x\n```';
    const text = [...paragraphs, fence, 'After'].join('\n\n');
    expect(splitMarkdownBlocks(text)).toEqual([...paragraphs, fence, 'After']);

    const withFootnote = `${text}\n\n[^1]: A note.`;
    expect(splitMarkdownBlocks(withFootnote)).toEqual([withFootnote]);
  });

  it('does not take inline code in three backticks for a fence that hides a definition', () => {
    const text = `See [docs][ref]. ${'word '.repeat(90).trim()}\n\n\`\`\`npm test\`\`\` runs it.\n\n[ref]: https://example.com`;
    expect(splitMarkdownBlocks(text)).toEqual([text]);
  });

  it('ends a fence that opened after a list marker, so a definition below it still counts', () => {
    const lead = `See [docs][ref]. ${'word '.repeat(90).trim()}`;
    for (const item of ['- ```js\n  a\n\n  b\n  ```', '10. ```js\n    a\n    ```']) {
      const text = `${lead}\n\n${item}\n\nAfter`;
      expect(splitMarkdownBlocks(text), item).toEqual([lead, item, 'After']);
      expect(splitMarkdownBlocks(`${text}\n\n[ref]: https://example.com`), item).toHaveLength(1);
    }
  });

  it('keeps the items of one numbered list together, and starts a new block after it', () => {
    const lead = 'Heading '.repeat(60).trim();
    const list = '1. First\n\n   More on the first\n\n2. Second\n\n3. Third';
    expect(splitMarkdownBlocks(`${lead}\n\n${list}\n\nAfter\n\n4. Fourth`)).toEqual([lead, list, 'After', '4. Fourth']);
    // Another delimiter starts another list.
    expect(splitMarkdownBlocks(`${lead}\n\n1. One\n\n1) Other`)).toEqual([lead, '1. One', '1) Other']);
  });

  it('splits a very long numbered list, so its finished items are not parsed on every chunk', () => {
    const items = Array.from({ length: 60 }, (_, index) => `${index + 1}. Step ${'word '.repeat(20).trim()}`);
    const blocks = splitMarkdownBlocks(items.join('\n\n'));
    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks.join('\n\n')).toBe(items.join('\n\n'));
    // A longer tail leaves the blocks before it as they were.
    expect(splitMarkdownBlocks(`${items.join('\n\n')} more`).slice(0, -1)).toEqual(blocks.slice(0, -1));
  });

  it('keeps a long list written as all "1." whole, since a new block would start at 1 again', () => {
    const lead = 'Heading '.repeat(60).trim();
    const list = Array.from({ length: 30 }, () => `1. Step ${'word '.repeat(20).trim()}`).join('\n\n');
    expect(splitMarkdownBlocks(`${lead}\n\n${list}\n\nAfter`)).toEqual([lead, list, 'After']);
  });

  it('does not split indented continuation paragraphs after a list item', () => {
    const lead = 'Heading '.repeat(60).trim();
    const list = '- First item\n\n  Continued paragraph of first item\n\n- Second item';
    const blocks = splitMarkdownBlocks(`${lead}\n\n${list}`);
    expect(blocks).toEqual([lead, '- First item\n\n  Continued paragraph of first item', '- Second item']);
  });
});
