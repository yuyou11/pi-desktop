import hljs from 'highlight.js/lib/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearHighlightCache, HIGHLIGHT_CACHE_LIMIT, highlight } from '../src/renderer/src/lib/highlight';

afterEach(() => {
  vi.restoreAllMocks();
  clearHighlightCache();
});

describe('highlight cache', () => {
  it('reuses highlighted HTML for the same language and content', () => {
    const spy = vi.spyOn(hljs, 'highlight');
    const code = 'const highlightCacheProbe = 1;';
    const first = highlight(code, 'typescript');
    expect(first).toContain('hljs-keyword');
    expect(highlight(code, 'typescript')).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);

    highlight(code, 'javascript');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('evicts the least recently used entry', () => {
    const spy = vi.spyOn(hljs, 'highlight');
    const first = 'const lruFirst = 1;';
    highlight(first, 'typescript');
    highlight(first, 'typescript');

    for (let i = 0; i < HIGHLIGHT_CACHE_LIMIT; i += 1) highlight(`const lruEntry${i} = ${i};`, 'typescript');
    expect(spy).toHaveBeenCalledTimes(1 + HIGHLIGHT_CACHE_LIMIT);

    highlight(first, 'typescript');
    expect(spy).toHaveBeenCalledTimes(2 + HIGHLIGHT_CACHE_LIMIT);
  });
});
