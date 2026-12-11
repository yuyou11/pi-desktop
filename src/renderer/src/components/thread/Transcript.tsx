import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, FilePenIcon, FilePlus2Icon, PinIcon } from 'lucide-react';
import { changedFileSummaries } from '@/lib/changed-files';
import { findRange, markQuoted, quoteLinks, revealItem, type QuotePin } from '@/lib/quote-links';
import type { SetupStep } from '@shared/protocol';
import { fmtDur, fmtTok } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { PET_PERCH } from '@/components/composer/Clawd';
import { runningTasks } from '@/components/workspace/Panels';
import { openConversationLink, openDiffRef, openFileRef, openLocalPath, togglePanel } from '@/store/actions';
import { copyText } from '@/components/common/Copy';
import { workspaceHttpUrl } from '@shared/workspace-web';
import { toast } from 'sonner';
import { useApp } from '@/store/app';
import { hasUserScrollIntent } from '@/lib/scrollbars';
import { collapsedItems } from '@/store/transcript';
import {
  TRANSCRIPT_WINDOW_AFTER,
  rowHeights,
  rowOffsets,
  rowHeight,
  rememberRowHeight,
  visibleRange,
} from '@/lib/transcript-window';
import { rememberScroll, savedScroll, type ScrollSpot } from '@/store/scroll';
import type { Item, ItemOf, SessionView } from '@/store/types';
import { Deliverables } from './Deliverables';
import { SelectionMenu } from './SelectionMenu';
import {
  AskCard,
  BashItem,
  CompactionItem,
  FootItem,
  GroupItem,
  HandoffItem,
  isPendingAsk,
  NoteItem,
  PeerMessageCard,
  PeerSendItem,
  PermItem,
  PlanItem,
  PrEventItem,
  SuggestItem,
  TaskEventItem,
  TextItem,
  UserItem,
} from './Items';

/** Keep the inline summary compact while allowing the user to inspect every file in place. */
const MAX_INLINE_CHANGED_FILES = 5;

function fileIsDirty(s: SessionView, file: { path: string }) {
  // A clean working tree means the session's branch changes were committed (or otherwise confirmed).
  // Before the first refresh, keep the previous list rather than hiding it optimistically.
  return !s.gitState || s.gitState.dirty.includes(file.path);
}

/** The session's files stay visible until the working tree confirms that they were committed. */
function ChangedFiles({ s }: { s: SessionView }) {
  const t = useT();
  // Declared deliverables get their own card below; listing them here too would just repeat rows.
  const outputs = (s.meta.baseCommit ? s.outputs.filter((file) => fileIsDirty(s, file)) : s.outputs).filter(
    (file) => !file.presented,
  );
  const changes = s.meta.baseCommit ? s.changes.filter((file) => fileIsDirty(s, file)) : s.sessionChanges;
  const files = changedFileSummaries(outputs, changes);
  const [expanded, setExpanded] = useState(false);
  const initial = files.slice(0, MAX_INLINE_CHANGED_FILES);
  const extra = files.slice(MAX_INLINE_CHANGED_FILES);
  const renderFile = (file: (typeof files)[number]) => {
    const { change, created } = file;
    return (
      <li key={file.path}>
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent"
          title={file.path}
          onClick={() => openDiffRef(file.path)}
        >
          {created ? (
            <FilePlus2Icon className="size-3.5 shrink-0 text-success" />
          ) : (
            <FilePenIcon className="size-3.5 shrink-0 text-info" />
          )}
          <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
          <span className="shrink-0 text-muted-foreground">{t(created ? 'progress.created' : 'progress.edited')}</span>
          {change && !change.binary && (
            <span className="shrink-0 font-mono tabular-nums">
              <span className="text-success">+{change.add}</span>{' '}
              <span className="text-destructive">−{change.del}</span>
            </span>
          )}
        </button>
      </li>
    );
  };
  if (!files.length) return null;
  return (
    <section className="rounded-xl surface-flat bg-card/60 px-3.5 py-2.5">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <FilePenIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">{t('thread.filesChanged', { n: files.length })}</span>
        {!!extra.length && (
          <button
            type="button"
            className="shrink-0 text-xs font-normal text-muted-foreground hover:text-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {t(expanded ? 'thread.filesCollapse' : 'thread.filesShowAll')}
          </button>
        )}
      </div>
      <ul className="space-y-0.5">
        {initial.map(renderFile)}
        {!!extra.length && (
          <li className="list-none">
            <div
              className={cn(
                'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
                expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
              )}
            >
              <div className="min-h-0 overflow-hidden">
                <ul className="space-y-0.5">{extra.map(renderFile)}</ul>
              </div>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}

function QuotePins({ pins }: { pins?: QuotePin[] }) {
  const t = useT();
  if (!pins?.length) return null;
  return (
    <div data-quote-pins className="mt-1 flex flex-wrap gap-1.5">
      {pins.map((pin) => (
        <button
          key={pin.userKey}
          type="button"
          onClick={() => revealItem(pin.userKey)}
          title={pin.comment ? t('transcript.pinTip', { comment: pin.comment }) : t('transcript.pinTipClick')}
          className="flex max-w-64 items-center gap-1 rounded-full border bg-muted/30 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <PinIcon className="size-3 shrink-0" />
          <span className="truncate">{pin.comment || t('transcript.pinLabel')}</span>
        </button>
      ))}
    </div>
  );
}

function renderItem(
  sid: string,
  item: Item,
  items: Item[],
  index: number,
  view: string,
  quoted?: (string | null)[],
  before?: Map<string, number>,
) {
  switch (item.kind) {
    case 'user':
      return <UserItem sid={sid} item={item} quoted={quoted} />;
    case 'text':
      return <TextItem sid={sid} item={item} />;
    case 'bash':
      return <BashItem item={item} />;
    case 'note':
      return <NoteItem item={item} />;
    case 'group':
      return <GroupItem sid={sid} item={item} view={view} />;
    case 'perm':
      return <PermItem sid={sid} item={item} />;
    case 'ask':
      return <AskCard sid={sid} item={item} />;
    case 'plan':
      return <PlanItem sid={sid} item={item} />;
    case 'suggest':
      return <SuggestItem sid={sid} item={item} />;
    case 'compaction':
      return <CompactionItem sid={sid} item={item} before={before?.get(item.key) ?? 0} />;
    case 'handoff':
      return <HandoffItem sid={sid} item={item} before={before?.get(item.key) ?? 0} />;
    case 'peerSend':
      return <PeerSendItem item={item} />;
    case 'taskEvent':
      return <TaskEventItem item={item} />;
    case 'prEvent':
      return <PrEventItem sid={sid} item={item} />;
    case 'foot': {
      let prev: string | undefined;
      for (let i = index - 1; i >= 0; i--)
        if (items[i].kind === 'text') {
          prev = (items[i] as any).text;
          break;
        }
      const next = items.slice(index + 1).find((i): i is ItemOf<'user'> => i.kind === 'user');
      return <FootItem sid={sid} item={item} prevText={prev} forkAt={next?.entryId} />;
    }
  }
}

/** What is happening while a session starts: the worktree, then the agent with its extensions and MCP servers. */
function SetupCard({ steps }: { steps: SetupStep[] }) {
  const t = useT();
  const failed = steps.some((x) => x.state === 'error');
  return (
    <div className="rounded-xl surface-flat bg-card px-4 py-3 text-sm">
      <div className="mb-2 flex items-center gap-2 font-medium">
        {failed ? <CircleAlertIcon className="size-4 text-destructive" /> : <span className="spark spin" />}
        {t(failed ? 'transcript.setupFailed' : 'transcript.setupRunning')}
      </div>
      <ul className="space-y-1.5">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-2">
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
              {step.state === 'done' ? (
                <CheckIcon className="size-3.5 text-success" />
              ) : step.state === 'error' ? (
                <CircleAlertIcon className="size-3.5 text-destructive" />
              ) : step.state === 'running' ? (
                <span className="size-3 animate-spin rounded-full border-[1.5px] border-primary border-t-transparent" />
              ) : (
                <span className="size-2.5 rounded-full border-[1.5px] border-muted-foreground/40" />
              )}
            </span>
            <span className="min-w-0">
              <span
                className={cn(
                  step.state === 'pending' || step.state === 'done' ? 'text-muted-foreground' : 'text-foreground',
                )}
              >
                {step.label}
              </span>
              {step.detail && <span className="block text-xs break-words text-destructive">{step.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
      {failed && <div className="mt-2 text-xs text-muted-foreground">{t('transcript.setupRetry')}</div>}
    </div>
  );
}

function StatusLine({ s }: { s: SessionView }) {
  const t = useT();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!s.running) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [s.running]);
  const tasks = runningTasks(s).length;
  const elapsed = Date.now() - s.t0;
  if (s.setup) return null; // the start-up card says what is happening
  // Between turns, background tasks keep going: say so instead of showing a sleeping spark.
  if (!s.running && !s.compacting && !tasks) return s.items.length ? <span className="spark opacity-60" /> : null;
  if (!s.running && !s.compacting) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="spark opacity-60" />
        <button
          className="rounded-md bg-info/15 px-1.5 py-0.5 text-info hover:bg-info/25"
          title={t('transcript.showTasks')}
          onClick={() => togglePanel(s.meta.id, 'tasks', true)}
        >
          {t(tasks > 1 ? 'transcript.runningTasks' : 'transcript.runningTask', { n: tasks })}
        </button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2 overflow-hidden text-sm whitespace-nowrap text-muted-foreground">
      <span className="spark spin shrink-0" />
      {s.running && (
        <span className="shrink-0">{t('transcript.tokens', { dur: fmtDur(elapsed), tokens: fmtTok(s.tokens) })}</span>
      )}
      {tasks > 0 && (
        <button
          className="shrink-0 rounded-md bg-info/15 px-1.5 py-0.5 text-info hover:bg-info/25"
          title={t('transcript.showTasks')}
          onClick={() => togglePanel(s.meta.id, 'tasks', true)}
        >
          {t(tasks > 1 ? 'transcript.runningTasks' : 'transcript.runningTask', { n: tasks })}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate">
        {s.waiting
          ? t('transcript.waitingYou')
          : s.compacting && !s.stopping
            ? t('status.compacting')
            : s.statusText || t('status.thinking')}
      </span>
    </div>
  );
}

/** The question the agent is waiting on, docked right above the composer so it stays in view while the transcript scrolls. */
export function AskDock({ s }: { s: SessionView }) {
  const item = s.items.find((i): i is ItemOf<'ask'> => i.kind === 'ask' && !i.resolved && !!i.requestId);
  if (!item) return null;
  return (
    <div
      {...PET_PERCH}
      data-shortcut-request={item.key}
      className="mx-auto max-h-[65%] w-full max-w-[786px] shrink-0 overflow-y-auto px-6 pb-2"
    >
      <AskCard key={item.key} sid={s.meta.id} item={item} />
    </div>
  );
}

/** How close to the bottom the "Latest" button stays hidden. */
const STICK_PX = 160;
/** How close to the bottom counts as "following the answer": scrolling up even a little lets go, so streaming text never pulls the view back. */
const FOLLOW_PX = 24;

const gapToBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
const nearBottom = (el: HTMLElement) => gapToBottom(el) < STICK_PX;

/** How long a reopened conversation keeps pulling itself back to where it was while its content settles. */
const RESTORE_MS = 1500;

/**
 * A long conversation mounts its newest rows first, so opening it paints the answer the reader is
 * looking at instead of blocking on the whole history. The rest mounts in idle slices, above the view.
 * Below the threshold one commit is cheap and the transcript looks exactly like it always did.
 *
 * Weight matters as much as length: a short conversation full of formulas and code costs more to
 * mount than a long one of one-line replies, so the first window follows a character budget too.
 */
export const TRANSCRIPT_HYDRATE_AFTER = 40;
export const TRANSCRIPT_HYDRATE_CHARS = 24_000;
export const TRANSCRIPT_FIRST_MIN_ROWS = 3;
export const TRANSCRIPT_FIRST_MAX_ROWS = 20;
/** Roughly two screens of text: enough to fill the viewport before the rest arrives. */
const TRANSCRIPT_FIRST_CHARS = 4_000;
/** Upper bound of mounted rows for one frame; the range update settles the real window next frame. */
const TRANSCRIPT_WINDOW_MAX_ROWS = 60;
export const TRANSCRIPT_HYDRATE_CHUNK = 6;
/** A busy window must still finish hydrating: the idle callback fires anyway after this. */
const HYDRATE_TIMEOUT_MS = 250;

/** How much text a row holds, for the window budget (tool rows are cheap and count as nothing). */
function rowChars(item: Item): number {
  if ('text' in item && typeof item.text === 'string') return item.text.length;
  if ('md' in item && typeof item.md === 'string') return item.md.length;
  if ('summary' in item && typeof item.summary === 'string') return item.summary.length;
  return 0;
}

/** The first window: at least a few rows, and no more than about two screens of text. */
export function firstWindowStart(items: Item[]): number {
  let chars = 0;
  let count = 0;
  for (let i = items.length - 1; i >= 0 && count < TRANSCRIPT_FIRST_MAX_ROWS; i -= 1) {
    chars += rowChars(items[i]);
    count += 1;
    if (chars >= TRANSCRIPT_FIRST_CHARS && count >= TRANSCRIPT_FIRST_MIN_ROWS) break;
  }
  return Math.max(0, items.length - count);
}

/** The row crossing the viewport's top edge: the one a prepended chunk must not move. */
function firstVisibleRow(scroller: HTMLElement): HTMLElement | null {
  const top = scroller.getBoundingClientRect().top;
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-item-key]'))
    if (row.getBoundingClientRect().bottom > top + 1) return row;
  return null;
}

/** The conversation, kept pinned to the bottom while the user is near it. */
export function Transcript({ s }: { s: SessionView }) {
  const t = useT();
  const view = useApp((st) => st.prefs.viewMode);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** Where a reopened conversation is being put back to; content (markdown, images) keeps growing for a moment, so it is re-applied until the user scrolls or the time is up. */
  const restoring = useRef<ScrollSpot | null>(null);
  /** A smooth jump is in flight: scroll events from the animation are not the user's. */
  const jumping = useRef(false);
  /** Last seen scroll offset and content height, to tell the user scrolling up from the content shrinking under the view. */
  const last = useRef({ top: 0, height: 0 });
  const handledScrollRequest = useRef<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const sid = s.meta.id;
  // The composer owns the live checklist. Historical updates are not transcript rows.
  const items = useMemo(() => s.items.filter((item) => item.kind !== 'todos'), [s.items]);
  const links = useMemo(() => quoteLinks(items), [items]);
  const collapse = useMemo(() => collapsedItems(items), [items]);
  const showChangedFiles = !s.running && items.at(-1)?.kind === 'foot';
  const quoted = useRef<{ range: Range; userKey: string }[]>([]);
  /** Rows the transcript actually shows, in order: collapsed history and the pending question are not rows. */
  const rows = useMemo(() => {
    const list: { item: Item; index: number }[] = [];
    items.forEach((item, index) => {
      if (isPendingAsk(item) || collapse.hidden.has(item.key)) return;
      list.push({ item, index });
    });
    return list;
  }, [items, collapse]);
  const rowByKey = useMemo(() => new Map(rows.map((row) => [row.item.key, row])), [rows]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  /** Index of the oldest mounted row; rows before it are not in the DOM yet. */
  const firstShown = useRef(0);
  const windowDecided = useRef(false);
  /** A very long conversation unmounts rows that leave the viewport plus a measurement buffer. */
  const windowing = useRef(false);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const initialRange = useRef<{ start: number; end: number } | null>(null);
  // Re-render (and re-lay-out the spacers) when a measured row changed height.
  const [heightEpoch, bumpHeights] = useReducer((n: number) => n + 1, 0);
  const rangeFrame = useRef(0);
  /** The first row in view when a chunk was prepended, so the view can stay on it. */
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  /** A reopened conversation waiting for its anchor row to mount so it can be put back exactly. */
  const pendingAnchor = useRef<{ key: string; offset: number } | null>(null);
  /** Repaint after a chunk; also re-runs the quote marks once the rows they point at exist. */
  const [windowEpoch, bumpWindow] = useReducer((n: number) => n + 1, 0);
  const hasRows = rows.length > 0;

  /** Recompute which rows must be mounted for the current scroll position. */
  const updateRange = useCallback(() => {
    if (!windowing.current) return;
    const el = scroller.current;
    const list = rowsRef.current;
    if (!el || !list.length) return;
    const width = content.current?.clientWidth || el.clientWidth || 760;
    const heights = rowHeights(
      list.map((row) => row.item),
      width,
    );
    const offsets = rowOffsets(heights);
    const viewport = el.clientHeight || window.innerHeight || 800;
    const top = el.scrollTop;
    const next = visibleRange(offsets, heights, top, viewport);
    setRange((prev) => (prev && prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);
  const scheduleRangeUpdate = useCallback(() => {
    if (!windowing.current) return;
    if (rangeFrame.current) return;
    rangeFrame.current = requestAnimationFrame(() => {
      rangeFrame.current = 0;
      updateRange();
    });
  }, [updateRange]);
  useEffect(() => () => cancelAnimationFrame(rangeFrame.current), []);

  // The transcript is replayed after the session opens, so the mount render has no rows yet. Decide
  // the first window on the first render that does, before those rows are parsed.
  if (!windowDecided.current && hasRows) {
    windowDecided.current = true;
    const goal = savedScroll(sid);
    const chars = rows.reduce((n, row) => n + rowChars(row.item), 0);
    const heavy = rows.length > TRANSCRIPT_HYDRATE_AFTER || chars > TRANSCRIPT_HYDRATE_CHARS;
    // A middle reopen can be windowed when the spot names the row that was at the viewport's top:
    // the pixel offset alone is only meaningful once every row above has its real height.
    const anchorIndex = goal?.key ? rows.findIndex((row) => row.item.key === goal.key) : -1;
    const reopenAtRow = !!(goal && !goal.stick && anchorIndex >= 0);
    if (heavy && (goal?.stick || reopenAtRow || !goal)) {
      if (rows.length > TRANSCRIPT_WINDOW_AFTER) {
        windowing.current = true;
        initialRange.current = reopenAtRow
          ? { start: Math.max(0, anchorIndex - 2), end: Math.min(rows.length, anchorIndex + 20) }
          : { start: firstWindowStart(rows.map((row) => row.item)), end: rows.length };
      } else if (!reopenAtRow) {
        const start = firstWindowStart(rows.map((row) => row.item));
        if (start > 0) firstShown.current = start;
      }
    }
  }
  // A replay can shrink the list below a window decided for the previous length; never hide everything.
  const shownFrom = Math.min(firstShown.current, rows.length);
  const baseRange = range ?? initialRange.current;
  // Following the bottom always includes the tail; the cap keeps a burst of streamed rows from
  // mounting the whole conversation before the next range update.
  const activeRange = baseRange
    ? (() => {
        const end = stick.current ? rows.length : Math.min(baseRange.end, rows.length);
        const start = stick.current
          ? Math.max(Math.min(baseRange.start, end), Math.max(0, end - TRANSCRIPT_WINDOW_MAX_ROWS))
          : Math.min(baseRange.start, end);
        return { start, end };
      })()
    : null;
  const contentWidth = content.current?.clientWidth || 760;

  // Fill the history above the first window while the window is idle. Each slice is small enough to
  // stay under a frame budget, so typing, scrolling and the streaming answer never wait for it.
  useEffect(() => {
    if (firstShown.current === 0 || windowing.current) return;
    let cancelled = false;
    let handle: number | undefined;
    const schedule = () => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function')
        handle = window.requestIdleCallback(step, { timeout: HYDRATE_TIMEOUT_MS });
      else handle = window.setTimeout(step, 16);
    };
    const step = () => {
      if (cancelled || firstShown.current === 0) return;
      const el = scroller.current;
      if (el && !stick.current) {
        const row = firstVisibleRow(el);
        if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
      }
      firstShown.current = Math.max(0, firstShown.current - TRANSCRIPT_HYDRATE_CHUNK);
      bumpWindow();
      if (firstShown.current > 0) schedule();
    };
    schedule();
    return () => {
      cancelled = true;
      if (handle === undefined) return;
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [hasRows]);

  // Prepend rows; hold the row the reader is on still. (While following the bottom, the effect below
  // pins the view to the newest row instead.)
  useLayoutEffect(() => {
    const held = anchor.current;
    if (!held) return;
    anchor.current = null;
    const el = scroller.current;
    if (!el) return;
    el.scrollTop += held.row.getBoundingClientRect().top - held.top;
    rememberPosition(el);
  });

  // The exact text that was replied to stays faintly marked.
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root || !links.pins.size) return;
    const marked: { range: Range; userKey: string }[] = [];
    for (const [key, pins] of links.pins) {
      const el = root.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(key)}"]`);
      for (const pin of pins) {
        const range = el && findRange(el, pin.text);
        if (range) marked.push({ range, userKey: pin.userKey });
      }
    }
    quoted.current = marked;
    const unmark = markQuoted(marked.map((m) => m.range));
    return () => {
      quoted.current = [];
      unmark();
    };
  }, [links, s.items, windowEpoch, range, heightEpoch]);

  /** The reply that quoted the text under the pointer, if it is on a marked passage. */
  const replyAt = (x: number, y: number) => {
    const caret = document.caretRangeFromPoint?.(x, y);
    if (!caret) return undefined;
    return quoted.current.find(({ range }) => range.isPointInRange(caret.startContainer, caret.startOffset))?.userKey;
  };
  const onQuoteClick = (e: React.MouseEvent) => {
    if (!quoted.current.length || !window.getSelection()?.isCollapsed) return; // dragging a selection is not a click
    const userKey = replyAt(e.clientX, e.clientY);
    if (userKey) revealItem(userKey);
  };
  /**
   * A cached row is plain HTML, so its buttons and links have no React handlers: copy, file/path
   * links and conversation links are served here instead. Live rows keep their own handlers.
   */
  const copyTimers = useRef(new WeakMap<HTMLElement, number>());
  const onCachedClick = (event: React.MouseEvent): boolean => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest('[data-md-snapshot]')) return false;
    const copy = target.closest<HTMLElement>('[data-md-copy]');
    if (copy) {
      const code = copy.closest('[data-md-code]')?.querySelector('pre code')?.textContent ?? '';
      if (!code) return false;
      event.preventDefault();
      void copyText(code).then((ok) => {
        const label = copy.querySelector<HTMLElement>('[data-md-copy-label]');
        if (!ok || !label) return;
        const original = label.dataset.mdLabel ?? label.textContent ?? '';
        label.dataset.mdLabel = original;
        label.textContent = t('md.copied');
        window.clearTimeout(copyTimers.current.get(copy));
        copyTimers.current.set(
          copy,
          window.setTimeout(() => void (label.textContent = original), 1200),
        );
      });
      return true;
    }
    const file = target.closest<HTMLElement>('[data-md-file]');
    if (file?.dataset.mdFile) {
      event.preventDefault();
      const ref = file.dataset.mdFile;
      const at = ref.lastIndexOf(':');
      void openFileRef(ref.slice(0, at), Number(ref.slice(at + 1)));
      return true;
    }
    const path = target.closest<HTMLElement>('[data-md-path]');
    if (path?.dataset.mdPath) {
      event.preventDefault();
      void openLocalPath(path.dataset.mdPath, event.ctrlKey || event.metaKey ? 'with' : 'folder');
      return true;
    }
    const link = target.closest<HTMLAnchorElement>('a[href]');
    const url = link && workspaceHttpUrl(link.getAttribute('href') ?? '');
    if (url) {
      event.preventDefault();
      void openConversationLink(url, sid, event.ctrlKey || event.metaKey).catch(() =>
        toast.error(t('md.openLinkFailed')),
      );
      return true;
    }
    return false;
  };
  const hovering = useRef(false);
  const onQuoteHover = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!quoted.current.length) return;
    const on = !!replyAt(e.clientX, e.clientY);
    if (on !== hovering.current) {
      hovering.current = on;
      e.currentTarget.style.cursor = on ? 'pointer' : '';
    }
  };

  /** Where the view is: the pixel offset plus the row at its top, which a windowed reopen can recover. */
  const spotAt = useCallback((el: HTMLElement): ScrollSpot => {
    const elTop = el.getBoundingClientRect().top;
    const row = firstVisibleRow(el);
    const rect = row?.getBoundingClientRect();
    // Only a row that actually covers the viewport's top edge anchors the spot. Right after a jump
    // the mounted window can still be stale, and a row far below the viewport would save a bogus key.
    const anchored = !!row?.dataset.itemKey && !!rect && rect.top <= elTop + 1 && rect.bottom > elTop + 1;
    return {
      top: el.scrollTop,
      stick: stick.current,
      ...(anchored ? { key: row!.dataset.itemKey, offset: rect!.top - elTop } : {}),
    };
  }, []);

  const endRestore = () => {
    const el = scroller.current;
    if (!restoring.current || !el) return;
    restoring.current = null;
    const follow = gapToBottom(el) < FOLLOW_PX;
    stick.current = follow;
    setAtBottom(follow || nearBottom(el));
    if (!pendingAnchor.current) rememberScroll(sid, { ...spotAt(el), stick: follow });
  };

  const rememberPosition = (el: HTMLElement) => {
    last.current = { top: el.scrollTop, height: el.scrollHeight };
  };

  const scrollToBottom = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    rememberPosition(el);
  };

  // Opening a session returns to where it was left, unless it was at the bottom (or moved on
  // while it was closed, in which case openSession dropped the remembered spot).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const goal = savedScroll(sid) ?? { top: 0, stick: true };
    restoring.current = goal;
    if (!goal.stick && goal.key) {
      // Wait for the anchor row to mount: rows above only have estimates, so the saved pixel
      // offset is not where it was until this row is laid out exactly.
      pendingAnchor.current = { key: goal.key, offset: goal.offset ?? 0 };
      el.scrollTop = 0;
      stick.current = false;
    } else {
      el.scrollTop = goal.stick ? el.scrollHeight : goal.top;
      // A spot at the very bottom counts as "following", exactly like a real scroll would.
      stick.current = goal.stick || gapToBottom(el) < FOLLOW_PX;
    }
    setAtBottom(stick.current || nearBottom(el));
    rememberPosition(el);
    handledScrollRequest.current = s.scrollRequest;
    const timer = window.setTimeout(endRestore, RESTORE_MS);
    return () => {
      window.clearTimeout(timer);
      restoring.current = null;
    };
  }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Content that grows or reflows after it was laid out (markdown, images, a resized panel) must not
  // strand the view at the top: keep the restored spot, or the bottom while following.
  useEffect(() => {
    const el = scroller.current;
    const body = content.current;
    if (!el || !body) return;
    const observer = new ResizeObserver(() => {
      const goal = restoring.current;
      if (goal?.stick) el.scrollTop = el.scrollHeight;
      else if (goal?.key) {
        const node = body.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(goal.key)}"]`);
        if (node)
          el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - (goal.offset ?? 0);
      } else if (goal) el.scrollTop = goal.top;
      else if (stick.current && !jumping.current) scrollToBottom(el);
      rememberPosition(el);
      scheduleRangeUpdate();
    });
    observer.observe(el);
    observer.observe(body);
    return () => observer.disconnect();
  }, [scheduleRangeUpdate]);

  // Sending a message returns to the bottom, wherever the view was left. The request is kept on
  // the session instead of inferred from the last item: a fast response can append an assistant
  // item before React renders the optimistic user item.
  useLayoutEffect(() => {
    const request = s.scrollRequest;
    if (!request || request === handledScrollRequest.current) return;
    handledScrollRequest.current = request;
    endRestore();
    stick.current = true;
    setAtBottom(true);
    const el = scroller.current;
    if (el) {
      scrollToBottom(el);
      rememberScroll(sid, { top: el.scrollTop, stick: true });
    }
  }, [s.scrollRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow along while the conversation grows, as long as the user is near the bottom.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) scrollToBottom(el);
  });

  // Measure the mounted rows. A row that grew above the viewport must not push the reader down, so
  // its height delta is added to the scroll offset; rows mounted in the buffer below are measured
  // before they become visible.
  useLayoutEffect(() => {
    if (!windowing.current) return;
    const el = scroller.current;
    const body = content.current;
    if (!el || !body) return;
    const width = body.clientWidth || 760;
    const viewTop = el.getBoundingClientRect().top;
    let changed = false;
    for (const node of body.querySelectorAll<HTMLElement>('[data-item-key]')) {
      const row = rowByKey.get(node.dataset.itemKey ?? '');
      if (!row) continue;
      const measured = node.getBoundingClientRect().height;
      const previous = rowHeight(row.item, width);
      if (Math.abs(measured - previous) < 0.5) continue;
      rememberRowHeight(row.item, width, measured);
      changed = true;
      if (node.getBoundingClientRect().top < viewTop) el.scrollTop += measured - previous;
    }
    if (changed) bumpHeights();
    // The window is current after this commit: remember the row at the viewport's top edge, not the
    // stale one a jump may have left behind.
    if (!restoring.current && !jumping.current) {
      const spot = spotAt(el);
      rememberScroll(sid, spot);
    }
    scheduleRangeUpdate();
  }, [rows, rowByKey, range, heightEpoch, scheduleRangeUpdate, sid, spotAt]);

  // Put a windowed middle reopen back on its row, not on an estimated pixel offset.
  useLayoutEffect(() => {
    const pending = pendingAnchor.current;
    if (!pending) return;
    const el = scroller.current;
    const body = content.current;
    if (!el || !body) return;
    const node = body.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(pending.key)}"]`);
    if (!node) {
      // The row was edited or compacted away: fall back to the saved pixel offset.
      if (rowByKey.has(pending.key)) return;
      pendingAnchor.current = null;
      el.scrollTop = Math.min(restoring.current?.top ?? 0, el.scrollHeight);
      scheduleRangeUpdate();
      return;
    }
    pendingAnchor.current = null;
    el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - pending.offset;
    rememberPosition(el);
    rememberScroll(sid, { ...spotAt(el), stick: false });
    scheduleRangeUpdate();
  }, [rows, rowByKey, range, heightEpoch, sid, spotAt, scheduleRangeUpdate]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    // The window follows the real offset even while a restore or a smooth jump is in flight.
    scheduleRangeUpdate();
    const movedUp = el.scrollTop < last.current.top && el.scrollHeight >= last.current.height;
    const userScroll = hasUserScrollIntent(el);
    const gap = gapToBottom(el);
    last.current = { top: el.scrollTop, height: el.scrollHeight };
    if (jumping.current || restoring.current) return;
    // Going up lets go of the bottom at once; only coming back down to it follows again.
    if (movedUp && userScroll) stick.current = false;
    else if (gap < FOLLOW_PX) stick.current = true;
    else if (stick.current && !userScroll) scrollToBottom(el);
    const showLatest = stick.current || nearBottom(el);
    setAtBottom((was) => (was === showLatest ? was : showLatest));
    rememberScroll(sid, spotAt(el));
  };

  const onWheel = (e: React.WheelEvent) => {
    endRestore();
    const el = e.currentTarget;
    if (e.deltaY < 0 && el.scrollHeight > el.clientHeight) stick.current = false; // before the next chunk of text can scroll the view back down
  };

  const jumpToLatest = () => {
    const el = scroller.current;
    if (!el) return;
    jumping.current = true;
    stick.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    // The animation is short: a scroll event in the middle of it must not undo the intent.
    window.setTimeout(() => {
      jumping.current = false;
      rememberScroll(sid, { top: el.scrollTop, stick: true });
    }, 400);
  };

  return (
    <div ref={frame} className="relative min-h-0 flex-1">
      <SelectionMenu sid={sid} scope={frame} />
      {/* A scroll surface: wheel, scroll and pointer events are not keyboard controls. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        ref={scroller}
        onScroll={onScroll}
        onWheel={onWheel}
        onPointerDown={endRestore}
        onTouchStart={endRestore}
        onClick={(event) => {
          if (!onCachedClick(event)) onQuoteClick(event);
        }}
        onMouseMove={onQuoteHover}
        className="h-full overflow-y-auto"
        data-transcript-windowed={windowing.current ? '' : undefined}
        style={windowing.current ? { overflowAnchor: 'none' } : undefined}
      >
        <div ref={content} className="mx-auto flex w-full max-w-[786px] flex-col gap-4 px-6 pt-6 pb-4">
          {rows.map((row, i) => {
            if (!windowing.current && i < shownFrom) return null;
            const mounted = !windowing.current || !activeRange || (i >= activeRange.start && i < activeRange.end);
            if (!mounted)
              return (
                <div
                  key={row.item.key}
                  data-row-spacer=""
                  aria-hidden
                  style={{ height: rowHeight(row.item, contentWidth) }}
                />
              );
            return (
              <div key={row.item.key} data-item-key={row.item.key} className="transcript-item">
                {renderItem(
                  s.meta.id,
                  row.item,
                  items,
                  row.index,
                  view,
                  links.targets.get(row.item.key),
                  collapse.before,
                )}
                <QuotePins pins={links.pins.get(row.item.key)} />
              </div>
            );
          })}
          {s.queuedPeers.map((peer, i) => (
            <PeerMessageCard
              key={`${peer.fromId}:${i}`}
              sessionId={peer.fromId}
              title={peer.fromTitle}
              text={peer.text}
              queued
            />
          ))}
          {showChangedFiles && <ChangedFiles s={s} />}
          {showChangedFiles && <Deliverables s={s} />}
          {s.setup && <SetupCard steps={s.setup} />}
          <StatusLine s={s} />
        </div>
      </div>
      {!atBottom && (
        <button
          type="button"
          onClick={jumpToLatest}
          title={t('transcript.jump')}
          aria-label={t('transcript.jump')}
          className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-md backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronDownIcon className="size-3.5" />
          Latest
        </button>
      )}
    </div>
  );
}
