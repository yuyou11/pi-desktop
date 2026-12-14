// @vitest-environment jsdom
import './renderer-dom';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeProgress } from '@shared/knowledge';
import { knowledgeProgressIndex, useKnowledgeProgress } from '@/knowledge/KnowledgePage';
import { setApp } from '@/store/app';

function progress(overrides: Partial<KnowledgeProgress> = {}): KnowledgeProgress {
  return {
    kbId: 'kb',
    kind: 'index',
    phase: 'embedding',
    done: 0,
    total: 0,
    files: [],
    ...overrides,
  };
}

beforeEach(() => {
  setApp((state) => {
    state.knowledge.progress = null;
  });
});

describe('knowledgeProgressIndex', () => {
  it('derives active files and the busy folders above them once per progress object', () => {
    const current = progress({
      files: [
        { path: 'docs/api/auth.md', percent: 40 },
        { path: 'docs/deploy.md', percent: 80 },
      ],
    });

    const index = knowledgeProgressIndex(current, 'kb');
    expect([...index.active.keys()]).toEqual(['docs/api/auth.md', 'docs/deploy.md']);
    expect(index.active.get('docs/api/auth.md')?.percent).toBe(40);
    expect([...index.busyFolders].sort()).toEqual(['docs', 'docs/api']);
    expect(index.busyFolders.has('docs/api/auth.md')).toBe(false);
    expect(index.busyFolders.has('notes')).toBe(false);
    expect(knowledgeProgressIndex(current, 'kb')).toBe(index);
  });

  it('ignores progress for another base or another kind of run', () => {
    const current = progress({ files: [{ path: 'docs/auth.md', percent: 40 }] });

    expect(knowledgeProgressIndex(current, 'other').active.size).toBe(0);
    expect(knowledgeProgressIndex(current, 'other').busyFolders.size).toBe(0);
    expect(knowledgeProgressIndex({ ...current, kind: 'import' }, 'kb').active.size).toBe(0);
    expect(knowledgeProgressIndex({ ...current, kind: 'download', kbId: null }, 'kb').active.size).toBe(0);
    expect(knowledgeProgressIndex(null, 'kb').active.size).toBe(0);
  });
});

describe('useKnowledgeProgress', () => {
  it('publishes one shared throttled snapshot and clears its timer on unmount', () => {
    vi.useFakeTimers();
    try {
      const first = progress({ done: 0 });
      setApp((state) => {
        state.knowledge.progress = first;
      });
      const one = renderHook(() => useKnowledgeProgress());
      const two = renderHook(() => useKnowledgeProgress());
      expect(one.result.current).toBe(first);
      expect(two.result.current).toBe(first);

      const second = progress({ done: 1 });
      act(() => {
        setApp((state) => {
          state.knowledge.progress = second;
        });
      });
      expect(one.result.current).toBe(first);
      expect(two.result.current).toBe(first);
      expect(vi.getTimerCount()).toBe(1);

      // Events inside the window still coalesce to the latest progress.
      const third = progress({ done: 2 });
      act(() => {
        setApp((state) => {
          state.knowledge.progress = third;
        });
      });
      act(() => vi.advanceTimersByTime(120));
      expect(one.result.current).toBe(third);
      expect(two.result.current).toBe(third);

      const fourth = progress({ done: 3 });
      act(() => {
        setApp((state) => {
          state.knowledge.progress = fourth;
        });
      });
      one.unmount();
      expect(vi.getTimerCount()).toBe(1);
      two.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
