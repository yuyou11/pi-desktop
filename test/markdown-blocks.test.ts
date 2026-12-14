import { describe, expect, it } from 'vitest';
import {
  hasLinkReferenceDefinitions,
  isUnclosedFence,
  MARKDOWN_BLOCK_MIN_CHARS,
  splitMarkdown,
  splitMarkdownIncremental,
} from '../src/renderer/src/lib/markdown-blocks';

/** Longer than the threshold, so the cases below are about boundaries rather than about the short-text bypass. */
const para = '这是一个用于测试的段落，用来把文本撑到切块阈值以上。'.repeat(20);

const joined = (...parts: string[]) => parts.join('\n\n');

describe('splitMarkdown', () => {
  it('keeps short text whole', () => {
    expect(splitMarkdown('short reply')).toEqual(['short reply']);
  });

  it('keeps one long paragraph whole: no blank line, no safe boundary', () => {
    const text = 'x'.repeat(MARKDOWN_BLOCK_MIN_CHARS + 500);
    expect(splitMarkdown(text)).toEqual([text]);
  });

  it('splits paragraphs at blank lines', () => {
    const text = joined(para, para, para);
    expect(splitMarkdown(text)).toEqual([para, para, para]);
  });

  it('keeps a fenced code block together, blank lines included', () => {
    const fence = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
    const blocks = splitMarkdown(joined(para, fence, para, para));
    expect(blocks.some((block) => block.includes(fence))).toBe(true);
  });

  it('keeps a fence inside a blockquote together', () => {
    const quote = '> ```md\n> first line\n>\n> second line\n> ```';
    const blocks = splitMarkdown(joined(para, quote, para, para));
    expect(blocks.some((block) => block.includes(quote))).toBe(true);
  });

  it('keeps display math together', () => {
    const math = '$$\n\\int_a^b f(x)\\,dx = F(b) - F(a)\n$$';
    const blocks = splitMarkdown(joined(para, math, para, para));
    expect(blocks.some((block) => block.includes(math))).toBe(true);
  });

  it('keeps inline display math on its own line together', () => {
    const math = '$$\\frac{a}{b}$$';
    const blocks = splitMarkdown(joined(para, math, para, para));
    expect(blocks.some((block) => block.includes(math))).toBe(true);
  });

  it('does not split before a list item (a loose list would restart its numbering)', () => {
    const blocks = splitMarkdown(joined(para, para, para, '- one\n- two'));
    expect(blocks).toHaveLength(3);
    expect(blocks[2]).toBe(`${para}\n\n- one\n- two`);
  });

  it('does not split before indented code', () => {
    const blocks = splitMarkdown(joined(para, '    indented code', para, para));
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toBe(`${para}\n\n    indented code`);
  });

  it('starts a new block at a quote or a table', () => {
    const blocks = splitMarkdown(joined(para, para, para, '> quoted', '| a | b |'));
    expect(blocks.at(-1)).toBe('> quoted\n\n| a | b |');
  });

  it('keeps one blockquote together across a blank line', () => {
    const quote = '> first\n\n> second';
    const blocks = splitMarkdown(joined(para, para, para, quote));
    expect(blocks.at(-1)).toBe(quote);
  });

  it('falls back to one block when the reply defines a link reference', () => {
    const text = joined(para, para, para, '[ref]: https://example.com');
    expect(splitMarkdown(text)).toEqual([text]);
  });

  it('groups tiny blocks so a reply does not become hundreds of parser instances', () => {
    const text = Array.from({ length: 300 }, (_, i) => `p${i}`).join('\n\n');
    const blocks = splitMarkdown(text);
    expect(blocks.length).toBeLessThan(40);
    expect(blocks[0].startsWith('p0')).toBe(true);
    expect(blocks[blocks.length - 1].endsWith('p299')).toBe(true);
  });

  it('keeps the grouping of the text already grown when more arrives', () => {
    const first = joined(para, para, para, para);
    const grown = `${first}\n\n${para}`;
    const before = splitMarkdown(first);
    const after = splitMarkdown(grown);
    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    expect(after.at(-1)!.startsWith(before.at(-1)!)).toBe(true);
  });
});

describe('splitMarkdownIncremental', () => {
  it('keeps stable blocks and only re-splits the last one as the reply grows', () => {
    const firstText = joined(para, para, para);
    const first = splitMarkdownIncremental(firstText);
    expect(first.blocks).toEqual(splitMarkdown(firstText));

    const grownText = `${firstText}\n\n${para}`;
    const grown = splitMarkdownIncremental(grownText, first);
    expect(grown.blocks.slice(0, first.blocks.length - 1)).toEqual(first.blocks.slice(0, -1));
    expect(grown.blocks).toEqual(splitMarkdown(grownText));
  });

  it('falls back to a full split when the text is replaced', () => {
    const first = splitMarkdownIncremental(joined(para, para, para));
    const replacement = '换掉的内容。'.repeat(100);
    const replacedText = joined(replacement, replacement, replacement);
    const replaced = splitMarkdownIncremental(replacedText, first);
    expect(replaced.split).toBe(true);
    expect(replaced.blocks).toEqual(splitMarkdown(replacedText));
  });

  it('keeps link-definition replies in one block', () => {
    const text = joined(para, para, para, '[ref]: https://example.com');
    expect(hasLinkReferenceDefinitions(text)).toBe(true);
    const state = splitMarkdownIncremental(text);
    expect(state.split).toBe(false);
    expect(state.blocks).toEqual([text]);
  });

  it('keeps a growing fence in the last block', () => {
    const firstText = joined(para, para, '```ts\nconst a = 1;');
    const first = splitMarkdownIncremental(firstText);
    const closedText = `${firstText}\nconst b = 2;\n\`\`\`\n\n${para}`;
    const closed = splitMarkdownIncremental(closedText, first);
    expect(closed.blocks).toEqual(splitMarkdown(closedText));
    expect(closed.blocks.slice(0, first.blocks.length - 1)).toEqual(first.blocks.slice(0, -1));
  });

  it('recognises a fenced block without its closing fence', () => {
    expect(isUnclosedFence('```ts\nconst a = 1;\n')).toBe(true);
    expect(isUnclosedFence('```ts\nconst a = 1;\n```')).toBe(false);
    expect(isUnclosedFence('    indented code')).toBe(false);
  });
});
