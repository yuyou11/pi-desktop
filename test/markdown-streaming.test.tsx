// @vitest-environment jsdom
import './renderer-dom';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { MarkdownBlocks } = await import('@/components/common/Markdown');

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

  it('keeps the live cursor after the last block', () => {
    const r = render(
      <MarkdownBlocks text={longReply} sessionId="s" animate>
        <span data-cursor />
      </MarkdownBlocks>,
    );
    expect(r.container.querySelector('[data-cursor]')).not.toBeNull();
    r.unmount();
  });
});
