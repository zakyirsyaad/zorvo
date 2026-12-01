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

  it('does not split indented continuation paragraphs after a list item', () => {
    const lead = 'Heading '.repeat(60).trim();
    const list = '- First item\n\n  Continued paragraph of first item\n\n- Second item';
    const blocks = splitMarkdownBlocks(`${lead}\n\n${list}`);
    expect(blocks).toEqual([lead, '- First item\n\n  Continued paragraph of first item', '- Second item']);
  });
});
