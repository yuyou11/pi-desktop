import { describe, expect, it } from 'vitest';
import { ANIMATE_BACKLOG_MS, createAnimateTimeline } from '../src/renderer/src/lib/animate-timeline';

const lastDelay = (slot: { baseDelay: number; step: number }, count: number) =>
  slot.baseDelay + (count - 1) * slot.step;

describe('streamed-text timeline', () => {
  it('compresses a large batch into the backlog window instead of delaying it for seconds', () => {
    const slot = createAnimateTimeline().take(1000, 12, 0);
    expect(slot.baseDelay).toBe(0);
    expect(lastDelay(slot, 1000)).toBeLessThanOrEqual(ANIMATE_BACKLOG_MS + 0.001);
    expect(lastDelay(slot, 1000)).toBeGreaterThan(ANIMATE_BACKLOG_MS * 0.9);
  });

  it('keeps the requested stagger while there is room', () => {
    expect(createAnimateTimeline().take(5, 12, 0)).toEqual({ baseDelay: 0, step: 12 });
  });

  it('keeps a following batch inside the cap even when the previous one ran ahead', () => {
    const timeline = createAnimateTimeline();
    timeline.take(1000, 12, 0);
    const slot = timeline.take(20, 12, 100);
    expect(slot.baseDelay).toBeGreaterThan(0);
    expect(lastDelay(slot, 20)).toBeLessThanOrEqual(ANIMATE_BACKLOG_MS + 0.001);
  });

  it('rewinds a duplicate render to the same schedule', () => {
    const timeline = createAnimateTimeline();
    const mark = timeline.mark();
    const first = timeline.take(1000, 12, 1000);
    timeline.rewind(mark);
    expect(timeline.take(1000, 12, 1000)).toEqual(first);
  });

  it('handles an empty batch', () => {
    expect(createAnimateTimeline().take(0, 12, 0)).toEqual({ baseDelay: 0, step: 12 });
  });
});
