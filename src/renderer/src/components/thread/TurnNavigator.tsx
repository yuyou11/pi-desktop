import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  TURN_NAV_BAR_HEIGHT_PX,
  TURN_NAV_BAR_WIDTH_PX,
  TURN_NAV_FALLBACK_HEIGHT_PX,
  TURN_NAV_OVERSCAN_ROWS,
  TURN_NAV_RAIL_PADDING_PX,
  TURN_NAV_RAIL_WIDTH_PX,
  TURN_NAV_ROW_HEIGHT_PX,
  resolveTurnNavBarVisualState,
  type TurnNavItem,
} from '@/lib/turn-nav';

const HOVER_OPEN_DELAY_MS = 120;
const HOVER_CLOSE_DELAY_MS = 80;
const RUNNING_MIN_OPACITY = 0.72;
const ACTIVE_OPACITY = 0.9;

/** The query rail beside a conversation: one bar per visible user message, in order. */
export function TurnNavigator({
  items,
  activeKey,
  onJump,
}: {
  items: readonly TurnNavItem[];
  activeKey: string | undefined;
  onJump: (key: string) => void;
}) {
  const t = useT();
  const itemCount = items.length;
  const railRef = useRef<HTMLDivElement>(null);
  const [rail, setRail] = useState({ top: 0, height: 0 });
  const [interactionKey, setInteractionKey] = useState<string | undefined>(undefined);

  const measureRail = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    const next = { top: el.scrollTop, height: el.clientHeight };
    setRail((previous) => (previous.top === next.top && previous.height === next.height ? previous : next));
  }, []);

  useLayoutEffect(() => {
    measureRail();
    const el = railRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureRail);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureRail, itemCount]);

  const activeIndex = useMemo(
    () => (activeKey === undefined ? -1 : items.findIndex((item) => item.key === activeKey)),
    [activeKey, items],
  );

  // Keep the active bar inside the rail's own viewport when the conversation scrolls.
  useEffect(() => {
    if (activeIndex < 0 || itemCount < 2) return;
    const el = railRef.current;
    if (!el) return;
    const height = el.clientHeight || TURN_NAV_FALLBACK_HEIGHT_PX;
    const rowTop = activeIndex * TURN_NAV_ROW_HEIGHT_PX;
    const rowBottom = rowTop + TURN_NAV_ROW_HEIGHT_PX;
    const viewTop = el.scrollTop - TURN_NAV_RAIL_PADDING_PX;
    const viewBottom = el.scrollTop + height - TURN_NAV_RAIL_PADDING_PX;
    let next: number | undefined;
    if (rowTop < viewTop) next = Math.max(0, rowTop + TURN_NAV_RAIL_PADDING_PX);
    else if (rowBottom > viewBottom) next = Math.max(0, rowBottom + TURN_NAV_RAIL_PADDING_PX - height);
    if (next === undefined || next === el.scrollTop) return;
    el.scrollTop = next;
    measureRail();
  }, [activeIndex, itemCount, measureRail]);

  const onRailScroll = () => {
    setInteractionKey(undefined);
    measureRail();
  };

  if (itemCount < 2) return null;

  const viewportHeight = rail.height || TURN_NAV_FALLBACK_HEIGHT_PX;
  const contentTop = Math.max(0, rail.top - TURN_NAV_RAIL_PADDING_PX);
  const contentBottom = Math.max(contentTop, rail.top + viewportHeight - TURN_NAV_RAIL_PADDING_PX);
  const firstIndex = Math.max(0, Math.floor(contentTop / TURN_NAV_ROW_HEIGHT_PX) - TURN_NAV_OVERSCAN_ROWS);
  const lastIndex = Math.min(itemCount, Math.ceil(contentBottom / TURN_NAV_ROW_HEIGHT_PX) + TURN_NAV_OVERSCAN_ROWS);
  const interactionIndex = interactionKey === undefined ? -1 : items.findIndex((item) => item.key === interactionKey);
  const focusIndex = interactionIndex >= 0 ? interactionIndex : undefined;
  const visible: { item: TurnNavItem; index: number }[] = [];
  for (let index = firstIndex; index < lastIndex; index += 1) {
    const item = items[index];
    if (item) visible.push({ item, index });
  }

  return (
    // The 900px breakpoint mirrors TURN_NAV_MIN_WIDTH_PX, matching the container the transcript frame names.
    <nav
      aria-label={t('transcript.turnNav.label')}
      data-turn-nav=""
      data-item-count={itemCount}
      data-rendered-item-count={visible.length}
      className="pointer-events-none invisible absolute inset-y-0 left-[12px] z-10 -translate-x-2 opacity-0 transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none @min-[900px]/conversation:visible @min-[900px]/conversation:translate-x-0 @min-[900px]/conversation:opacity-100"
      style={{ width: TURN_NAV_RAIL_WIDTH_PX }}
    >
      {/* Only vertical scrolling: the focused bar grows to the rail's width, so the rail must
          never allow horizontal overflow. */}
      <div
        ref={railRef}
        onPointerLeave={() => setInteractionKey(undefined)}
        onScroll={onRailScroll}
        className="turn-nav-rail pointer-events-auto absolute top-1/2 left-0 max-h-[calc(100%-6rem)] -translate-y-1/2 overflow-x-hidden overflow-y-auto"
        style={{ width: TURN_NAV_RAIL_WIDTH_PX, paddingBlock: TURN_NAV_RAIL_PADDING_PX }}
      >
        <div className="relative" style={{ width: TURN_NAV_RAIL_WIDTH_PX, height: itemCount * TURN_NAV_ROW_HEIGHT_PX }}>
          {visible.map(({ item, index }) => (
            <TurnNavigatorItemView
              key={item.key}
              item={item}
              itemIndex={index}
              start={index * TURN_NAV_ROW_HEIGHT_PX}
              active={item.key === activeKey}
              focused={index === focusIndex}
              highlightActive={focusIndex === undefined && item.key === activeKey}
              onInteractionChange={setInteractionKey}
              onJump={onJump}
            />
          ))}
        </div>
      </div>
    </nav>
  );
}

const TurnNavigatorItemView = memo(function TurnNavigatorItemView({
  item,
  itemIndex,
  start,
  active,
  focused,
  highlightActive,
  onInteractionChange,
  onJump,
}: {
  item: TurnNavItem;
  itemIndex: number;
  start: number;
  active: boolean;
  focused: boolean;
  highlightActive: boolean;
  onInteractionChange: (key: string | undefined) => void;
  onJump: (key: string) => void;
}) {
  const t = useT();
  const visualState = resolveTurnNavBarVisualState(focused);
  return (
    <div
      className="absolute top-0 left-0"
      style={{
        width: TURN_NAV_RAIL_WIDTH_PX,
        height: TURN_NAV_ROW_HEIGHT_PX,
        transform: `translateY(${start}px)`,
      }}
    >
      <HoverCard openDelay={HOVER_OPEN_DELAY_MS} closeDelay={HOVER_CLOSE_DELAY_MS}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            aria-current={active ? 'location' : undefined}
            aria-label={t('transcript.turnNav.jump', { index: itemIndex + 1 })}
            data-turn-nav-item={item.key}
            data-active={active ? 'true' : 'false'}
            data-running={item.isRunning ? 'true' : 'false'}
            onBlur={() => onInteractionChange(undefined)}
            onClick={() => onJump(item.key)}
            onFocus={() => onInteractionChange(item.key)}
            onPointerEnter={() => onInteractionChange(item.key)}
            onPointerLeave={() => onInteractionChange(undefined)}
            className="flex items-center justify-start rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            style={{ width: TURN_NAV_RAIL_WIDTH_PX, height: TURN_NAV_ROW_HEIGHT_PX }}
          >
            {/* The bar grows from its left edge so longer bars stay aligned with idle ones. */}
            <span className="turn-nav-enter block" aria-hidden="true">
              <span
                className={cn(
                  'block origin-left rounded-full transition-[height,opacity,transform,background-color] duration-150 ease-out motion-reduce:transition-none',
                  visualState.colorTone === 'focus' || highlightActive ? 'bg-foreground' : 'bg-muted-foreground',
                )}
                style={{
                  width: TURN_NAV_BAR_WIDTH_PX,
                  height: TURN_NAV_BAR_HEIGHT_PX,
                  opacity: highlightActive
                    ? ACTIVE_OPACITY
                    : item.isRunning
                      ? Math.max(visualState.opacity, RUNNING_MIN_OPACITY)
                      : visualState.opacity,
                  transform: `scaleX(${visualState.scaleX})`,
                }}
              />
            </span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent
          align="start"
          side="right"
          sideOffset={8}
          data-turn-nav-tooltip={item.key}
          className="w-80 max-w-[calc(100vw-2rem)] border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <div className="space-y-2">
            <p className="line-clamp-2 text-sm leading-5 font-medium whitespace-pre-line">{item.userPreview}</p>
            <p
              className={cn(
                'line-clamp-3 text-sm leading-5 whitespace-pre-line',
                item.assistantPreviewKind === 'text' ? 'text-popover-foreground/80' : 'text-muted-foreground',
              )}
            >
              {item.assistantPreview}
            </p>
          </div>
        </HoverCardContent>
      </HoverCard>
    </div>
  );
});
