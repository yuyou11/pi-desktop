import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, FilePenIcon, FilePlus2Icon, PinIcon } from 'lucide-react';
import { changedFileSummaries } from '@/lib/changed-files';
import { findRange, markQuoted, quoteLinks, revealItem, type QuotePin } from '@/lib/quote-links';
import type { SetupStep } from '@shared/protocol';
import { fmtDur, fmtTok } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { PET_PERCH } from '@/components/composer/Clawd';
import { runningTasks } from '@/components/workspace/Panels';
import { openDiffRef, togglePanel } from '@/store/actions';
import { useApp } from '@/store/app';
import { hasUserScrollIntent } from '@/lib/scrollbars';
import { collapsedItems } from '@/store/transcript';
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
  }, [links, s.items]);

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
  const hovering = useRef(false);
  const onQuoteHover = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!quoted.current.length) return;
    const on = !!replyAt(e.clientX, e.clientY);
    if (on !== hovering.current) {
      hovering.current = on;
      e.currentTarget.style.cursor = on ? 'pointer' : '';
    }
  };

  const endRestore = () => {
    const el = scroller.current;
    if (!restoring.current || !el) return;
    restoring.current = null;
    const follow = gapToBottom(el) < FOLLOW_PX;
    stick.current = follow;
    setAtBottom(follow || nearBottom(el));
    rememberScroll(sid, { top: el.scrollTop, stick: follow });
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
    el.scrollTop = goal.stick ? el.scrollHeight : goal.top;
    // A spot at the very bottom counts as "following", exactly like a real scroll would.
    stick.current = goal.stick || gapToBottom(el) < FOLLOW_PX;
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
      if (goal) el.scrollTop = goal.stick ? el.scrollHeight : goal.top;
      else if (stick.current && !jumping.current) scrollToBottom(el);
      rememberPosition(el);
    });
    observer.observe(el);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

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

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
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
    rememberScroll(sid, { top: el.scrollTop, stick: stick.current });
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
        onClick={onQuoteClick}
        onMouseMove={onQuoteHover}
        className="h-full overflow-y-auto"
      >
        <div ref={content} className="mx-auto flex w-full max-w-[786px] flex-col gap-4 px-6 pt-6 pb-4">
          {items.map((item, i) =>
            isPendingAsk(item) || collapse.hidden.has(item.key) ? null : (
              <div key={item.key} data-item-key={item.key} className="transcript-item">
                {renderItem(s.meta.id, item, items, i, view, links.targets.get(item.key), collapse.before)}
                <QuotePins pins={links.pins.get(item.key)} />
              </div>
            ),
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
