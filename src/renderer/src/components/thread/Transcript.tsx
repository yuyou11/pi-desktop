import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ScrollArea as ScrollAreaPrimitive } from 'radix-ui';
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, FilePenIcon, FilePlus2Icon, PinIcon } from 'lucide-react';
import { changedFileSummaries } from '@/lib/changed-files';
import {
  findRange,
  flashQuoteRange,
  flashTranscriptItem,
  markQuoted,
  quoteLinks,
  registerRevealHandler,
  revealItem,
  type RevealAlign,
  type QuoteLinks,
  type QuotePin,
} from '@/lib/quote-links';
import { prefersReducedMotion } from '@/lib/motion';
import { foldWorkItems, type WorkFoldCache } from '@/lib/work-fold';
import type { SetupStep } from '@shared/protocol';
import { fmtDur, fmtTok } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { PET_PERCH } from '@/components/composer/Clawd';
import { runningTasks } from '@/lib/agent-tasks';
import { openConversationLink, openDiffRef, openFileRef, openLocalPath, togglePanel } from '@/store/actions';
import { copyText } from '@/components/common/Copy';
import { workspaceHttpUrl } from '@shared/workspace-web';
import { toast } from 'sonner';
import { useApp } from '@/store/app';
import { hasUserScrollIntent, markUserScrollIntent } from '@/lib/scrollbars';
import { collapsedItems } from '@/store/transcript';
import {
  TRANSCRIPT_ROW_GAP_PX,
  TRANSCRIPT_TOP_PADDING_PX,
  TRANSCRIPT_WINDOW_AFTER,
  rowKey,
  rowOffsets,
  rowHeight,
  rememberRowHeight,
  visibleRange,
} from '@/lib/transcript-window';
import { themeSignature } from '@/lib/markdown-snapshot';
import { rememberScroll, savedScroll, type ScrollSpot } from '@/store/scroll';
import type { Item, ItemOf, SessionView } from '@/store/types';
import {
  createTurnNavSelector,
  resolveTurnNavActiveKey,
  TURN_NAV_MIN_WIDTH_PX,
  type TurnNavQueryPosition,
} from '@/lib/turn-nav';
import { Deliverables } from './Deliverables';
import { SelectionMenu } from './SelectionMenu';
import { TurnNavigator } from './TurnNavigator';
import {
  AskCard,
  BashItem,
  CompactionItem,
  CompressionItem,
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
  WorkFoldItem,
} from './Items';
import { footCopyTexts } from './foot-copy';

/** Keep the inline summary compact while allowing the user to inspect every file in place. */
const MAX_INLINE_CHANGED_FILES = 5;

interface TranscriptRow {
  key: string;
  /** Index in the filtered item list this row renders. */
  index: number;
}

interface TranscriptFootInfo {
  prevText?: string;
  forkAt?: string;
}

/** The parts of the transcript that only change when its shape changes, not when live text grows. */
interface TranscriptStructure {
  rows: TranscriptRow[];
  rowByKey: Map<string, number>;
  /** Filtered item index → row index, or -1 for rows hidden by a compaction or pending question. */
  rowByItemIndex: number[];
  links: QuoteLinks;
  collapse: ReturnType<typeof collapsedItems>;
  feet: Map<string, TranscriptFootInfo>;
}

interface TranscriptLayout {
  structure: TranscriptStructure;
  width: number;
  theme: string;
  heights: number[];
  offsets: number[];
  /** First offset that may be stale after a measurement changed a row height. */
  offsetsFrom: number;
}

function buildStructure(items: Item[]): TranscriptStructure {
  const links = quoteLinks(items);
  const collapse = collapsedItems(items);
  const copyTexts = footCopyTexts(items);
  const rows: TranscriptRow[] = [];
  const rowByItemIndex: number[] = items.map(() => -1);
  const feet = new Map<string, TranscriptFootInfo>();
  let pendingFeet: string[] = [];
  items.forEach((item, index) => {
    if (item.kind === 'foot') {
      const prevText = copyTexts.get(item.key);
      feet.set(item.key, prevText ? { prevText } : {});
      pendingFeet.push(item.key);
    } else if (item.kind === 'user') {
      for (const key of pendingFeet) feet.get(key)!.forkAt = item.entryId;
      pendingFeet = [];
    }
    if (isPendingAsk(item) || collapse.hidden.has(item.key)) return;
    rowByItemIndex[index] = rows.length;
    rows.push({ key: item.key, index });
  });
  return {
    rows,
    rowByKey: new Map(rows.map((row, index) => [row.key, index])),
    rowByItemIndex,
    links,
    collapse,
    feet,
  };
}

/** Recompute only the offsets after a measured height changed. */
function ensureOffsets(layout: TranscriptLayout) {
  if (layout.offsetsFrom >= layout.heights.length) return;
  const from = layout.offsetsFrom;
  let top =
    from === 0
      ? TRANSCRIPT_TOP_PADDING_PX
      : layout.offsets[from - 1] + layout.heights[from - 1] + TRANSCRIPT_ROW_GAP_PX;
  for (let i = from; i < layout.heights.length; i += 1) {
    layout.offsets[i] = top;
    top += layout.heights[i] + TRANSCRIPT_ROW_GAP_PX;
  }
  layout.offsetsFrom = layout.heights.length;
}

/**
 * What differs between two item lists that matters to structure: a new/removed/reordered item,
 * a user message's text, a compaction's open state, or an ask being resolved. Text growth inside an
 * existing row is not structural.
 */
function structuralDiff(previous: Item[], items: Item[]) {
  if (previous.length !== items.length) return { structural: true, changed: [] as number[] };
  const changed: number[] = [];
  let structural = false;
  for (let i = 0; i < items.length; i += 1) {
    const before = previous[i];
    const after = items[i];
    if (before === after) continue;
    changed.push(i);
    if (before.kind !== after.kind || before.key !== after.key) {
      structural = true;
      continue;
    }
    if (
      before.kind === 'user' &&
      after.kind === 'user' &&
      (before.text !== after.text || before.entryId !== after.entryId)
    ) {
      structural = true;
    } else if (before.kind === 'compaction' && after.kind === 'compaction' && before.open !== after.open) {
      structural = true;
    } else if (before.kind === 'handoff' && after.kind === 'handoff' && before.open !== after.open) {
      structural = true;
    } else if (before.kind === 'ask' && after.kind === 'ask' && !!before.resolved !== !!after.resolved) {
      structural = true;
    }
  }
  return { structural, changed };
}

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
                'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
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
  view: string,
  quoted?: (string | null)[],
  before?: Map<string, number>,
  foot?: TranscriptFootInfo,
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
    case 'workFold':
      return <WorkFoldItem sid={sid} item={item} view={view} />;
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
    case 'compression':
      return <CompressionItem sid={sid} item={item} />;
    case 'handoff':
      return <HandoffItem sid={sid} item={item} before={before?.get(item.key) ?? 0} />;
    case 'peerSend':
      return <PeerSendItem item={item} />;
    case 'taskEvent':
      return <TaskEventItem item={item} />;
    case 'prEvent':
      return <PrEventItem sid={sid} item={item} />;
    case 'foot':
      return <FootItem sid={sid} item={item} prevText={foot?.prevText} forkAt={foot?.forkAt} />;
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
  const elapsed = Date.now() - s.t0;
  if (s.setup) return null; // the start-up card says what is happening
  if (!s.running && !s.compacting) return s.items.length ? <span className="spark opacity-60" /> : null;
  return (
    <div className="flex min-w-0 items-center gap-2 overflow-hidden text-sm whitespace-nowrap text-muted-foreground">
      <span className="spark spin shrink-0" />
      {s.running && (
        <span className="shrink-0">{t('transcript.tokens', { dur: fmtDur(elapsed), tokens: fmtTok(s.tokens) })}</span>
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

/** Background tasks that outlive the turn: a capsule docked above the composer, outside the scroll surface. */
export function TaskDock({ sid }: { sid: string }) {
  const t = useT();
  const tasks = useApp((st) => {
    const s = st.sessions[sid];
    return s ? runningTasks(s).length : 0;
  });
  if (!tasks) return null;
  return (
    <div className="mx-auto w-full max-w-[786px] shrink-0 px-6 pb-2">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="spark opacity-60" />
        <button
          type="button"
          className="rounded-md bg-info/15 px-1.5 py-0.5 text-info hover:bg-info/25"
          title={t('transcript.showTasks')}
          onClick={() => togglePanel(sid, 'tasks', true)}
        >
          {t(tasks > 1 ? 'transcript.runningTasks' : 'transcript.runningTask', { n: tasks })}
        </button>
      </div>
    </div>
  );
}

/** The question the agent is waiting on, docked right above the composer so it stays in view while the transcript scrolls. */
export function AskDock(props: { sid: string; item: ItemOf<'ask'> } | { s: SessionView }) {
  let sid: string;
  let item: ItemOf<'ask'> | undefined;
  if ('s' in props) {
    sid = props.s.meta.id;
    if (!props.s.waiting) return null;
    item = props.s.items.find((i): i is ItemOf<'ask'> => i.kind === 'ask' && !i.resolved && !!i.requestId);
  } else {
    sid = props.sid;
    item = props.item;
  }
  if (!item) return null;
  return (
    <div
      {...PET_PERCH}
      data-shortcut-request={item.key}
      className="mx-auto max-h-[65%] w-full max-w-[786px] shrink-0 overflow-y-auto px-6 pb-2"
    >
      <AskCard key={item.key} sid={sid} item={item} />
    </div>
  );
}

/** How close to the bottom the "Latest" button stays hidden. */
const STICK_PX = 160;
/** How close to the bottom counts as "following the answer": scrolling up even a little lets go, so streaming text never pulls the view back. */
const FOLLOW_PX = 24;

const gapToBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
const nearBottom = (el: HTMLElement) => gapToBottom(el) < STICK_PX;

/** The assistant text currently streaming, if any. */
function liveAnswerKey(items: Item[]): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'text' && item.live) return item.key;
  }
  return null;
}

/** How long a reopened conversation keeps pulling itself back to where it was while its content settles. */
const RESTORE_MS = 1500;
/** A programmatic scroll that never reports its end still releases the follow state after this long. */
const SCROLL_JUMP_FALLBACK_MS = 1500;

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
/** Rows mounted around a jumped-to or reopened row so it has context on either side. */
const REVEAL_WINDOW_BEFORE = 2;
const REVEAL_WINDOW_AFTER = 20;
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

/** A mounted row by item key; jsdom has no CSS.escape, so fall back to the small mounted list. */
function rowElement(root: ParentNode, key: string): HTMLElement | null {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    return root.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(key)}"]`);
  for (const node of root.querySelectorAll<HTMLElement>('[data-item-key]'))
    if (node.dataset.itemKey === key) return node;
  return null;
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
  /** The live answer whose top already reached the viewport top and stopped the automatic follow. */
  const stoppedAnswer = useRef<string | null>(null);
  /** Where a reopened conversation is being put back to; content (markdown, images) keeps growing for a moment, so it is re-applied until the user scrolls or the time is up. */
  const restoring = useRef<ScrollSpot | null>(null);
  /** A smooth jump is in flight: scroll events from the animation are not the user's. */
  const jumping = useRef(false);
  /** Tears down the scrollend listener and fallback timer of the jump in flight. */
  const jumpCleanup = useRef<(() => void) | undefined>(undefined);
  /** Whether the jump should keep following new content once it lands (the Latest button does). */
  const jumpFollows = useRef(false);
  /** Last seen scroll offset and content height, to tell the user scrolling up from the content shrinking under the view. */
  const last = useRef({ top: 0, height: 0 });
  const handledScrollRequest = useRef<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const sid = s.meta.id;
  const workFoldCache = useRef<WorkFoldCache>(new Map());
  // The composer owns the live checklist. Historical updates are not transcript rows.
  const items = useMemo(
    () =>
      foldWorkItems(
        s.items.filter((item) => item.kind !== 'todos'),
        view !== 'normal',
        workFoldCache.current,
      ),
    [s.items, view],
  );
  const showChangedFiles = !s.running && items.at(-1)?.kind === 'foot';
  const quoted = useRef<{ range: Range; userKey: string }[]>([]);

  // Build the row/link/quote structure only when the list's shape changes. A streaming reply
  // replaces its live text item every frame, but that is not a structural change.
  const shapeRef = useRef<{ items: Item[]; epoch: number; structure: TranscriptStructure } | null>(null);
  if (!shapeRef.current) shapeRef.current = { items: [], epoch: 0, structure: buildStructure([]) };
  const { structural, changed } = structuralDiff(shapeRef.current.items, items);
  if (structural) {
    shapeRef.current.structure = buildStructure(items);
    shapeRef.current.epoch += 1;
  }
  shapeRef.current.items = items;
  const structure = shapeRef.current.structure;
  const { rows, rowByKey, links, collapse, feet } = structure;
  const structureRef = useRef(structure);
  structureRef.current = structure;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // The query rail beside the transcript, derived from the same visible rows the transcript renders.
  const selectTurnNavItems = useRef(createTurnNavSelector()).current;
  const turnNavItems = selectTurnNavItems(items, rowByKey, s.running, {
    assistantEmpty: t('transcript.turnNav.emptyAssistant'),
    assistantRunning: t('transcript.turnNav.runningAssistant'),
    userFallback: t('transcript.turnNav.userFallback'),
  });
  const turnNavKeys = useMemo(() => new Set(turnNavItems.map((item) => item.key)), [turnNavItems]);
  const turnNavKeysRef = useRef(turnNavKeys);
  turnNavKeysRef.current = turnNavKeys;
  const [activeTurnKey, setActiveTurnKey] = useState<string | undefined>(undefined);
  const turnNavWide = useRef(false);
  const turnNavSyncFrame = useRef(0);

  /** Index of the oldest mounted row; rows before it are not in the DOM yet. */
  const firstShown = useRef(0);
  const windowDecided = useRef(false);
  /** A very long conversation unmounts rows that leave the viewport plus a measurement buffer. */
  const windowing = useRef(false);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const initialRange = useRef<{ start: number; end: number } | null>(null);
  const layoutRef = useRef<TranscriptLayout | null>(null);
  /** The last height measurement applied for a row: its item identity and keyed height basis. */
  const measuredRef = useRef(new Map<string, { item: Item; base: string }>());
  /** Mounted rows whose content or width/theme changed since their last measurement. */
  const pendingMeasure = useRef(new Map<string, { item: Item; base: string }>());
  const measureFrame = useRef(0);
  const remeasureFrame = useRef(0);
  const rangeFrame = useRef(0);
  /** The first row in view when a chunk was prepended, so the view can stay on it. */
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  /** A reopened conversation waiting for its anchor row to mount so it can be put back exactly. */
  const pendingAnchor = useRef<{ key: string; offset: number } | null>(null);
  /** A row revealItem asked for, waiting for the window/hydration change that mounts it. */
  const pendingReveal = useRef<{ key: string; quote?: string; align?: RevealAlign } | null>(null);
  /** The offset a follow scroll set, so its own scroll event is not mistaken for the user returning. */
  const autoScrollTop = useRef<number | null>(null);
  /** Repaint after a chunk; also re-runs the quote marks once the rows they point at exist. */
  const [windowEpoch, bumpWindow] = useReducer((n: number) => n + 1, 0);
  // A width change invalidates the cached row layout; repaint so spacers use the new measurements.
  const [, bumpBounds] = useReducer((n: number) => n + 1, 0);
  const hasRows = rows.length > 0;

  /** Recompute which rows must be mounted for the current scroll position. */
  const updateRange = useCallback(() => {
    if (!windowing.current || jumping.current) return;
    const el = scroller.current;
    const layout = layoutRef.current;
    if (!el || !layout || !layout.heights.length) return;
    ensureOffsets(layout);
    const viewport = el.clientHeight || window.innerHeight || 800;
    const next = visibleRange(layout.offsets, layout.heights, el.scrollTop, viewport);
    setRange((prev) => (prev && prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);
  const scheduleRangeUpdate = useCallback(() => {
    if (!windowing.current || jumping.current) return;
    if (rangeFrame.current) return;
    rangeFrame.current = requestAnimationFrame(() => {
      rangeFrame.current = 0;
      updateRange();
    });
  }, [updateRange]);
  useEffect(() => () => cancelAnimationFrame(rangeFrame.current), []);

  /** Highlight the query whose turn covers the top of the viewport. */
  const syncTurnNavActive = useCallback(() => {
    const el = scroller.current;
    if (!el || !turnNavWide.current) return;
    const keys = turnNavKeysRef.current;
    if (keys.size < 2) {
      setActiveTurnKey((previous) => (previous === undefined ? previous : undefined));
      return;
    }
    const viewportRect = el.getBoundingClientRect();
    const positions: TurnNavQueryPosition[] = [];
    const layout = layoutRef.current;
    const structure = structureRef.current;
    if (windowing.current && layout && layout.structure === structure) {
      // Windowed rows outside the viewport are unmounted: use the layout's full row geometry,
      // not just the rows that happen to be in the DOM, or the active turn disappears.
      ensureOffsets(layout);
      structure.rows.forEach((row, index) => {
        if (!keys.has(row.key)) return;
        const start = layout.offsets[index];
        positions.push({ key: row.key, start, end: start + layout.heights[index] });
      });
    } else {
      for (const row of el.querySelectorAll<HTMLElement>('[data-item-key]')) {
        const key = row.dataset.itemKey;
        if (!key || !keys.has(key)) continue;
        const rect = row.getBoundingClientRect();
        const start = el.scrollTop + rect.top - viewportRect.top;
        positions.push({ key, start, end: start + rect.height });
      }
    }
    const next = resolveTurnNavActiveKey({
      positions,
      scrollOffsetPx: el.scrollTop,
      viewportHeightPx: el.clientHeight,
    });
    setActiveTurnKey((previous) => (previous === next ? previous : next));
  }, []);
  const scheduleTurnNavSync = useCallback(() => {
    if (turnNavSyncFrame.current) return;
    turnNavSyncFrame.current = requestAnimationFrame(() => {
      turnNavSyncFrame.current = 0;
      syncTurnNavActive();
    });
  }, [syncTurnNavActive]);
  useEffect(() => () => cancelAnimationFrame(turnNavSyncFrame.current), []);

  // Local DOM changes (an expanded thought list, a loaded image or diagram, quote pins) change a
  // measured row's height without changing its item. Re-measure mounted rows from the layout, not
  // from the cached row identity, so the spacers keep matching the real content.
  const remeasureMountedRows = useCallback(() => {
    const el = scroller.current;
    const body = content.current;
    const layout = layoutRef.current;
    const structure = structureRef.current;
    if (!el || !body || !layout || layout.structure !== structure || !windowing.current) return;
    const viewTop = el.getBoundingClientRect().top;
    const pinBottom = stick.current && !jumping.current;
    let changed = false;
    for (const node of body.querySelectorAll<HTMLElement>('[data-item-key]')) {
      const key = node.dataset.itemKey;
      if (!key) continue;
      const rowIndex = structure.rowByKey.get(key);
      if (rowIndex === undefined) continue;
      const row = structure.rows[rowIndex];
      const item = itemsRef.current[row.index];
      if (!item || (item.kind === 'text' && item.live)) continue;
      const rect = node.getBoundingClientRect();
      const measured = rect.height;
      const previous = layout.heights[rowIndex];
      if (previous === undefined || Math.abs(measured - previous) < 0.5) continue;
      layout.heights[rowIndex] = measured;
      layout.offsetsFrom = Math.min(layout.offsetsFrom, rowIndex + 1);
      measuredRef.current.set(key, { item, base: rowKey(item, layout.width, layout.theme) });
      rememberRowHeight(item, layout.width, measured, layout.theme);
      changed = true;
      if (!pinBottom && !restoring.current && !jumping.current && rect.bottom <= viewTop)
        el.scrollTop += measured - previous;
    }
    if (changed) {
      ensureOffsets(layout);
      scheduleRangeUpdate();
      scheduleTurnNavSync();
    }
  }, [scheduleRangeUpdate, scheduleTurnNavSync]);
  const scheduleRemeasure = useCallback(() => {
    if (!windowing.current || remeasureFrame.current) return;
    remeasureFrame.current = requestAnimationFrame(() => {
      remeasureFrame.current = 0;
      remeasureMountedRows();
    });
  }, [remeasureMountedRows]);
  useEffect(() => () => cancelAnimationFrame(remeasureFrame.current), []);

  // The rail is hidden by CSS below TURN_NAV_MIN_WIDTH_PX; skip its geometry reads while hidden.
  useLayoutEffect(() => {
    const container = frame.current;
    if (!container) return;
    const checkWidth = () => {
      const wide = container.clientWidth >= TURN_NAV_MIN_WIDTH_PX;
      if (wide === turnNavWide.current) return;
      turnNavWide.current = wide;
      if (wide) scheduleTurnNavSync();
    };
    checkWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(checkWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [scheduleTurnNavSync]);

  useEffect(() => {
    setActiveTurnKey(undefined);
    scheduleTurnNavSync();
  }, [sid, scheduleTurnNavSync]);

  // The transcript is replayed after the session opens, so the mount render has no rows yet. Decide
  // the first window on the first render that does, before those rows are parsed.
  if (!windowDecided.current && hasRows) {
    windowDecided.current = true;
    const goal = savedScroll(sid);
    const chars = rows.reduce((n, row) => n + rowChars(items[row.index]), 0);
    const heavy = rows.length > TRANSCRIPT_HYDRATE_AFTER || chars > TRANSCRIPT_HYDRATE_CHARS;
    // A middle reopen can be windowed when the spot names the row that was at the viewport's top:
    // the pixel offset alone is only meaningful once every row above has its real height.
    const anchorIndex = goal?.key ? (rowByKey.get(goal.key) ?? -1) : -1;
    const reopenAtRow = !!(goal && !goal.stick && anchorIndex >= 0);
    if (heavy && (goal?.stick || reopenAtRow || !goal)) {
      if (rows.length > TRANSCRIPT_WINDOW_AFTER) {
        windowing.current = true;
        initialRange.current = reopenAtRow
          ? {
              start: Math.max(0, anchorIndex - REVEAL_WINDOW_BEFORE),
              end: Math.min(rows.length, anchorIndex + REVEAL_WINDOW_AFTER),
            }
          : { start: firstWindowStart(rows.map((row) => items[row.index])), end: rows.length };
      } else if (!reopenAtRow) {
        const start = firstWindowStart(rows.map((row) => items[row.index]));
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
  const width = content.current?.clientWidth || 760;
  const theme = themeSignature();
  let layout = layoutRef.current;
  if (windowing.current) {
    if (!layout || layout.structure !== structure || layout.width !== width || layout.theme !== theme) {
      const heights = rows.map((row) => rowHeight(items[row.index], width, theme));
      layout = { structure, width, theme, heights, offsets: rowOffsets(heights), offsetsFrom: heights.length };
      layoutRef.current = layout;
    } else {
      // Only rows whose item changed need a new height estimate; the rest keep their cached entry.
      for (const index of changed) {
        const rowIndex = structure.rowByItemIndex[index];
        if (rowIndex === undefined || rowIndex < 0) continue;
        const nextHeight = rowHeight(items[index], width, theme);
        if (Math.abs(nextHeight - layout.heights[rowIndex]) < 0.5) continue;
        layout.heights[rowIndex] = nextHeight;
        layout.offsetsFrom = Math.min(layout.offsetsFrom, rowIndex + 1);
      }
    }
    if (layout) {
      const start = activeRange?.start ?? 0;
      const end = activeRange?.end ?? rows.length;
      for (let i = start; i < end; i += 1) {
        const row = rows[i];
        const item = items[row.index];
        const base = rowKey(item, width, theme);
        const recorded = measuredRef.current.get(row.key);
        if (!recorded || recorded.item !== item || recorded.base !== base)
          pendingMeasure.current.set(row.key, { item, base });
      }
    }
  }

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

  // A session that started short and grew past the window threshold promotes to windowing too.
  // Without this, a conversation created in this window stays fully mounted at every delta.
  useEffect(() => {
    if (windowing.current || !windowDecided.current) return;
    if (rows.length <= TRANSCRIPT_WINDOW_AFTER) return;
    const el = scroller.current;
    const body = content.current;
    if (!el || !body) return;
    const current = structureRef.current;
    const itemsNow = itemsRef.current;
    windowing.current = true;
    firstShown.current = 0;
    if (stick.current) {
      initialRange.current = { start: firstWindowStart(itemsNow), end: rows.length };
    } else {
      const elTop = el.getBoundingClientRect().top;
      let anchor: { key: string; offset: number } | null = null;
      for (const node of body.querySelectorAll<HTMLElement>('[data-item-key]')) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom <= elTop + 1) continue;
        const key = node.dataset.itemKey;
        const offset = rect.top - elTop;
        if (key && current.rowByKey.has(key) && offset <= TRANSCRIPT_TOP_PADDING_PX + TRANSCRIPT_ROW_GAP_PX + 1)
          anchor = { key, offset };
        break;
      }
      if (anchor) {
        const rowIndex = current.rowByKey.get(anchor.key)!;
        initialRange.current = {
          start: Math.max(0, rowIndex - REVEAL_WINDOW_BEFORE),
          end: Math.min(rows.length, rowIndex + REVEAL_WINDOW_AFTER),
        };
        pendingAnchor.current = anchor;
      } else {
        // No mounted row sits at the viewport's top: follow the newest rows instead.
        stick.current = true;
        initialRange.current = { start: firstWindowStart(itemsNow), end: rows.length };
      }
    }
    setRange(initialRange.current);
  }, [rows]);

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
    const pinsByKey = structure.links.pins;
    if (!root || !pinsByKey.size) return;
    const marked: { range: Range; userKey: string }[] = [];
    for (const [key, pins] of pinsByKey) {
      const el = rowElement(root, key);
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
  }, [structure, windowEpoch, range]);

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
    // Anchor the row at the viewport's top, or the next row when the top edge sits in the transcript's
    // padding or a row gap (scrollTop 0 is the common case). A row far below the viewport is not an
    // anchor: right after a jump the mounted window can still be stale.
    const offset = rect ? rect.top - elTop : 0;
    const anchored =
      !!row?.dataset.itemKey &&
      !!rect &&
      rect.bottom > elTop + 1 &&
      offset <= TRANSCRIPT_TOP_PADDING_PX + TRANSCRIPT_ROW_GAP_PX + 1;
    return {
      top: el.scrollTop,
      stick: stick.current,
      ...(anchored ? { key: row!.dataset.itemKey, offset } : {}),
    };
  }, []);

  /** End a programmatic scroll: follow again only when it actually landed at the bottom. */
  const finishJump = useCallback(() => {
    if (!jumping.current) return;
    jumping.current = false;
    jumpCleanup.current?.();
    jumpCleanup.current = undefined;
    const follows = jumpFollows.current;
    jumpFollows.current = false;
    const el = scroller.current;
    if (el) {
      const follow = follows || gapToBottom(el) < FOLLOW_PX;
      stick.current = follow;
      setAtBottom(follow || nearBottom(el));
      rememberScroll(sid, { ...spotAt(el), stick: follow });
    }
    scheduleRangeUpdate();
    scheduleTurnNavSync();
  }, [scheduleRangeUpdate, scheduleTurnNavSync, sid, spotAt]);

  /** The reader took over (wheel, touch, pointer) or a new jump replaced this one. */
  const cancelJump = useCallback(() => {
    if (!jumping.current) return;
    jumping.current = false;
    jumpFollows.current = false;
    pendingReveal.current = null;
    jumpCleanup.current?.();
    jumpCleanup.current = undefined;
    scheduleRangeUpdate();
  }, [scheduleRangeUpdate]);

  const startJump = useCallback((follow: boolean) => {
    jumpCleanup.current?.();
    jumpCleanup.current = undefined;
    jumpFollows.current = follow;
    pendingReveal.current = null;
    jumping.current = true;
  }, []);

  /** Release the jump when the smooth scroll ends; a fallback covers a scroll that never starts. */
  const waitForScrollEnd = useCallback(
    (el: HTMLElement) => {
      jumpCleanup.current?.();
      const done = () => finishJump();
      el.addEventListener('scrollend', done, { once: true });
      const timer = window.setTimeout(done, SCROLL_JUMP_FALLBACK_MS);
      jumpCleanup.current = () => {
        el.removeEventListener('scrollend', done);
        window.clearTimeout(timer);
      };
    },
    [finishJump],
  );

  /** Claim a reveal from outside the transcript, mounting a hidden row first when needed. */
  const startReveal = useCallback(
    (key: string, quote?: string, align?: RevealAlign) => {
      const list = structureRef.current.rows;
      const index = structureRef.current.rowByKey.get(key) ?? -1;
      if (index < 0) return false;
      stick.current = false;
      startJump(false);
      pendingReveal.current = { key, quote, align };
      if (windowing.current) {
        setRange((prev) => {
          const start = Math.max(0, index - REVEAL_WINDOW_BEFORE);
          const end = Math.min(list.length, index + REVEAL_WINDOW_AFTER);
          return prev && prev.start === start && prev.end === end ? prev : { start, end };
        });
      } else if (index < firstShown.current) {
        firstShown.current = index;
      }
      bumpWindow();
      return true;
    },
    [startJump],
  );

  useLayoutEffect(() => registerRevealHandler(startReveal), [startReveal]);

  // A reveal can name a row outside the mounted window or the hydrated prefix; once that render has
  // mounted it, scroll to the row (or its quoted passage), flash it, and let the window follow.
  useLayoutEffect(() => {
    const pending = pendingReveal.current;
    const el = scroller.current;
    if (!pending || !el) return;
    const node = [...(content.current?.querySelectorAll<HTMLElement>('[data-item-key]') ?? [])].find(
      (candidate) => candidate.dataset.itemKey === pending.key,
    );
    if (!node) return;
    pendingReveal.current = null;
    const passage = pending.quote ? findRange(node, pending.quote) : null;
    const smooth = !prefersReducedMotion();
    (passage?.startContainer.parentElement ?? node).scrollIntoView({
      block: pending.align ?? 'center',
      behavior: smooth ? 'smooth' : 'auto',
    });
    if (!passage || !flashQuoteRange(passage)) flashTranscriptItem(node);
    if (smooth) waitForScrollEnd(el);
    else finishJump();
  }, [range, windowEpoch, finishJump, waitForScrollEnd]);

  useEffect(
    () => () => {
      jumpCleanup.current?.();
      jumpCleanup.current = undefined;
      jumping.current = false;
      jumpFollows.current = false;
    },
    [],
  );

  // Rows mount/unmount with the window; once they are in the DOM, refresh which query is active.
  useLayoutEffect(() => {
    scheduleTurnNavSync();
  }, [range, windowEpoch, turnNavKeys, scheduleTurnNavSync]);

  const endRestore = () => {
    const el = scroller.current;
    if (!restoring.current || !el) return;
    restoring.current = null;
    const follow = gapToBottom(el) < FOLLOW_PX;
    stick.current = follow;
    setAtBottom(follow || nearBottom(el));
    if (!pendingAnchor.current) rememberScroll(sid, { ...spotAt(el), stick: follow });
  };

  const rememberPosition = useCallback((el: HTMLElement) => {
    last.current = { top: el.scrollTop, height: el.scrollHeight };
  }, []);

  const scrollToBottom = useCallback(
    (el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
      autoScrollTop.current = el.scrollTop;
      rememberPosition(el);
    },
    [rememberPosition],
  );

  // Follow the newest content, except that a streaming answer stops as soon as its top reaches the
  // viewport's top edge: past that point the reader starts at the answer's beginning instead of
  // being dragged down by every new chunk. Once the reader scrolls back to the bottom (or asks for
  // Latest), this answer is followed normally again.
  const followBottom = useCallback(
    (el: HTMLElement) => {
      const key = liveAnswerKey(itemsRef.current);
      if (key && stoppedAnswer.current !== key) {
        const body = content.current;
        const row = body && rowElement(body, key);
        if (row) {
          const answerTop = el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (answerTop <= el.scrollHeight - el.clientHeight) {
            stoppedAnswer.current = key;
            stick.current = false;
            el.scrollTop = answerTop;
            autoScrollTop.current = el.scrollTop;
            rememberPosition(el);
            setAtBottom(false);
            rememberScroll(sid, { ...spotAt(el), stick: false });
            return;
          }
        }
      }
      scrollToBottom(el);
    },
    [rememberPosition, scrollToBottom, sid, spotAt],
  );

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
      const current = layoutRef.current;
      if (current && current.width !== (body.clientWidth || 760)) bumpBounds();
      if (windowing.current) scheduleRemeasure();
      const goal = restoring.current;
      if (goal?.stick) el.scrollTop = el.scrollHeight;
      else if (goal?.key) {
        const node = rowElement(body, goal.key);
        if (node)
          el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - (goal.offset ?? 0);
      } else if (goal) el.scrollTop = goal.top;
      else if (stick.current && !jumping.current) followBottom(el);
      rememberPosition(el);
      scheduleRangeUpdate();
      scheduleTurnNavSync();
    });
    observer.observe(el);
    observer.observe(body);
    return () => observer.disconnect();
  }, [followBottom, rememberPosition, scheduleRangeUpdate, scheduleTurnNavSync, scheduleRemeasure]);

  // Sending a message returns to the bottom, wherever the view was left. The request is kept on
  // the session instead of inferred from the last item: a fast response can append an assistant
  // item before React renders the optimistic user item.
  useLayoutEffect(() => {
    const request = s.scrollRequest;
    if (!request || request === handledScrollRequest.current) return;
    handledScrollRequest.current = request;
    cancelJump();
    endRestore();
    stoppedAnswer.current = liveAnswerKey(itemsRef.current);
    stick.current = true;
    setAtBottom(true);
    const el = scroller.current;
    if (el) {
      scrollToBottom(el);
      rememberScroll(sid, { top: el.scrollTop, stick: true });
    }
  }, [s.scrollRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow along while the conversation grows, as long as the user is near the bottom and no
  // programmatic jump is still animating (setting scrollTop here would cancel a smooth scroll).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current && !jumping.current) followBottom(el);
  });

  // Measure only rows that are new or whose content/layout basis changed, batched to one frame.
  // A row that grew above the viewport must not push the reader down, so its height delta is added
  // to the scroll offset; rows mounted in the buffer below are measured before they become visible.
  useLayoutEffect(() => {
    if (!windowing.current || pendingMeasure.current.size === 0 || measureFrame.current) return;
    measureFrame.current = requestAnimationFrame(() => {
      measureFrame.current = 0;
      const el = scroller.current;
      const body = content.current;
      const currentLayout = layoutRef.current;
      const currentStructure = structureRef.current;
      const currentItems = itemsRef.current;
      const keys = [...pendingMeasure.current.keys()];
      pendingMeasure.current.clear();
      if (!el || !body || !currentLayout || !currentStructure) return;
      const viewTop = el.getBoundingClientRect().top;
      // While following the newest message the bottom is the anchor. A height correction for a row
      // above the viewport must not move the reader away from it; pin the bottom after measuring.
      const pinBottom = stick.current && !jumping.current;
      let heightChanged = false;
      for (const key of keys) {
        const rowIndex = currentStructure.rowByKey.get(key);
        if (rowIndex === undefined) continue;
        const row = currentStructure.rows[rowIndex];
        const item = currentItems[row.index];
        if (!item) continue;
        const node = rowElement(body, key);
        if (!node) continue;
        const base = rowKey(item, currentLayout.width, currentLayout.theme);
        const recorded = measuredRef.current.get(key);
        if (recorded && recorded.item === item && recorded.base === base) continue;
        const rect = node.getBoundingClientRect();
        const measured = rect.height;
        measuredRef.current.set(key, { item, base });
        const previous = currentLayout.heights[rowIndex];
        if (previous === undefined || Math.abs(measured - previous) < 0.5) continue;
        rememberRowHeight(item, currentLayout.width, measured, currentLayout.theme);
        currentLayout.heights[rowIndex] = measured;
        currentLayout.offsetsFrom = Math.min(currentLayout.offsetsFrom, rowIndex + 1);
        heightChanged = true;
        // Only a row entirely above the viewport shifts the content below it. A row pinned at the
        // top edge (a streaming answer) or straddling it grows in place: compensating there would
        // drag the view along with every new line instead of keeping the row's top steady.
        if (!pinBottom && !jumping.current && rect.bottom <= viewTop) el.scrollTop += measured - previous;
      }
      if (heightChanged) {
        if (pinBottom) scrollToBottom(el);
        // A measurement can move the scroll position under a reader who is not following the bottom.
        else if (!restoring.current && !jumping.current && !stick.current) rememberScroll(sid, spotAt(el));
        scheduleRangeUpdate();
        scheduleTurnNavSync();
      }
    });
  });
  useEffect(() => () => cancelAnimationFrame(measureFrame.current), []);

  // Put a windowed middle reopen back on its row, not on an estimated pixel offset.
  useLayoutEffect(() => {
    const pending = pendingAnchor.current;
    if (!pending) return;
    const el = scroller.current;
    const body = content.current;
    if (!el || !body) return;
    const node = rowElement(body, pending.key);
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
    scheduleTurnNavSync();
  }, [rows, rowByKey, range, sid, spotAt, rememberPosition, scheduleRangeUpdate, scheduleTurnNavSync]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    scheduleTurnNavSync();
    // A reveal pins its target's window until the jump ends; otherwise follow the real offset.
    if (!jumping.current) scheduleRangeUpdate();
    const movedUp = el.scrollTop < last.current.top && el.scrollHeight >= last.current.height;
    // A follow scroll sets scrollTop itself; while the pointer is held (selecting text in a
    // streaming answer) `hasUserScrollIntent` is true for every scroll, including that one.
    let programmatic = false;
    if (autoScrollTop.current !== null) {
      programmatic = Math.abs(el.scrollTop - autoScrollTop.current) < 1;
      autoScrollTop.current = null;
    }
    const userScroll = !programmatic && hasUserScrollIntent(el);
    const gap = gapToBottom(el);
    const currentAnswer = liveAnswerKey(itemsRef.current);
    const stoppedAtTop = !userScroll && stoppedAnswer.current !== null && stoppedAnswer.current === currentAnswer;
    last.current = { top: el.scrollTop, height: el.scrollHeight };
    if (jumping.current || restoring.current) return;
    // Going up lets go of the bottom at once; only coming back down to it follows again.
    if (movedUp && userScroll) stick.current = false;
    else if (gap < FOLLOW_PX && !stoppedAtTop) {
      stick.current = true;
      // The reader came back to the newest message: follow this streaming answer to the end rather
      // than pinning its top later, even when it had grown while the reader was away.
      if (userScroll && currentAnswer) stoppedAnswer.current = currentAnswer;
    } else if (stick.current && !userScroll) followBottom(el);
    const showLatest = stick.current || (!stoppedAtTop && nearBottom(el));
    setAtBottom((was) => (was === showLatest ? was : showLatest));
    rememberScroll(sid, spotAt(el));
  };

  const onWheel = (e: React.WheelEvent) => {
    cancelJump();
    endRestore();
    const el = scroller.current;
    if (!el) return;
    // The overlay scrollbar is a sibling of the viewport, so a wheel over it does not pass through
    // the viewport's own wheel handler. Mark the viewport explicitly or its follow state snaps back.
    markUserScrollIntent(el);
    if (e.deltaY < 0 && el.scrollHeight > el.clientHeight) stick.current = false; // before the next chunk of text can scroll the view back down
  };

  const jumpToLatest = () => {
    const el = scroller.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      cancelJump();
      stoppedAnswer.current = liveAnswerKey(itemsRef.current);
      stick.current = true;
      setAtBottom(true);
      scrollToBottom(el);
      rememberScroll(sid, { top: el.scrollTop, stick: true });
      return;
    }
    startJump(true);
    stoppedAnswer.current = liveAnswerKey(itemsRef.current);
    stick.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    waitForScrollEnd(el);
  };

  const jumpToTurn = useCallback((key: string) => {
    setActiveTurnKey(key);
    revealItem(key, undefined, 'start');
  }, []);

  return (
    <div ref={frame} className="@container/conversation relative min-h-0 flex-1">
      <SelectionMenu sid={sid} scope={frame} />
      <TurnNavigator items={turnNavItems} activeKey={activeTurnKey} onJump={jumpToTurn} />
      {/* A scroll surface: wheel, scroll and pointer events are not keyboard controls. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      {/* Native thumb dragging re-derives its position from the current total scroll height on
          every move. Even with the model idle, this long transcript's windowed rows mount and
          settle while the reader drags, so that height changes and the native thumb slips behind
          the pointer. This overlay maps the absolute pointer position to an offset on every move. */}
      <ScrollAreaPrimitive.Root type="always" className="transcript-scrollarea h-full" onWheel={onWheel}>
        <ScrollAreaPrimitive.Viewport
          ref={scroller}
          onScroll={onScroll}
          onPointerDown={() => {
            cancelJump();
            endRestore();
          }}
          onTouchStart={() => {
            cancelJump();
            endRestore();
          }}
          onClick={(event) => {
            if (!onCachedClick(event)) onQuoteClick(event);
          }}
          onMouseMove={onQuoteHover}
          className="transcript-scroller h-full overflow-y-auto"
          data-transcript-windowed={windowing.current ? '' : undefined}
          style={windowing.current ? { overflowAnchor: 'none' } : undefined}
        >
          <div
            ref={content}
            className="transcript-content mx-auto flex w-full max-w-[786px] flex-col gap-4 px-6 pt-6 pb-4"
          >
            {windowing.current && activeRange ? (
              <>
                {activeRange.start > 0 &&
                  (() => {
                    const current = layoutRef.current;
                    if (!current) return null;
                    ensureOffsets(current);
                    const last = current.heights.length - 1;
                    const totalBottom = current.offsets[last] + current.heights[last];
                    const offset = current.offsets[activeRange.start];
                    const height = Math.max(
                      0,
                      (offset ?? totalBottom) - TRANSCRIPT_TOP_PADDING_PX - TRANSCRIPT_ROW_GAP_PX,
                    );
                    return height > 0 ? (
                      <div key="spacer-top" data-row-spacer="top" aria-hidden style={{ height }} />
                    ) : null;
                  })()}
                {rows.slice(activeRange.start, activeRange.end).map((row) => {
                  const item = items[row.index];
                  return (
                    <div key={item.key} data-item-key={item.key} className="transcript-item">
                      {renderItem(
                        s.meta.id,
                        item,
                        view,
                        links.targets.get(item.key),
                        collapse.before,
                        feet.get(item.key),
                      )}
                      <QuotePins pins={links.pins.get(item.key)} />
                    </div>
                  );
                })}
                {activeRange.end > 0 &&
                  activeRange.end < rows.length &&
                  (() => {
                    const current = layoutRef.current;
                    if (!current) return null;
                    ensureOffsets(current);
                    const last = current.heights.length - 1;
                    const totalBottom = current.offsets[last] + current.heights[last];
                    const end = activeRange.end - 1;
                    const height = totalBottom - (current.offsets[end] + current.heights[end]) - TRANSCRIPT_ROW_GAP_PX;
                    return height > 0 ? (
                      <div key="spacer-bottom" data-row-spacer="bottom" aria-hidden style={{ height }} />
                    ) : null;
                  })()}
              </>
            ) : (
              rows.slice(shownFrom).map((row) => {
                const item = items[row.index];
                return (
                  <div key={item.key} data-item-key={item.key} className="transcript-item">
                    {renderItem(
                      s.meta.id,
                      item,
                      view,
                      links.targets.get(item.key),
                      collapse.before,
                      feet.get(item.key),
                    )}
                    <QuotePins pins={links.pins.get(item.key)} />
                  </div>
                );
              })
            )}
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
        </ScrollAreaPrimitive.Viewport>
        <ScrollAreaPrimitive.ScrollAreaScrollbar
          orientation="vertical"
          className="transcript-scrollbar absolute top-0 bottom-0 z-20 flex w-3 touch-none p-0.5 select-none"
        >
          <ScrollAreaPrimitive.ScrollAreaThumb className="flex-1 rounded-full bg-muted-foreground/45 transition-colors hover:bg-muted-foreground/65" />
        </ScrollAreaPrimitive.ScrollAreaScrollbar>
      </ScrollAreaPrimitive.Root>
      {!atBottom && (
        <button
          type="button"
          onClick={jumpToLatest}
          title={t('transcript.jump')}
          aria-label={t('transcript.jump')}
          className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-md backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronDownIcon className="size-3.5" />
          {t('transcript.latest')}
        </button>
      )}
    </div>
  );
}
