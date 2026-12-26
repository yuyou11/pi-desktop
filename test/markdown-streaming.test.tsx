// @vitest-environment jsdom
import './renderer-dom';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { MarkdownBlocks } = await import('@/components/common/Markdown');
const { ANIMATE_BACKLOG_MS } = await import('@/lib/animate-timeline');
const { MARKDOWN_LINK_DEFINITION_RENDER_MS } = await import('@/lib/markdown-blocks');

const para = '这是一个用于测试的段落，用来把文本撑到切块阈值以上。'.repeat(20);
const longReply = [para, para, para].join('\n\n');

afterEach(() => {
  vi.useRealTimers();
});

describe('MarkdownBlocks', () => {
  it('renders a long reply as all of its blocks', () => {
    const r = render(<MarkdownBlocks text={longReply} sessionId="s" />);
    expect(r.container.querySelectorAll('p')).toHaveLength(3);
    expect(r.container.textContent).toContain(para);
    r.unmount();
  });

  it('renders a short reply like a single markdown block', () => {
    const r = render(<MarkdownBlocks text={'# Title\n\nbody'} sessionId="s" />);
    expect(r.container.querySelector('h1')?.textContent).toBe('Title');
    expect(r.container.textContent).toContain('body');
    r.unmount();
  });

  it('coalesces live updates and shows the settled text at once', () => {
    vi.useFakeTimers();
    const r = render(<MarkdownBlocks text="first" sessionId="s" animate />);
    expect(r.container.textContent).toContain('first');

    r.rerender(<MarkdownBlocks text={'first\n\nsecond'} sessionId="s" animate />);
    expect(r.container.textContent).not.toContain('second');

    act(() => vi.advanceTimersByTime(100));
    expect(r.container.textContent).toContain('second');

    // The turn ended: whatever arrived last must be visible even if the throttle had not fired.
    r.rerender(<MarkdownBlocks text={'first\n\nsecond\n\nthird'} sessionId="s" />);
    expect(r.container.textContent).toContain('third');
    r.unmount();
  });

  it('caps the fade delay when a live block grows by a long burst', () => {
    vi.useFakeTimers();
    const r = render(<MarkdownBlocks text="alpha" sessionId="s" animate />);
    r.rerender(<MarkdownBlocks text={'alpha '.repeat(300)} sessionId="s" animate />);
    act(() => vi.advanceTimersByTime(100));
    const delays = [...r.container.querySelectorAll<HTMLElement>('[data-sd-animate]')].map((el) =>
      Number(/--sd-delay:(\d+)ms/.exec(el.getAttribute('style') ?? '')?.[1] ?? '0'),
    );
    expect(delays.length).toBeGreaterThan(100);
    expect(Math.max(...delays)).toBeLessThanOrEqual(ANIMATE_BACKLOG_MS + 1);
    r.unmount();
  });

  it('animates Latin and Chinese text by character', () => {
    vi.useFakeTimers();
    const r = render(<MarkdownBlocks text="alpha beta 中文" sessionId="s" animate />);
    const tokens = [...r.container.querySelectorAll<HTMLElement>('[data-sd-animate]')].map((el) =>
      el.textContent?.trim(),
    );
    expect(tokens).toContain('a');
    expect(tokens).toContain('l');
    expect(tokens).toContain('中');
    expect(tokens).not.toContain('alpha');
    r.unmount();
  });

  it('keeps the live cursor after the last block', () => {
    const r = render(
      <MarkdownBlocks text={longReply} sessionId="s" animate>
        <span data-cursor />
      </MarkdownBlocks>,
    );
    expect(r.container.querySelector('[data-cursor]')).not.toBeNull();
    r.unmount();
  });

  it('renders an unfinished live code fence as plain text and highlights it when it closes', () => {
    vi.useFakeTimers();
    const open = '```ts\nconst value = 1;\n';
    const r = render(<MarkdownBlocks text={open} sessionId="s" animate />);
    const code = () => r.container.querySelector('pre code');
    expect(code()?.innerHTML).toBe('const value = 1;');
    expect(code()?.innerHTML).not.toContain('hljs-');

    r.rerender(<MarkdownBlocks text={'```ts\nconst value = 1;\n```'} sessionId="s" animate />);
    act(() => vi.advanceTimersByTime(100));
    expect(code()?.innerHTML).toContain('hljs-keyword');
    r.unmount();
  });

  it('highlights an unfinished fence once the reply settles', () => {
    const r = render(<MarkdownBlocks text={'```ts\nconst value = 1;\n'} sessionId="s" />);
    expect(r.container.querySelector('pre code')?.innerHTML).toContain('hljs-keyword');
    r.unmount();
  });

  it('keeps an earlier closed fence highlighted while the trailing fence is still open', () => {
    const text = '```ts\nconst before = 1;\n```\n\n```ts\nconst after = 2;\n';
    const r = render(<MarkdownBlocks text={text} sessionId="s" animate />);
    const codes = [...r.container.querySelectorAll('pre code')];
    expect(codes).toHaveLength(2);
    expect(codes[0].innerHTML).toContain('hljs-keyword');
    expect(codes[1].innerHTML).toBe('const after = 2;');
    r.unmount();
  });

  it('updates a live reply with link definitions more slowly, then renders it whole when settled', () => {
    vi.useFakeTimers();
    const marker = '新追加的尾部内容';
    const first = `Read [the docs][docs].\n\n${para}\n\n${para}\n\n${para}\n\n[docs]: https://example.com`;
    const grown = `${first}\n\n${marker}`;
    const r = render(<MarkdownBlocks text={first} sessionId="s" animate />);
    expect(r.container.querySelector('a')?.textContent).toBe('the docs');

    r.rerender(<MarkdownBlocks text={grown} sessionId="s" animate />);
    act(() => vi.advanceTimersByTime(100));
    expect(r.container.textContent).not.toContain(marker);

    act(() => vi.advanceTimersByTime(MARKDOWN_LINK_DEFINITION_RENDER_MS));
    expect(r.container.textContent).toContain(marker);

    const settled = `${grown}\n\n${marker} settled`;
    r.rerender(<MarkdownBlocks text={settled} sessionId="s" />);
    expect(r.container.textContent).toContain(`${marker} settled`);
    expect(r.container.querySelector('a')?.textContent).toBe('the docs');
    r.unmount();
  });
});
