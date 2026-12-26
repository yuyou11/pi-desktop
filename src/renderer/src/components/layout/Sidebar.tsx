import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ArchiveIcon,
  BoxIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  EllipsisIcon,
  FolderIcon,
  FolderOpenIcon,
  CodeXmlIcon,
  BookOpenIcon,
  FlameIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  PlugZapIcon,
  ListChecksIcon,
  MessageCircleIcon,
  MessageSquarePlusIcon,
  MonitorSmartphoneIcon,
  MoonIcon,
  MoreHorizontalIcon,
  MicIcon,
  PanelLeftIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  ShapesIcon,
  SunIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UserRoundIcon,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { call, isMac, isRemote } from '@/lib/api';
import { useShortcutHint } from '@/lib/shortcut-keys';
import { useAgo, fname } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  archiveSessions,
  collapseSidebarIfCompact,
  deleteSessions,
  showTaskWelcome,
  openSession,
  pinSessions,
  removeProject,
  selectProject,
  setSessionAutoUpdateMetadata,
  setSessionTitle,
  setView,
  showActivity,
  showArchived,
  showArtifacts,
  showCustomize,
  showKnowledge,
  showMinutes,
  showMcp,
  showPersonas,
  showPluginPage,
  showProjects,
  showScheduled,
  showWelcome,
  toggleSidebar,
} from '@/store/actions';
import { setApp, useApp, useSessionSummaries, type AppView } from '@/store/app';
import { isSessionMerged } from '@/store/session-switcher';
import { useMinutes } from '@/store/minutes';
import { InlineEdit } from '@/components/common/InlineEdit';
import { Tooltip, TooltipContent, TooltipHint, TooltipTrigger } from '@/components/ui/tooltip';
import type { MessageKey } from '@shared/i18n';
import { projectPathKey } from '@shared/project-path';
import { MAX_SESSION_TITLE, type SessionKind } from '@shared/protocol';
import type { SessionSummary } from '@/store/types';

export function SidebarToggle({ className }: { className?: string }) {
  const t = useT();
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const hint = useShortcutHint('sidebar', t(collapsed ? 'sidebar.show' : 'sidebar.hide'));
  const button = (
    <button
      onClick={() => toggleSidebar()}
      aria-expanded={!collapsed}
      className={cn(
        'flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground',
        className,
      )}
    >
      <PanelLeftIcon className="size-4" />
    </button>
  );
  return <TooltipHint title={hint}>{button}</TooltipHint>;
}

/** Session state, in priority order: needs you > working or compacting > unread > PR state > idle (empty circle). */
function StatusIcon({ s }: { s: SessionSummary }) {
  const icon = (() => {
    if (s.waiting) return <TriangleAlertIcon className="size-3.5 text-warning" />;
    if (s.running || s.compacting)
      return <span className="size-3 animate-spin rounded-full border-[1.5px] border-primary border-t-transparent" />;
    if (s.unread) return <span className="size-2 rounded-full bg-primary" />;
    if (s.pr) {
      if (s.pr.state === 'merged') return <GitMergeIcon className="size-3.5 text-[#8957e5]" />;
      if (s.pr.state === 'closed') return <GitPullRequestClosedIcon className="size-3.5 text-destructive" />;
      if (s.pr.draft) return <GitPullRequestDraftIcon className="size-3.5 text-muted-foreground" />;
      return <GitPullRequestIcon className="size-3.5 text-success" />;
    }
    return <span className="size-2.5 rounded-full border-[1.5px] border-muted-foreground/50" />;
  })();
  return <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>;
}

/** Manual order of sessions and folders, kept per machine. Ids the list has not seen yet stay on top, in their own (recency) order. */
const ORDER_KEY = 'pi.sidebar.order';
type Order = { sessions: string[]; folders: string[] };
let order: Order = { sessions: [], folders: [], ...readStored<Partial<Order>>(ORDER_KEY, {}) };
const orderListeners = new Set<() => void>();
const subscribeOrder = (fn: () => void) => {
  orderListeners.add(fn);
  return () => void orderListeners.delete(fn);
};
const useOrder = () => useSyncExternalStore(subscribeOrder, () => order);

function arrange<T>(items: T[], idOf: (x: T) => string, saved: string[]): T[] {
  const rank = new Map(saved.map((id, index) => [id, index]));
  return items
    .map((x, i) => ({ x, i, rank: rank.get(idOf(x)) ?? -1 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((e) => e.x);
}

type DragKind = 'session' | 'folder';
type Edge = 'before' | 'after';
/** What is being dragged. `group` and the target's ids limit drops to siblings. */
const PINNED_GROUP = 'pinned';
let dragging: { kind: DragKind; id: string; group: string } | null = null;

/** Moves `id` next to `target` among `ids` (the group as shown) and remembers the whole arrangement. */
function reorder(kind: 'sessions' | 'folders', ids: string[], id: string, target: string, edge: Edge) {
  if (id === target) return;
  const rest = ids.filter((x) => x !== id);
  rest.splice(rest.indexOf(target) + (edge === 'after' ? 1 : 0), 0, id);
  order = { ...order, [kind]: [...rest, ...order[kind].filter((x) => !rest.includes(x))] };
  writeStored(ORDER_KEY, order);
  orderListeners.forEach((fn) => fn());
}

/** Makes an element draggable within its group and a drop target for its siblings; `edge` is where the drop line shows. */
function useSortable(
  kind: DragKind,
  id: string,
  group: string,
  ids: string[],
  list: 'sessions' | 'folders',
  enabled = true,
) {
  const [edge, setEdge] = useState<Edge | null>(null);
  const sibling = () =>
    dragging?.kind === kind && dragging.group === group && dragging.id !== id && ids.includes(dragging.id);
  const side = (e: React.DragEvent): Edge => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  };
  const props = enabled
    ? {
        draggable: true,
        onDragStart: (e: React.DragEvent) => {
          dragging = { kind, id, group };
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', id);
          e.stopPropagation();
        },
        onDragEnd: (e: React.DragEvent) => {
          // A pinned session let go outside the pinned group (not cancelled with Esc, which reports 0,0) is unpinned.
          const box = document.querySelector('[data-pinned-group]')?.getBoundingClientRect();
          const outside =
            !box || e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
          if (dragging && kind === 'session' && group === PINNED_GROUP && outside && (e.clientX || e.clientY))
            void pinSessions([id], false);
          dragging = null;
          setEdge(null);
        },
        onDragOver: (e: React.DragEvent) => {
          if (!sibling()) return;
          e.preventDefault();
          e.stopPropagation();
          setEdge(side(e));
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEdge(null);
        },
        onDrop: (e: React.DragEvent) => {
          if (!sibling()) return;
          e.preventDefault();
          e.stopPropagation();
          reorder(list, ids, dragging!.id, id, side(e));
          dragging = null;
          setEdge(null);
        },
      }
    : {};
  const line =
    edge &&
    cn(
      'relative after:pointer-events-none after:absolute after:inset-x-1 after:h-0.5 after:rounded after:bg-primary',
      edge === 'before' ? 'after:top-0' : 'after:bottom-0',
    );
  return { props, line };
}

/** Rows picked with Ctrl/Cmd (toggle) or Shift (range from the last pick). */
let selected: ReadonlySet<string> = new Set();
let anchor: string | null = null;
const selectListeners = new Set<() => void>();
const subscribeSelection = (fn: () => void) => {
  selectListeners.add(fn);
  return () => void selectListeners.delete(fn);
};
const useSelection = () => useSyncExternalStore(subscribeSelection, () => selected);
function select(next: Iterable<string>, from: string | null = anchor) {
  selected = new Set(next);
  anchor = from;
  selectListeners.forEach((fn) => fn());
}
/** Applies a modified click; returns false for a plain click, which opens the session instead. */
function pick(e: React.MouseEvent, id: string, visible: string[]) {
  if (e.shiftKey && anchor && visible.includes(anchor)) {
    const [a, b] = [visible.indexOf(anchor), visible.indexOf(id)].sort((x, y) => x - y);
    select(visible.slice(a, b + 1));
    return true;
  }
  if (e.ctrlKey || e.metaKey || e.shiftKey) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    select(next, id);
    return true;
  }
  if (selected.size) select([], null);
  return false;
}

/** Sessions spun off from another one sit right under it; a session whose parent is gone is a root again. */
function nest(list: SessionSummary[]) {
  const ids = new Set(list.map((s) => s.meta.id));
  const out: { s: SessionSummary; child: boolean }[] = [];
  const children = new Map<string, SessionSummary[]>();
  for (const s of list) {
    const parent = s.meta.parentId;
    if (!parent || !ids.has(parent)) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(s);
    children.set(parent, siblings);
  }
  const visit = (s: SessionSummary, child: boolean) => {
    out.push({ s, child });
    for (const c of children.get(s.meta.id) ?? []) visit(c, true);
  };
  for (const s of list) {
    if (s.meta.parentId && ids.has(s.meta.parentId)) continue;
    visit(s, false);
  }
  return out;
}

/** One set of actions, rendered by both the "…" dropdown and the right-click menu. */
type MenuParts = {
  Item: typeof DropdownMenuItem | typeof ContextMenuItem;
  Separator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator;
};
const DROPDOWN_PARTS: MenuParts = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const CONTEXT_PARTS: MenuParts = { Item: ContextMenuItem, Separator: ContextMenuSeparator };

function SessionActions({
  id,
  pinned,
  autoUpdateMetadata,
  parts: { Item, Separator },
  onRename,
}: {
  id: string;
  pinned?: boolean;
  autoUpdateMetadata: boolean;
  parts: MenuParts;
  onRename: () => void;
}) {
  const t = useT();
  const picked = useSelection();
  if (picked.has(id) && picked.size > 1) {
    const ids = [...picked];
    const done = (fn: (ids: string[]) => unknown) => () => {
      void fn(ids);
      select([]);
    };
    return (
      <>
        <Item onSelect={done((x) => pinSessions(x, true))}>
          <PinIcon />
          {t('sidebar.pinSession')}
        </Item>
        <Item onSelect={done((x) => pinSessions(x, false))}>
          <PinOffIcon />
          {t('sidebar.unpinSession')}
        </Item>
        <Item onSelect={done(archiveSessions)}>
          <ArchiveIcon />
          {t('sidebar.archive')}
        </Item>
        <Separator />
        <Item variant="destructive" onSelect={done(deleteSessions)}>
          <Trash2Icon />
          {t('sidebar.delete')}
        </Item>
      </>
    );
  }
  return (
    <>
      <Item onSelect={() => void pinSessions([id], !pinned)}>
        {pinned ? (
          <>
            <PinOffIcon />
            {t('sidebar.unpinSession')}
          </>
        ) : (
          <>
            <PinIcon />
            {t('sidebar.pinSession')}
          </>
        )}
      </Item>
      <Item onSelect={onRename}>
        <PencilIcon />
        {t('sidebar.rename')}
      </Item>
      <Item onSelect={() => void setSessionAutoUpdateMetadata(id, !autoUpdateMetadata)}>
        <RefreshCwIcon />
        {t(autoUpdateMetadata ? 'sidebar.pauseSessionUpdates' : 'sidebar.resumeSessionUpdates')}
      </Item>
      <Item onSelect={() => void archiveSessions([id])}>
        <ArchiveIcon />
        {t('sidebar.archive')}
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => void deleteSessions([id])}>
        <Trash2Icon />
        {t('sidebar.delete')}
      </Item>
    </>
  );
}

function ProjectActions({ path, parts: { Item, Separator } }: { path: string; parts: MenuParts }) {
  const t = useT();
  return (
    <>
      <Item
        onSelect={() => {
          selectProject(path);
          showWelcome();
          collapseSidebarIfCompact();
        }}
      >
        <PlusIcon />
        {t('sidebar.newSession')}
      </Item>
      {!isRemote && (
        <Item onSelect={() => void call('app:revealPath', path).catch(() => {})}>
          {t(isMac ? 'sidebar.revealMac' : 'sidebar.revealOther')}
        </Item>
      )}
      <Separator />
      <Item variant="destructive" onSelect={() => void removeProject(path)}>
        {t('sidebar.removeProject')}
      </Item>
    </>
  );
}

const PR_STATE_KEY = { open: 'sidebar.prOpen', merged: 'sidebar.prMerged', closed: 'sidebar.prClosed' } as const;

function SessionRow({
  s,
  active,
  child,
  ids,
  visible,
  tag,
}: {
  s: SessionSummary;
  active: boolean;
  child?: boolean;
  ids: string[];
  visible: string[];
  tag?: string;
}) {
  const t = useT();
  const sort = useSortable(
    'session',
    s.meta.id,
    s.meta.pinned ? PINNED_GROUP : s.meta.kind === 'code' ? projectPathKey(s.meta.projectPath) : s.meta.projectPath,
    ids,
    'sessions',
    !child,
  );
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  // Closing a pointer-opened context menu restores focus to the row, which must not open the title tooltip.
  const pointerContextMenu = useRef(false);
  const suppressTooltipFocus = useRef(false);
  const picked = useSelection().has(s.meta.id);
  const exiting = useApp((st) => st.exitingSessions[s.meta.id] === true);
  const relativeTime = useAgo(s.meta.updatedAt || Date.now());
  const prNote = s.pr
    ? ` · PR #${s.pr.num} ${s.pr.state === 'open' && s.pr.draft ? t('sidebar.prDraft') : PR_STATE_KEY[s.pr.state as keyof typeof PR_STATE_KEY] ? t(PR_STATE_KEY[s.pr.state as keyof typeof PR_STATE_KEY]) : s.pr.state}`
    : '';
  const status = s.waiting
    ? t('sidebar.waiting')
    : s.compacting
      ? t('status.compacting')
      : s.running
        ? t('sidebar.working')
        : `${relativeTime}${prNote}`;
  // The first prompt can fill both fields; don't repeat it in the tooltip.
  const description = s.meta.description === s.meta.title ? undefined : s.meta.description;
  const tooltipText = [s.meta.title, description, status].filter(Boolean).join('\n');
  const autoUpdateMetadata = s.meta.autoUpdateMetadata !== false;
  return (
    <div
      data-exiting={exiting || undefined}
      aria-hidden={exiting || undefined}
      className={cn(
        'grid transition-[grid-template-rows] duration-150 ease-out motion-reduce:transition-none',
        exiting ? 'pointer-events-none grid-rows-[0fr] delay-150' : 'grid-rows-[1fr] delay-0',
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            'translate-x-0 transition-[translate,opacity] duration-150 ease-in motion-reduce:transition-none',
            exiting && '-translate-x-8 opacity-0',
          )}
        >
          <ContextMenu
            open={menuOpen}
            onOpenChange={(open) => {
              setMenuOpen(open);
              if (open) {
                setTooltipOpen(false);
                if (pointerContextMenu.current) suppressTooltipFocus.current = true;
              }
            }}
          >
            <ContextMenuTrigger asChild>
              <div
                {...sort.props}
                className={cn(
                  'group flex h-7 items-center gap-2 rounded-lg px-2.5 text-sm',
                  sort.line,
                  child && 'ml-4',
                  picked
                    ? 'bg-primary/15 text-foreground'
                    : active
                      ? 'bg-sidebar-accent text-foreground'
                      : 'text-sidebar-foreground hover:bg-sidebar-accent/70',
                )}
                onPointerDownCapture={() => {
                  pointerContextMenu.current = true;
                }}
                onKeyDownCapture={() => {
                  pointerContextMenu.current = false;
                }}
                onContextMenu={() => {
                  suppressTooltipFocus.current = pointerContextMenu.current;
                  setTooltipOpen(false);
                  if (!picked) select([]);
                }}
              >
                {renaming ? (
                  <InlineEdit
                    value={s.meta.title}
                    ariaLabel={t('sidebar.rename')}
                    maxLength={MAX_SESSION_TITLE}
                    className="flex-1"
                    onCommit={(next) => {
                      setRenaming(false);
                      void setSessionTitle(s.meta.id, next);
                    }}
                    onCancel={() => setRenaming(false)}
                  />
                ) : (
                  <>
                    <Tooltip
                      open={tooltipOpen && !menuOpen}
                      onOpenChange={(open) => {
                        if (open && (menuOpen || suppressTooltipFocus.current)) return;
                        setTooltipOpen(open);
                      }}
                    >
                      <TooltipTrigger asChild>
                        <button
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          aria-label={s.meta.title}
                          onPointerMove={() => {
                            if (!menuOpen) suppressTooltipFocus.current = false;
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Tab') suppressTooltipFocus.current = false;
                          }}
                          onFocus={(e) => {
                            if (suppressTooltipFocus.current) e.preventDefault();
                          }}
                          onClick={(e) => {
                            if (pick(e, s.meta.id, visible)) return;
                            void openSession(s.meta.id);
                            collapseSidebarIfCompact();
                          }}
                          onDoubleClick={() => setRenaming(true)}
                        >
                          <StatusIcon s={s} />
                          <span className={cn('truncate', s.unread && 'font-semibold')}>{s.meta.title}</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="right" className="text-wrap whitespace-pre-line">
                        {tooltipText}
                      </TooltipContent>
                    </Tooltip>
                    {tag && (
                      <span
                        className="max-w-[35%] shrink-0 truncate rounded bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground"
                        title={s.meta.projectPath}
                      >
                        {tag}
                      </span>
                    )}
                    {!s.waiting && !s.compacting && !s.running && (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums group-hover:hidden">
                        {relativeTime}
                      </span>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          className="hidden shrink-0 text-muted-foreground group-hover:block hover:text-foreground data-[state=open]:block"
                          title={t('sidebar.more')}
                          aria-label={t('sidebar.sessionActions')}
                        >
                          <MoreHorizontalIcon className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="min-w-52">
                        <SessionActions
                          id={s.meta.id}
                          pinned={s.meta.pinned}
                          autoUpdateMetadata={autoUpdateMetadata}
                          parts={DROPDOWN_PARTS}
                          onRename={() => setRenaming(true)}
                        />
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <TooltipHint title={t('sidebar.archive')}>
                      <button
                        className="hidden shrink-0 rounded p-0.5 text-muted-foreground group-hover:block hover:text-foreground"
                        aria-label={t('sidebar.archive')}
                        onClick={(e) => {
                          e.stopPropagation();
                          void archiveSessions([s.meta.id]);
                        }}
                      >
                        <ArchiveIcon className="size-3.5" />
                      </button>
                    </TooltipHint>
                  </>
                )}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent
              className="min-w-52"
              onCloseAutoFocus={() => {
                if (!suppressTooltipFocus.current) return;
                // FocusScope restores focus right after this handler; keep the tooltip closed for that restore.
                window.setTimeout(() => {
                  suppressTooltipFocus.current = false;
                }, 0);
              }}
            >
              <SessionActions
                id={s.meta.id}
                pinned={s.meta.pinned}
                autoUpdateMetadata={autoUpdateMetadata}
                parts={CONTEXT_PARTS}
                onRename={() => setRenaming(true)}
              />
            </ContextMenuContent>
          </ContextMenu>
        </div>
      </div>
    </div>
  );
}

function NavItem({
  icon,
  children,
  onClick,
  hint,
  active,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick?: () => void;
  hint?: string;
  active?: boolean;
}) {
  const button = (
    <button
      onClick={() => {
        onClick?.();
        collapseSidebarIfCompact();
      }}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-7 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm',
        active ? 'bg-sidebar-accent text-foreground' : 'text-sidebar-foreground hover:bg-sidebar-accent',
      )}
    >
      <span className="flex size-4 items-center justify-center text-muted-foreground">{icon}</span>
      {children}
    </button>
  );
  return <TooltipHint title={hint}>{button}</TooltipHint>;
}

type NavId = 'projects' | 'artifacts' | 'scheduled' | 'customize' | 'archived';

/** The configurable nav entries, in display order. "New" is not one of them: it is always on top. */
const NAV_ITEMS: {
  id: NavId;
  label: MessageKey;
  hint: MessageKey;
  icon: React.ReactNode;
  views: SessionKind[];
  open: () => void;
}[] = [
  {
    id: 'projects',
    label: 'sidebar.projects',
    hint: 'sidebar.projectsHint',
    icon: <BoxIcon className="size-4" />,
    views: ['code'],
    open: () => showProjects(),
  },
  {
    id: 'artifacts',
    label: 'sidebar.artifacts',
    hint: 'sidebar.artifactsHint',
    icon: <ShapesIcon className="size-4" />,
    views: ['work'],
    open: showArtifacts,
  },
  {
    id: 'scheduled',
    label: 'sidebar.scheduled',
    hint: 'sidebar.scheduledHint',
    icon: <ClockIcon className="size-4" />,
    views: ['work', 'code'],
    open: showScheduled,
  },
  {
    id: 'customize',
    label: 'sidebar.customize',
    hint: 'sidebar.customizeHint',
    icon: <ShapesIcon className="size-4" />,
    views: ['work', 'code'],
    open: showCustomize,
  },
  {
    id: 'archived',
    label: 'sidebar.archived',
    hint: 'sidebar.archivedHint',
    icon: <ArchiveIcon className="size-4" />,
    views: ['work', 'code'],
    open: showArchived,
  },
];

const NAV_PINNED_KEY = 'pi.sidebar.pinned';
const NAV_MORE_KEY = 'pi.sidebar.navMore';
const DEFAULT_PINNED: Record<AppView, NavId[]> = { work: ['scheduled'], code: ['projects', 'scheduled'] };

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeStored(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

/** Top nav: "New session" plus pinned entries; "More" opens automatically when it contains the current page. */
function TopNav({
  view,
  extra,
  primary,
}: {
  view: AppView;
  extra?: React.ReactNode;
  /** What the first row starts. Code starts a Code session; the Chat side starts a chat. */
  primary?: { label: MessageKey; icon: ReactNode; run: () => void };
}) {
  const t = useT();
  const page = usePage();
  // Pages a desktop plugin brings: not pinnable (they come and go with the plugin), listed under the fixed ones.
  const pluginPages = useApp((s) => s.plugins)
    .filter((p) => p.ready)
    .flatMap((plugin) => plugin.contributions.pages.map((def) => ({ plugin, def })));
  const [pinned, setPinned] = useState<Record<AppView, NavId[]>>(() => ({
    ...DEFAULT_PINNED,
    ...readStored<Partial<Record<AppView, NavId[]>>>(NAV_PINNED_KEY, {}),
  }));
  const [open, setOpen] = useState(() => readStored(NAV_MORE_KEY, false));
  const items = NAV_ITEMS.filter((i) => i.views.includes(view));
  const isPinned = (id: NavId) => pinned[view].includes(id);
  const togglePin = (id: NavId) => {
    const next = { ...pinned, [view]: isPinned(id) ? pinned[view].filter((x) => x !== id) : [...pinned[view], id] };
    setPinned(next);
    writeStored(NAV_PINNED_KEY, next);
  };
  const held = items.filter((i) => !isPinned(i.id));
  const holdsPage = held.some((i) => i.id === page);
  const shown = open || holdsPage;
  const row = (i: (typeof items)[number]) => (
    <ContextMenu key={i.id}>
      <ContextMenuTrigger asChild>
        <div>
          <NavItem icon={i.icon} active={page === i.id} onClick={i.open} hint={t(i.hint)}>
            {t(i.label)}
          </NavItem>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={() => togglePin(i.id)}>
          {isPinned(i.id) ? (
            <>
              <PinOffIcon />
              {t('sidebar.moveToMore')}
            </>
          ) : (
            <>
              <PinIcon />
              {t('sidebar.pin')}
            </>
          )}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
  return (
    <nav className="space-y-0.5 px-2">
      <NavItem icon={primary?.icon ?? <PlusIcon className="size-4" />} onClick={primary?.run ?? showWelcome}>
        {t(primary?.label ?? 'sidebar.newSession')}
      </NavItem>
      {extra}
      {items.filter((i) => isPinned(i.id)).map(row)}
      {pluginPages
        .filter(({ def }) => !def.views || def.views.includes(view))
        .map(({ plugin, def }) => (
          <NavItem
            key={`${plugin.id}:${def.id}`}
            icon={<PuzzleIcon className="size-4" />}
            active={page === `plugin:${plugin.id}:${def.id}`}
            onClick={() => showPluginPage(`${plugin.id}:${def.id}`)}
            hint={plugin.name}
          >
            {def.title}
          </NavItem>
        ))}
      {held.length > 0 && (
        <Collapsible
          open={shown}
          onOpenChange={(v) => {
            setOpen(v);
            writeStored(NAV_MORE_KEY, v);
          }}
        >
          <CollapsibleTrigger
            title={t('sidebar.moreHint')}
            className="group/more flex h-7 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-sidebar-foreground hover:bg-sidebar-accent"
          >
            <span className="flex size-4 items-center justify-center text-muted-foreground">
              <EllipsisIcon className="size-4" />
            </span>
            {t('sidebar.more')}
            <ChevronRightIcon className="ml-auto size-3.5 text-muted-foreground transition-transform group-data-[state=open]/more:rotate-90 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent className="mx-3.5 space-y-0.5 mt-0.5 overflow-hidden border-l border-sidebar-border pl-2 motion-safe:data-[state=closed]:animate-collapsible-up motion-safe:data-[state=open]:animate-collapsible-down">
            {held.map(row)}
          </CollapsibleContent>
        </Collapsible>
      )}
    </nav>
  );
}

/** Which full-page view (if any) replaces the conversation. */
const usePage = () =>
  useApp((s) =>
    s.scheduled
      ? 'scheduled'
      : s.customize
        ? 'customize'
        : s.archived
          ? 'archived'
          : s.activity
            ? 'activity'
            : s.artifacts
              ? 'artifacts'
              : s.workProjects
                ? 'projects'
                : s.personasPage
                  ? 'personas'
                  : s.knowledgePage
                    ? 'knowledge'
                    : s.mcpPage
                      ? 'mcp'
                      : s.minutesPage
                        ? 'minutes'
                        : s.pluginPage
                          ? `plugin:${s.pluginPage}`
                          : null,
  );

function FolderHeader({
  path,
  folderKey,
  folded,
  ids,
  onToggle,
}: {
  path: string;
  folderKey: string;
  folded: boolean;
  ids: string[];
  onToggle: () => void;
}) {
  const t = useT();
  const sort = useSortable('folder', folderKey, 'folders', ids, 'folders');
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          {...sort.props}
          className={cn(
            'group flex h-7 items-center gap-0.5 px-2.5 text-xs font-medium text-muted-foreground',
            sort.line,
          )}
          title={path}
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground"
            aria-expanded={!folded}
            onClick={onToggle}
          >
            {folded ? <FolderIcon className="size-3.5 shrink-0" /> : <FolderOpenIcon className="size-3.5 shrink-0" />}
            <span className="truncate">{fname(path)}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="hidden rounded p-0.5 group-hover:block hover:bg-sidebar-accent hover:text-foreground data-[state=open]:block"
                title={t('sidebar.projectActions')}
                aria-label={t('sidebar.projectActions')}
              >
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <ProjectActions path={path} parts={DROPDOWN_PARTS} />
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            className="hidden rounded p-0.5 group-hover:block hover:bg-sidebar-accent hover:text-foreground"
            title={t('sidebar.newSessionIn', { name: fname(path) })}
            onClick={() => {
              selectProject(path);
              showWelcome();
              collapseSidebarIfCompact();
            }}
          >
            <PlusIcon className="size-3.5" />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ProjectActions path={path} parts={CONTEXT_PARTS} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Pinned sessions from every folder, in one group above the folders. */
function PinnedGroup({
  list,
  page,
  current,
  className,
}: {
  list: SessionSummary[];
  page: string | null;
  current: string | null;
  className?: string;
}) {
  const t = useT();
  const saved = useOrder();
  const ordered = arrange(list, (x) => x.meta.id, saved.sessions);
  const rows = nest(ordered);
  const ids = ordered.map((x) => x.meta.id);
  const visible = rows.map((r) => r.s.meta.id);
  if (!list.length) return null;
  return (
    <div className={className} data-pinned-group>
      <div className="flex h-7 items-center gap-1 px-2.5 text-xs font-medium text-muted-foreground">
        <PinIcon className="size-3" />
        {t('sidebar.pinnedGroup')}
      </div>
      {rows.map(({ s, child }) => (
        <SessionRow
          key={s.meta.id}
          s={s}
          child={child}
          ids={ids}
          visible={visible}
          tag={s.meta.kind === 'code' ? fname(s.meta.projectPath) : undefined}
          active={!page && s.meta.id === current}
        />
      ))}
    </div>
  );
}

function CodeNav() {
  const t = useT();
  const page = usePage();
  const projects = useApp((s) => s.projects);
  const sessions = useSessionSummaries();
  const current = useApp((s) => s.current);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const toggleFolded = (path: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (!n.delete(path)) n.add(path);
      return n;
    });
  const saved = useOrder();
  const found = new Map<string, { path: string; list: SessionSummary[] }>();
  const folder = (path: string) => {
    const key = projectPathKey(path);
    const existing = found.get(key);
    if (existing) return existing;
    const group = { path, list: [] as SessionSummary[] };
    found.set(key, group);
    return group;
  };
  for (const p of projects) folder(p.path);
  const all = sessions
    .filter((x) => !x.meta.archived && x.meta.kind === 'code')
    .sort((a, b) => (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0));
  for (const s of all.filter((x) => !x.meta.pinned)) folder(s.meta.projectPath).list.push(s);
  const groups = arrange([...found], ([key]) => key, saved.folders.map(projectPathKey));
  const folderIds = groups.map(([key]) => key);
  return (
    <>
      <TopNav view="code" />
      <PinnedGroup list={all.filter((x) => x.meta.pinned)} page={page} current={current} className="mt-3 px-2" />
      <div className="space-y-1 mt-3 px-2">
        {groups.map(([key, { path, list }]) => {
          const LIMIT = 5;
          const ordered = arrange(list, (x) => x.meta.id, saved.sessions);
          // Split before nesting so an unfinished fork still appears above its merged parent.
          const unfinished: SessionSummary[] = [];
          const merged: SessionSummary[] = [];
          for (const s of ordered) (isSessionMerged(s) ? merged : unfinished).push(s);
          const rows = [unfinished, merged].flatMap((group) => {
            const ids = group.map((s) => s.meta.id);
            return nest(group).map((row) => ({ ...row, ids }));
          });
          const isFolded = folded.has(key);
          const collapsed =
            rows.length > LIMIT && !expanded.has(key) && !rows.slice(LIMIT).some((r) => r.s.meta.id === current);
          const shown = collapsed ? rows.slice(0, LIMIT) : rows;
          const visible = shown.map((r) => r.s.meta.id);
          return (
            <Collapsible key={key} open={!isFolded}>
              <FolderHeader
                path={path}
                folderKey={key}
                folded={isFolded}
                ids={folderIds}
                onToggle={() => toggleFolded(key)}
              />
              <CollapsibleContent className="overflow-hidden motion-safe:data-[state=closed]:animate-collapsible-up motion-safe:data-[state=open]:animate-collapsible-down">
                {shown.map(({ s, child, ids }) => (
                  <SessionRow
                    key={s.meta.id}
                    s={s}
                    child={child}
                    ids={ids}
                    visible={visible}
                    active={!page && s.meta.id === current}
                  />
                ))}
                {collapsed && (
                  <button
                    className="h-7 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setExpanded((e) => new Set(e).add(key))}
                  >
                    {t('sidebar.showMore')}
                  </button>
                )}
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
    </>
  );
}

/** One titled list of sessions: chats and work tasks share the Chat side, each in its own section. */
function SessionSection({
  title,
  list,
  page,
  current,
  empty,
  action,
  className,
}: {
  title: string;
  list: SessionSummary[];
  page: string | null;
  current: string | null;
  empty: string;
  action?: { title: string; icon: React.ReactNode; run: () => void };
  className?: string;
}) {
  const saved = useOrder();
  const ordered = arrange(list, (x) => x.meta.id, saved.sessions);
  const ids = ordered.map((x) => x.meta.id);
  const rows = nest(ordered);
  const visible = rows.map((r) => r.s.meta.id);
  return (
    <div className={className}>
      <div className="flex h-7 items-center px-4 text-xs font-medium text-muted-foreground">
        <span className="flex-1">{title}</span>
        {action && (
          <button
            className="rounded p-0.5 hover:bg-sidebar-accent hover:text-foreground"
            title={action.title}
            aria-label={action.title}
            onClick={action.run}
          >
            {action.icon}
          </button>
        )}
      </div>
      <div className="px-2">
        {rows.length ? (
          rows.map(({ s, child }) => (
            <SessionRow
              key={s.meta.id}
              s={s}
              child={child}
              ids={ids}
              visible={visible}
              active={!page && s.meta.id === current}
            />
          ))
        ) : (
          <div className="px-2.5 py-2 text-sm text-muted-foreground">{empty}</div>
        )}
      </div>
    </div>
  );
}

function WorkNav() {
  const t = useT();
  const page = usePage();
  const minutesPage = useApp((s) => s.minutesPage);
  const sessions = useSessionSummaries();
  const current = useApp((s) => s.current);
  const mine = sessions.filter((s) => (s.meta.kind === 'work' || s.meta.kind === 'chat') && !s.meta.archived);
  const byRecency = (a: SessionSummary, b: SessionSummary) => (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0);
  const pinned = mine.filter((s) => s.meta.pinned).sort(byRecency);
  const chats = mine.filter((s) => !s.meta.pinned && s.meta.kind === 'chat').sort(byRecency);
  const tasks = mine.filter((s) => !s.meta.pinned && s.meta.kind === 'work').sort(byRecency);
  return (
    <>
      <TopNav
        view="work"
        primary={{ label: 'chat.new', icon: <MessageSquarePlusIcon className="size-4" />, run: showWelcome }}
        extra={
          <>
            <NavItem icon={<ListChecksIcon className="size-4" />} onClick={showTaskWelcome}>
              {t('main.newTask')}
            </NavItem>
            <NavItem
              icon={<MicIcon className="size-4" />}
              active={minutesPage}
              onClick={showMinutes}
              hint={t('sidebar.minutesHint')}
            >
              {t('sidebar.minutes')}
            </NavItem>
          </>
        }
      />
      <PinnedGroup list={pinned} page={page} current={current} className="mt-4 px-2" />
      <SessionSection
        title={t('chat.chats')}
        list={chats}
        page={page}
        current={current}
        empty={t('chat.noChats')}
        className="mt-4"
        action={{
          title: t('sidebar.search'),
          icon: <SearchIcon className="size-3.5" />,
          run: () => setApp((s) => void (s.paletteOpen = true)),
        }}
      />
      <SessionSection
        title={t('sidebar.tasks')}
        list={tasks}
        page={page}
        current={current}
        empty={t('sidebar.noTasks')}
        className="mt-4"
      />
    </>
  );
}

function BrandLabel() {
  const t = useT();
  const recording = useMinutes((state) => state.recordings.some((item) => item.status === 'recording'));
  const [showRecording, setShowRecording] = useState(false);
  useEffect(() => {
    if (!recording) {
      setShowRecording(false);
      return;
    }
    const timer = window.setInterval(() => setShowRecording((value) => !value), 2200);
    return () => window.clearInterval(timer);
  }, [recording]);
  if (!recording) return <span className="min-w-0 truncate font-medium">Pi-studio</span>;
  return (
    <span className="relative h-5 min-w-0 flex-1 overflow-hidden" aria-live="polite">
      <span
        className={cn(
          'flex flex-col transition-transform duration-500 ease-in-out motion-reduce:transition-none',
          showRecording ? '-translate-y-1/2' : 'translate-y-0',
        )}
      >
        <span className="flex h-5 items-center truncate font-medium">Pi-studio</span>
        <span className="flex h-5 items-center truncate font-medium">{t('sidebar.minutesRecording')}</span>
      </span>
    </span>
  );
}

function UpdateBadge() {
  const t = useT();
  const available = useApp((s) => s.update.available);
  if (!available) return null;
  return (
    <span
      className="shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] leading-none font-medium text-white"
      title={t('update.available', { version: available.version })}
    >
      {t('update.badge')}
    </span>
  );
}

function UserMenu() {
  const t = useT();
  const info = useApp((s) => s.info);
  const theme = useApp((s) => s.settings.resolvedTheme);
  const settingsHint = useShortcutHint('settings');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="group flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm transition-colors hover:bg-sidebar-accent data-[state=open]:bg-sidebar-accent">
        <span className="spark shrink-0" />
        <BrandLabel />
        <UpdateBadge />
        {info?.demo && <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground">DEMO</span>}
        <ChevronUpIcon className="ml-auto size-3.5 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          pi coding agent{info ? ` · v${info.version}` : ''}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => call('settings:set', { theme: theme === 'dark' ? 'light' : 'dark' })}>
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          {t('sidebar.toggleTheme')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={showActivity}>
          <FlameIcon />
          {t('sidebar.activity')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={showKnowledge}>
          <BookOpenIcon />
          {t('sidebar.knowledge')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={showMcp}>
          <PlugZapIcon />
          {t('sidebar.mcp')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => call('settings:open', 'channels')}>
          <MessageCircleIcon />
          {t('sidebar.im')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => call('settings:open')}>
          <SettingsIcon />
          {t('sidebar.settings')}
          <span className="ml-auto text-xs text-muted-foreground">{settingsHint}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LINK_LABEL = {
  connecting: 'sidebar.linkConnecting',
  connected: 'sidebar.linkConnected',
  reconnecting: 'sidebar.linkReconnecting',
} as const;

/** Shown while the app drives another machine's sessions: whose they are, whether the link is up, and the way back. */
function RemoteBar() {
  const t = useT();
  const remote = useApp((s) => s.remote);
  if (!remote) return null;
  const up = remote.state === 'connected';
  return (
    <div className="mx-2 mb-2 flex items-center gap-2 rounded-lg border border-sidebar-border bg-sidebar-accent/60 px-2.5 py-2 text-xs">
      <MonitorSmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium" title={remote.host}>
          {remote.name}
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <span className={cn('size-1.5 rounded-full', up ? 'bg-success' : 'animate-pulse bg-warning')} />
          {t(LINK_LABEL[remote.state])}
        </div>
      </div>
      <button
        className="shrink-0 rounded-md px-2 py-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
        onClick={() => void call('remote:disconnect')}
      >
        {t('sidebar.disconnect')}
      </button>
    </div>
  );
}

export function Sidebar() {
  const t = useT();
  const view = useApp((s) => s.view);
  const personasPage = useApp((s) => s.personasPage);
  const sessionsHint = useShortcutHint('sessions', t('shortcuts.sessions'));
  const paletteHint = useShortcutHint('palette', t('sidebar.search'));
  const workHint = useShortcutHint('work', t('shortcuts.work'));
  const codeHint = useShortcutHint('code', t('shortcuts.code'));
  return (
    <aside className="flex h-full flex-col bg-sidebar">
      <div className={cn('app-drag flex h-11 shrink-0 items-center gap-1 px-2', isMac && 'pl-[84px]')}>
        <SidebarToggle />
        <button
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          title={sessionsHint}
          aria-label={t('shortcuts.sessions')}
          onClick={() => setApp((s) => void (s.sessionsOpen = true))}
        >
          <SearchIcon className="size-4" />
        </button>
      </div>
      <Tabs value={view} onValueChange={(v) => setView(v as AppView)} className="mx-3 mb-3">
        <TabsList className="relative grid h-8 w-full grid-cols-2 bg-sidebar-accent p-0.5">
          {/* The highlight slides between the two halves. */}
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-background shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none',
              view === 'code' && 'translate-x-full',
            )}
          />
          {(['work', 'code'] as const).map((v) => (
            <TabsTrigger
              key={v}
              value={v}
              title={v === 'work' ? workHint : codeHint}
              className="relative z-10 h-full hover:bg-background/40 data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:hover:bg-transparent"
            >
              {v === 'work' ? <ListChecksIcon className="size-3.5" /> : <CodeXmlIcon className="size-3.5" />}
              {t(v === 'work' ? 'sidebar.tab.chat' : 'sidebar.tab.code')}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {/* Re-keyed so the list fades in when the tab changes. */}
      <div key={view} className="min-h-0 flex-1 overflow-y-auto pb-3 duration-200 fade-in-0 motion-safe:animate-in">
        {view === 'work' ? <WorkNav /> : <CodeNav />}
      </div>
      <RemoteBar />
      <div className="mx-2 mb-1">
        <NavItem
          icon={<UserRoundIcon className="size-4" />}
          active={personasPage}
          hint={t('sidebar.personasHint')}
          onClick={showPersonas}
        >
          {t('sidebar.personas')}
        </NavItem>
      </div>
      <div className="flex items-center gap-1 border-t border-sidebar-border p-2">
        <UserMenu />
        {view === 'code' && (
          <button
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
            title={paletteHint}
            onClick={() => setApp((s) => void (s.paletteOpen = true))}
          >
            <SearchIcon className="size-4" />
          </button>
        )}
      </div>
    </aside>
  );
}
