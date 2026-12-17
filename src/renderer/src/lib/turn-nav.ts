// The query rail beside the conversation: one entry per visible user message, in order.
//
// Entries are derived from the transcript items that are already in the store; the rail never
// owns a second copy of the conversation. A turn's assistant preview is the visible assistant
// text between its user message and the next one, normalized and cut to a few paragraphs.
import { decodePeerMessage } from '@shared/peer-message';
import { typedText } from '@shared/skill-message';
import { decodeTaskMessage } from '@shared/task-message';
import { decodeReferencePrompt } from '@shared/context-reference';
import type { Item, ItemOf } from '@/store/types';

export type TurnNavAssistantPreviewKind = 'empty' | 'running' | 'text';

export interface TurnNavItem {
  /** The user item's key; also the transcript row this entry jumps to. */
  key: string;
  userPreview: string;
  assistantPreview: string;
  assistantPreviewKind: TurnNavAssistantPreviewKind;
  isRunning: boolean;
}

export interface TurnNavLabels {
  assistantEmpty: string;
  assistantRunning: string;
  userFallback: string;
}

export interface TurnNavItemOptions extends TurnNavLabels {
  maxPreviewChars?: number;
  maxPreviewParagraphs?: number;
}

/** Wider panes only: the rail sits in the margin left of the transcript column. */
export const TURN_NAV_MIN_WIDTH_PX = 900;
/** Fixed pixel geometry: the rail keeps these sizes at every interface density. */
export const TURN_NAV_ROW_HEIGHT_PX = 10;
export const TURN_NAV_RAIL_PADDING_PX = 4;
export const TURN_NAV_RAIL_WIDTH_PX = 24;
export const TURN_NAV_BAR_WIDTH_PX = 8;
export const TURN_NAV_BAR_HEIGHT_PX = 2;
export const TURN_NAV_OVERSCAN_ROWS = 6;
/** Used until the rail has been measured, and in layout-less test environments. */
export const TURN_NAV_FALLBACK_HEIGHT_PX = 560;
export const TURN_NAV_MAX_PREVIEW_CHARS = 220;
export const TURN_NAV_MAX_PREVIEW_PARAGRAPHS = 2;

export type TurnNavBarColorTone = 'focus' | 'muted';

export interface TurnNavBarVisualState {
  colorTone: TurnNavBarColorTone;
  opacity: number;
  scaleX: number;
}

/** Only the hovered/focused bar grows; its neighbours keep their original length. */
export function resolveTurnNavBarVisualState(focused: boolean): TurnNavBarVisualState {
  return focused
    ? { colorTone: 'focus', opacity: 1, scaleX: TURN_NAV_RAIL_WIDTH_PX / TURN_NAV_BAR_WIDTH_PX }
    : { colorTone: 'muted', opacity: 0.58, scaleX: 1 };
}

const truncatePreview = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trimEnd()}…`;

/**
 * Collapse runs of whitespace, keep at most `maxParagraphs` blank-line separated paragraphs and
 * stop as soon as `maxChars` is exceeded, so streaming deltas never re-scan long history.
 */
export function buildTurnNavPreview(
  texts: readonly string[],
  fallback: string,
  maxPreviewChars = TURN_NAV_MAX_PREVIEW_CHARS,
  maxPreviewParagraphs = TURN_NAV_MAX_PREVIEW_PARAGRAPHS,
): string {
  const maxChars = Math.max(8, maxPreviewChars);
  const paragraphsLimit = Math.trunc(Math.max(1, maxPreviewParagraphs));
  let preview = '';
  let paragraphs = 1;
  let whitespace = false;
  let newlines = 0;
  for (const text of texts) {
    if (preview) {
      whitespace = true;
      newlines = 2;
    }
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index]!;
      if (/\s/u.test(character)) {
        whitespace = true;
        if (character === '\n') newlines += 1;
        continue;
      }
      if (whitespace && preview) {
        if (newlines >= 2) {
          if (paragraphs >= paragraphsLimit) return truncatePreview(preview, maxChars);
          paragraphs += 1;
          preview += '\n';
        } else {
          preview += ' ';
        }
      }
      preview += character;
      whitespace = false;
      newlines = 0;
      if (preview.length > maxChars) return truncatePreview(preview, maxChars);
    }
  }
  return preview || fallback;
}

/** What the user's message reads as in the rail preview, without transport wrappers. */
export function turnNavQueryText(item: ItemOf<'user'>): string {
  const peer = decodePeerMessage(item.text);
  if (peer) return peer.text;
  const task = decodeTaskMessage(item.text);
  if (task) return task.prompt || task.title;
  const attached = decodeReferencePrompt(item.text);
  return typedText(attached ? attached.text : item.text);
}

export function buildTurnNavItem(
  user: ItemOf<'user'>,
  assistantTexts: readonly ItemOf<'text'>[],
  isRunning: boolean,
  options: TurnNavItemOptions,
): TurnNavItem {
  const maxPreviewChars = options.maxPreviewChars ?? TURN_NAV_MAX_PREVIEW_CHARS;
  const maxPreviewParagraphs = options.maxPreviewParagraphs ?? TURN_NAV_MAX_PREVIEW_PARAGRAPHS;
  const userPreview = buildTurnNavPreview(
    [turnNavQueryText(user)],
    options.userFallback,
    maxPreviewChars,
    maxPreviewParagraphs,
  );
  const assistant = buildTurnNavPreview(
    assistantTexts.map((text) => text.text),
    '',
    maxPreviewChars,
    maxPreviewParagraphs,
  );
  if (assistant) {
    return {
      key: user.key,
      userPreview,
      assistantPreview: assistant,
      assistantPreviewKind: 'text',
      isRunning,
    };
  }
  if (isRunning) {
    return {
      key: user.key,
      userPreview,
      assistantPreview: options.assistantRunning,
      assistantPreviewKind: 'running',
      isRunning,
    };
  }
  return {
    key: user.key,
    userPreview,
    assistantPreview: options.assistantEmpty,
    assistantPreviewKind: 'empty',
    isRunning,
  };
}

const sameTurnNavItem = (a: TurnNavItem, b: TurnNavItem) =>
  a.key === b.key &&
  a.userPreview === b.userPreview &&
  a.assistantPreview === b.assistantPreview &&
  a.assistantPreviewKind === b.assistantPreviewKind &&
  a.isRunning === b.isRunning;

interface TurnNavCacheEntry {
  user: ItemOf<'user'>;
  texts: ItemOf<'text'>[];
  isRunning: boolean;
  item: TurnNavItem;
}

/**
 * Build the rail's items with per-turn reference caching. A streaming reply replaces one text
 * item per frame; every other turn keeps its cached item object, and the returned array keeps its
 * identity while nothing visible changed, so the rail does not re-render on every delta.
 *
 * `visibleKeys` is the transcript's row map: user messages and assistant text hidden behind a
 * collapsed compaction have no row and do not appear in the rail.
 */
export function createTurnNavSelector() {
  let cache = new Map<string, TurnNavCacheEntry>();
  let previousLabels = '';
  let previousItems: TurnNavItem[] = [];

  return function selectTurnNavItems(
    items: readonly Item[],
    visibleKeys: ReadonlyMap<string, number>,
    running: boolean,
    options: TurnNavLabels,
  ): TurnNavItem[] {
    const labels = `${options.assistantEmpty}\u0000${options.assistantRunning}\u0000${options.userFallback}`;
    if (labels !== previousLabels) {
      cache.clear();
      previousLabels = labels;
      previousItems = [];
    }

    // Only the last delivered, visible query owns the running state; queued input behind it does not.
    let runningKey: string | undefined;
    if (running) {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i]!;
        if (item.kind === 'user' && !item.queued && visibleKeys.has(item.key)) {
          runningKey = item.key;
          break;
        }
      }
    }

    const next = new Map<string, TurnNavCacheEntry>();
    const out: TurnNavItem[] = [];
    let i = 0;
    while (i < items.length) {
      const item = items[i]!;
      if (item.kind !== 'user') {
        i += 1;
        continue;
      }
      let end = i + 1;
      while (end < items.length && items[end]!.kind !== 'user') end += 1;
      if (visibleKeys.has(item.key)) {
        const isRunning = item.key === runningKey;
        const previous = cache.get(item.key);
        let unchanged = !!previous && previous.user === item && previous.isRunning === isRunning;
        if (unchanged) {
          let count = 0;
          for (let k = i + 1; k < end; k += 1) {
            const text = items[k]!;
            if (text.kind !== 'text' || !visibleKeys.has(text.key)) continue;
            if (previous!.texts[count] !== text) {
              unchanged = false;
              break;
            }
            count += 1;
          }
          if (unchanged && previous!.texts.length !== count) unchanged = false;
        }
        if (unchanged) {
          next.set(item.key, previous!);
          out.push(previous!.item);
        } else {
          const texts: ItemOf<'text'>[] = [];
          for (let k = i + 1; k < end; k += 1) {
            const text = items[k]!;
            if (text.kind === 'text' && visibleKeys.has(text.key)) texts.push(text);
          }
          const built = buildTurnNavItem(item, texts, isRunning, options);
          const cached = previous && sameTurnNavItem(previous.item, built) ? previous.item : built;
          next.set(item.key, { user: item, texts, isRunning, item: cached });
          out.push(cached);
        }
      }
      i = end;
    }
    cache = next;
    if (out.length === previousItems.length && out.every((item, index) => item === previousItems[index])) {
      return previousItems;
    }
    previousItems = out;
    return out;
  };
}

export interface TurnNavQueryPosition {
  key: string;
  /** Top of the query row in the scroller's content coordinates. */
  start: number;
  end: number;
}

export interface ResolveTurnNavActiveKeyOptions {
  positions: readonly TurnNavQueryPosition[];
  scrollOffsetPx: number;
  viewportHeightPx: number;
}

const finiteNonNegative = (value: number) => (Number.isFinite(value) ? Math.max(0, value) : 0);

/**
 * Which query the viewport is on: the visible query nearest the viewport's top edge, else the
 * closest one above it, else the first one below. Mirrors the "active query" rule of the timeline.
 */
export function resolveTurnNavActiveKey({
  positions,
  scrollOffsetPx,
  viewportHeightPx,
}: ResolveTurnNavActiveKeyOptions): string | undefined {
  if (!positions.length) return undefined;
  const viewportStart = finiteNonNegative(scrollOffsetPx);
  const viewportEnd = viewportStart + Math.max(1, finiteNonNegative(viewportHeightPx));
  let nearest: TurnNavQueryPosition | undefined;
  let before: TurnNavQueryPosition | undefined;
  let after: TurnNavQueryPosition | undefined;
  let distance = Number.POSITIVE_INFINITY;
  for (const position of positions) {
    const start = finiteNonNegative(position.start);
    const end = Math.max(start, finiteNonNegative(position.end));
    const delta = Math.abs(start - viewportStart);
    if (
      end >= viewportStart &&
      start <= viewportEnd &&
      (delta < distance ||
        (delta === distance &&
          nearest &&
          (start < nearest.start || (start === nearest.start && position.key < nearest.key))))
    ) {
      nearest = { key: position.key, start, end };
      distance = delta;
    }
    if (
      start <= viewportStart &&
      (!before || start > before.start || (start === before.start && position.key > before.key))
    ) {
      before = { key: position.key, start, end };
    }
    if (
      start > viewportStart &&
      (!after || start < after.start || (start === after.start && position.key < after.key))
    ) {
      after = { key: position.key, start, end };
    }
  }
  return (nearest ?? before ?? after)?.key;
}
