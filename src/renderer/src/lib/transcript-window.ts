// Row measurements and the visible window for a long transcript.
//
// A transcript that has been scrolled through keeps a height per row, keyed by the row's content,
// the available width and the font/theme signature: resizing the window or switching themes changes
// every row's height, while the same reply at the same width reuses its measurement. Unmounted rows
// are replaced by spacers of that height, so the scrollbar and the rows around the viewport keep
// their place.
import type { Item } from '@/store/types';
import { contentHash, themeSignature } from './markdown-snapshot';

/** Conversations with fewer rows than this stay mounted; the cost is low and the risk is zero. */
export const TRANSCRIPT_WINDOW_AFTER = 120;
/** Rows this far outside the viewport are mounted anyway: they are measured before they scroll in. */
export const TRANSCRIPT_WINDOW_BUFFER_PX = 900;
export const TRANSCRIPT_ROW_GAP_PX = 16;
const CONTENT_TOP_PX = 24;
const MAX_ESTIMATE_PX = 1800;
const MIN_ESTIMATE_PX = 60;
const LINE_HEIGHT_PX = 26;

const heights = new Map<string, number>();

const textOf = (item: Item): string => {
  if ('text' in item && typeof item.text === 'string') return item.text;
  if ('md' in item && typeof item.md === 'string') return item.md;
  if ('summary' in item && typeof item.summary === 'string') return item.summary;
  return '';
};

/** Stable across renders and, for text rows, across runs and sessions. */
export function rowKey(item: Item, width: number): string {
  const text = textOf(item);
  const identity = text ? contentHash(text) : item.key;
  return `${item.kind}:${identity}:${Math.round(width)}:${themeSignature()}`;
}

/** Rows without text (tool groups, cards) are roughly a card high; text rows follow their length. */
export function estimateRowHeight(chars: number, width: number): number {
  if (chars <= 0) return 96;
  const perLine = Math.max(24, Math.floor((width || 760) / 7.2));
  const lines = Math.ceil(chars / perLine) + 1;
  return Math.max(MIN_ESTIMATE_PX, Math.min(MAX_ESTIMATE_PX, Math.round(lines * LINE_HEIGHT_PX)));
}

function estimateOf(item: Item, width: number): number {
  return estimateRowHeight(textOf(item).length, width);
}

/** The best height known for this row: a measurement when it has one, otherwise the text estimate. */
export function rowHeight(item: Item, width: number): number {
  return heights.get(rowKey(item, width)) ?? estimateOf(item, width);
}

/** Record a measured height; true when it moved by more than a subpixel. */
export function rememberRowHeight(item: Item, width: number, measured: number): boolean {
  const key = rowKey(item, width);
  const previous = heights.get(key);
  if (previous !== undefined && Math.abs(previous - measured) < 0.5) return false;
  heights.set(key, measured);
  return true;
}

/** Top of every row, including the content's top padding and the gap between rows. */
export function rowOffsets(heightsOf: number[]): number[] {
  const offsets: number[] = [];
  let top = CONTENT_TOP_PX;
  for (const height of heightsOf) {
    offsets.push(top);
    top += height + TRANSCRIPT_ROW_GAP_PX;
  }
  return offsets;
}

/** Which rows intersect the viewport plus the measurement buffer. */
export function visibleRange(
  offsets: number[],
  heightsOf: number[],
  scrollTop: number,
  viewport: number,
  buffer = TRANSCRIPT_WINDOW_BUFFER_PX,
): { start: number; end: number } {
  const top = scrollTop - buffer;
  const bottom = scrollTop + viewport + buffer;
  let start = 0;
  while (start < offsets.length && offsets[start] + heightsOf[start] < top) start += 1;
  let end = start;
  while (end < offsets.length && offsets[end] < bottom) end += 1;
  return { start, end: Math.min(offsets.length, end) };
}

/** The heights used for one render, in row order. */
export function rowHeights(items: Item[], width: number): number[] {
  return items.map((item) => rowHeight(item, width));
}

/** Tests only: measurements must not leak between cases. */
export function clearRowHeights() {
  heights.clear();
}
