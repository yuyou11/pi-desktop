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
export const TRANSCRIPT_TOP_PADDING_PX = 24;
const MAX_ESTIMATE_PX = 1800;
const MIN_ESTIMATE_PX = 60;
const LINE_HEIGHT_PX = 26;

/** Measurements are per content + width + theme; cap them so long sessions do not grow without bound. */
export const TRANSCRIPT_HEIGHT_CACHE_MAX = 5000;
const heights = new Map<string, number>();
const textHashes = new WeakMap<Item, { text: string; hash: string }>();

const textOf = (item: Item): string => {
  if ('text' in item && typeof item.text === 'string') return item.text;
  if ('md' in item && typeof item.md === 'string') return item.md;
  if ('summary' in item && typeof item.summary === 'string') return item.summary;
  return '';
};

/** Stable across renders and, for text rows, across runs and sessions. */
export function rowKey(item: Item, width: number, theme = themeSignature()): string {
  const text = textOf(item);
  let identity = item.key;
  // A live row is measured anew whenever its text grows: key it by the item, not by every version's hash,
  // so one streaming reply keeps one measurement entry instead of a new cache row per tick.
  if (text && !(item.kind === 'text' && item.live)) {
    const cached = textHashes.get(item);
    if (cached?.text === text) identity = cached.hash;
    else {
      identity = contentHash(text);
      textHashes.set(item, { text, hash: identity });
    }
  }
  return `${item.kind}:${identity}:${Math.round(width)}:${theme}`;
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
export function rowHeight(item: Item, width: number, theme = themeSignature()): number {
  const key = rowKey(item, width, theme);
  const value = heights.get(key);
  if (value !== undefined) {
    // Refresh LRU order.
    heights.delete(key);
    heights.set(key, value);
    return value;
  }
  return estimateOf(item, width);
}

/** Record a measured height; true when it moved by more than a subpixel. */
export function rememberRowHeight(item: Item, width: number, measured: number, theme = themeSignature()): boolean {
  const key = rowKey(item, width, theme);
  const previous = heights.get(key);
  if (previous !== undefined && Math.abs(previous - measured) < 0.5) return false;
  if (previous !== undefined) heights.delete(key);
  heights.set(key, measured);
  while (heights.size > TRANSCRIPT_HEIGHT_CACHE_MAX) {
    const oldest = heights.keys().next().value;
    if (oldest === undefined) break;
    heights.delete(oldest);
  }
  return true;
}

/** Top of every row, including the content's top padding and the gap between rows. */
export function rowOffsets(heightsOf: number[]): number[] {
  const offsets: number[] = [];
  let top = TRANSCRIPT_TOP_PADDING_PX;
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
  // offsets is monotonic, so both edges are binary searches rather than a scan of every row.
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] + heightsOf[mid] < top) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;
  lo = start;
  hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] < bottom) lo = mid + 1;
    else hi = mid;
  }
  return { start, end: lo };
}

/** The heights used for one render, in row order. */
export function rowHeights(items: Item[], width: number): number[] {
  return items.map((item) => rowHeight(item, width));
}

/** Tests only: measurements must not leak between cases. */
export function clearRowHeights() {
  heights.clear();
}

/** Test seam: the number of cached measurements. */
export const rowHeightCacheSize = () => heights.size;
