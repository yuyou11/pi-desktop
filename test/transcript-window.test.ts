// @vitest-environment jsdom
// The window math behind a long transcript: heights per width, offsets, and the rows a scroll
// position keeps mounted. Measurement itself needs a real layout and is covered in the app.
import { afterEach, describe, expect, it } from 'vitest';
import type { Item } from '@/store/types';
import {
  clearRowHeights,
  estimateRowHeight,
  rememberRowHeight,
  rowHeight,
  rowHeightCacheSize,
  rowKey,
  rowOffsets,
  TRANSCRIPT_HEIGHT_CACHE_MAX,
  visibleRange,
} from '@/lib/transcript-window';

const text = (key: string, length: number): Item => ({ kind: 'text', key, text: 'x'.repeat(length), live: false });

afterEach(() => clearRowHeights());

describe('row heights', () => {
  it('estimates from the text length and the available width', () => {
    expect(estimateRowHeight(0, 760)).toBe(96);
    const narrow = estimateRowHeight(4000, 500);
    const wide = estimateRowHeight(4000, 1000);
    expect(narrow).toBeGreaterThan(wide);
    expect(wide).toBeGreaterThan(100);
  });

  it('invalidates a cached text hash when an item is edited in place', () => {
    const item = text('a', 100);
    const before = rowKey(item, 760);
    (item as { text: string }).text = 'y'.repeat(100);
    expect(rowKey(item, 760)).not.toBe(before);
  });

  it('keys a measurement by content, width and font', () => {
    const item = text('a', 100);
    const key = rowKey(item, 760);
    expect(rowKey(item, 760)).toBe(key);
    expect(rowKey(item, 700)).not.toBe(key);
    expect(rowKey(text('b', 101), 760)).not.toBe(key);
    rememberRowHeight(item, 760, 321);
    expect(rowHeight(item, 760)).toBe(321);
    // A different width falls back to the estimate, not the measurement at 760.
    expect(rowHeight(item, 700)).toBe(estimateRowHeight(100, 700));
  });
});

describe('window math', () => {
  const heights = [100, 200, 300, 400, 500];
  const offsets = rowOffsets(heights);

  it('lays rows out with the top padding and gap', () => {
    expect(offsets[0]).toBe(24);
    expect(offsets[1]).toBe(24 + 100 + 16);
    expect(offsets.at(-1)).toBe(24 + (100 + 16) + (200 + 16) + (300 + 16) + (400 + 16));
  });

  it('keeps the viewport and its buffer mounted', () => {
    // Scrolled into the second row: the first is still within the buffer above.
    const { start, end } = visibleRange(offsets, heights, 200, 600, 900);
    expect(start).toBe(0);
    expect(end).toBe(5);
    // Far down: the first rows leave the window.
    const lower = visibleRange(offsets, heights, 900, 100, 100);
    expect(lower.start).toBeGreaterThan(0);
    expect(lower.end).toBeGreaterThan(lower.start);
  });

  it('never returns a range outside the rows', () => {
    const empty = visibleRange([], [], 0, 800);
    expect(empty).toEqual({ start: 0, end: 0 });
    const atEnd = visibleRange(offsets, heights, 5000, 800);
    expect(atEnd.start).toBeLessThanOrEqual(heights.length);
    expect(atEnd.end).toBeLessThanOrEqual(heights.length);
  });
});

describe('live measurements and cache bounds', () => {
  it('keys a live row by its item, so growing text overwrites one measurement', () => {
    const item: Item = { kind: 'text', key: 'live', text: 'a', live: true };
    const key = rowKey(item, 760);
    rememberRowHeight(item, 760, 120);
    expect(rowKey(item, 760)).toBe(key);
    (item as { text: string; live: boolean }).text = 'abcdef';
    expect(rowKey(item, 760)).toBe(key);
    rememberRowHeight(item, 760, 180);
    expect(rowHeight(item, 760)).toBe(180);
    expect(rowHeightCacheSize()).toBe(1);
  });

  it('evicts the oldest measurements after the cap', () => {
    clearRowHeights();
    for (let i = 0; i < TRANSCRIPT_HEIGHT_CACHE_MAX + 3; i += 1)
      rememberRowHeight(text(`row-${i}`, 10 + i), 760, 100 + i);
    expect(rowHeightCacheSize()).toBe(TRANSCRIPT_HEIGHT_CACHE_MAX);
    // The third-oldest was evicted; the newest is still present.
    expect(rowHeight(text('row-0', 10), 760)).toBe(estimateRowHeight(10, 760));
    expect(rowHeight(text(`row-${TRANSCRIPT_HEIGHT_CACHE_MAX + 2}`, 10 + TRANSCRIPT_HEIGHT_CACHE_MAX + 2), 760)).toBe(
      100 + TRANSCRIPT_HEIGHT_CACHE_MAX + 2,
    );
  });
});
