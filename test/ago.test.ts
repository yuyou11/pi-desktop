// @vitest-environment jsdom
import './renderer-dom';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAgo } from '@/lib/format';

describe('useAgo shared clock', () => {
  it('starts one interval for all instances and stops it after the last unmount', () => {
    vi.useFakeTimers();
    try {
      const now = new Date('2026-01-01T00:00:00Z').getTime();
      vi.setSystemTime(now);
      const setIntervalSpy = vi.spyOn(window, 'setInterval');
      const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

      const first = renderHook(() => useAgo(now));
      const second = renderHook(() => useAgo(now));
      expect(first.result.current).toBe('just now');
      expect(second.result.current).toBe('just now');
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      act(() => vi.advanceTimersByTime(31_000));
      expect(first.result.current).toBe('1m');
      expect(second.result.current).toBe('1m');

      first.unmount();
      expect(clearIntervalSpy).not.toHaveBeenCalled();
      second.unmount();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses publishing while the document is hidden', () => {
    vi.useFakeTimers();
    try {
      const now = new Date('2026-01-01T00:00:00Z').getTime();
      vi.setSystemTime(now);
      const hidden = vi.spyOn(Document.prototype, 'hidden', 'get').mockReturnValue(true);
      const { result } = renderHook(() => useAgo(now));

      act(() => vi.advanceTimersByTime(31_000));
      expect(result.current).toBe('just now');

      hidden.mockReturnValue(false);
      act(() => vi.advanceTimersByTime(30_000));
      expect(result.current).toBe('1m');
    } finally {
      vi.useRealTimers();
    }
  });
});
