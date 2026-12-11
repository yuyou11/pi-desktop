// @vitest-environment jsdom
// Rendered-HTML snapshots: keys must follow content, theme, fonts and locale, and a settled message
// must replay its markup while streaming text never touches the cache.
import './renderer-dom';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from '@/components/common/Markdown';
import {
  clearMarkdownSnapshots,
  getMarkdownSnapshot,
  markdownSnapshotKey,
  markdownSnapshotStats,
  putMarkdownSnapshot,
} from '@/lib/markdown-snapshot';

const longText = [
  '## Result',
  '',
  'Here is an explanation with **bold**, `inline code` and a formula $f(x)=x^2$.',
  '',
  '```ts',
  'export const value = (x: number) => x * 2;',
  '```',
  '',
  'A closing paragraph. '.repeat(40),
].join('\n');

afterEach(() => {
  clearMarkdownSnapshots();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('data-palette');
});

describe('snapshot keys', () => {
  it('follows content, theme and locale', () => {
    const base = markdownSnapshotKey(longText, 's1', 'en')!;
    expect(markdownSnapshotKey(longText, 's1', 'en')).toBe(base);
    expect(markdownSnapshotKey(`${longText} edited`, 's1', 'en')).not.toBe(base);
    expect(markdownSnapshotKey(longText, 's2', 'en')).not.toBe(base);
    expect(markdownSnapshotKey(longText, 's1', 'zh')).not.toBe(base);
    document.documentElement.classList.add('dark');
    expect(markdownSnapshotKey(longText, 's1', 'en')).not.toBe(base);
  });

  it('ignores short text', () => {
    expect(markdownSnapshotKey('hi', 's1', 'en')).toBeNull();
  });

  it('evicts the oldest entries', () => {
    clearMarkdownSnapshots();
    const big = 'x'.repeat(600);
    putMarkdownSnapshot('a', big);
    putMarkdownSnapshot('b', big);
    expect(markdownSnapshotStats().entries).toBe(2);
    getMarkdownSnapshot('a');
    putMarkdownSnapshot('c', 'y'.repeat(8_000_000));
    // One oversized entry evicts everything older than it.
    expect(markdownSnapshotStats().entries).toBe(1);
    expect(getMarkdownSnapshot('c')).not.toBeNull();
  });
});

describe('markdown snapshots', () => {
  it('replays settled markup from the cache', async () => {
    const first = render(<Markdown text={longText} sessionId="s1" />);
    expect(first.container.querySelector('[data-md-snapshot]')).toBeNull();
    await waitFor(() => expect(markdownSnapshotStats().entries).toBe(1), { timeout: 3000 });
    first.unmount();

    const second = render(<Markdown text={longText} sessionId="s1" />);
    const cached = second.container.querySelector('[data-md-snapshot]');
    expect(cached).not.toBeNull();
    expect(cached!.textContent).toContain('A closing paragraph.');
    expect(cached!.querySelector('pre code')?.textContent).toContain('x * 2');
    second.unmount();
  });

  it('never caches a streaming reply', async () => {
    const view = render(<Markdown text={longText} animate sessionId="s1" />);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(markdownSnapshotStats().entries).toBe(0);
    expect(view.container.querySelector('[data-md-snapshot]')).toBeNull();
    view.unmount();
  });
});
