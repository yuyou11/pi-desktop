// @vitest-environment jsdom
import './renderer-dom';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const { Markdown, MarkdownBlocks } = await import('@/components/common/Markdown');

const para = '这是一个用于测试的段落，用来把文本撑到切块阈值以上。'.repeat(20);

describe('math rendering', () => {
  it('renders inline math with KaTeX', () => {
    const r = render(<Markdown text={'设 $u,v\\in C^1[a,b]$，则'} />);
    expect(r.container.querySelector('.katex')).not.toBeNull();
    expect(r.container.textContent).toContain('设');
    expect(r.container.textContent).not.toContain('$u,v');
    r.unmount();
  });

  it('renders display math from a single-line $$ block', () => {
    const r = render(<Markdown text={'$$\\int_a^b u\\,v\\,dx$$'} />);
    expect(r.container.querySelector('.katex-display')).not.toBeNull();
    r.unmount();
  });

  it('renders display math from a multi-line $$ block', () => {
    const r = render(<Markdown text={'$$\n\\int_a^b u\\,v\\,dx\n$$'} />);
    expect(r.container.querySelector('.katex-display')).not.toBeNull();
    r.unmount();
  });

  it('leaves prices and lone dollar signs as text', () => {
    const r = render(<Markdown text={'价格是 $5 和 $10，不是公式。'} />);
    expect(r.container.querySelector('.katex')).toBeNull();
    expect(r.container.textContent).toContain('$5');
    r.unmount();
  });

  it('renders a broken formula instead of throwing', () => {
    const r = render(<Markdown text={'坏公式 $\\frac{1}{$ 后面还有字'} />);
    expect(r.container.textContent).toContain('后面还有字');
    r.unmount();
  });

  it('keeps formulas out of the streamed text animation', () => {
    const r = render(<MarkdownBlocks text={'$x^2$ and text'} animate sessionId="s" />);
    expect(r.container.querySelector('.katex')).not.toBeNull();
    expect(r.container.querySelector('.katex [data-sd-animate]')).toBeNull();
    r.unmount();
  });

  it('renders formulas inside a long reply that is split into blocks', () => {
    const text = [`${para} 且 $a<b$`, `$$\\int_0^1 x\\,dx$$`, para].join('\n\n');
    const r = render(<MarkdownBlocks text={text} sessionId="s" />);
    expect(r.container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(r.container.querySelector('.katex-display')).not.toBeNull();
    r.unmount();
  });
});
