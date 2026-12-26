import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  ChevronDownIcon,
  CircleAlertIcon,
  EyeIcon,
  FolderIcon,
  GitBranchIcon,
  GitForkIcon,
  LaptopIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PanelRightIcon,
  UserRoundIcon,
} from 'lucide-react';
import { AttachmentTiles } from '@/components/common/Attachments';
import { ContextCards } from '@/components/composer/ContextCards';
import { CodeComposer, WorkComposer } from '@/components/composer/Composers';
import { copyText } from '@/components/common/Copy';
import { InlineEdit } from '@/components/common/InlineEdit';
import { AskDock, TaskDock, Transcript } from '@/components/thread/Transcript';
import { BrowserTaskDock, useBrowserTaskApproval } from '@/components/workspace/BrowserTaskPane';
import { IconBtn } from '@/components/workspace/PanelToolbar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { useDefaultLayout } from 'react-resizable-panels';
import { useShallow } from 'zustand/react/shallow';
import { call, canTerminal, isMac } from '@/lib/api';
import { useShortcutHint } from '@/lib/shortcut-keys';
import { workIdeas, OUTPUT_STYLE_INFO, VIEW_MODES, type ViewMode } from '@/lib/constants';
import { useT } from '@/lib/i18n';
import { fname } from '@/lib/format';
import { OpenInSubmenu } from '@/components/common/OpenInMenu';
import { WindowControls } from '@/components/common/WindowControls';
import { prefersReducedMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';
import {
  archiveSession,
  loadPersonas,
  showPersonas,
  startFromPr,
  deleteSession,
  exportHtml,
  openNewWorkspaceTab,
  setOutputStyle,
  setSessionPersona,
  setSessionTitle,
  setViewMode,
  toggleWorkspaceVisibility,
  welcomeDraftKey,
} from '@/store/actions';
import { updateSession, useApp, useCurrentSessionId, type AppState } from '@/store/app';
import { drafts, useDrafts } from '@/store/drafts';
import { openWorkspaceTabs, type WorkspaceTabsSource } from '@/store/layout';
import { hasThinking } from '@/store/transcript';
import type { ItemOf, SessionView, WorkspaceTab } from '@/store/types';
import { MAX_SESSION_TITLE, type OutputStyle, type SessionMeta, type WorkIdea } from '@shared/protocol';
import { RecentArtifacts } from '@/artifacts/RecentArtifacts';
import { SidebarToggle } from './Sidebar';
import { Inbox } from './Inbox';
import { SessionOverview } from '@/components/workspace/SessionOverview';

const WORKSPACE_PANEL_ID = 'tools';

// The conversation must not pull the diff viewer, its worker, or every secondary page into the
// first bundle. Workspace is the important one: opening a restored session can request it right away.
const loadWorkspace = () =>
  import('@/components/workspace/Workspace').then((module) => ({ default: module.Workspace }));
const Workspace = lazy(loadWorkspace);
const preloadWorkspace = () => void loadWorkspace().catch(() => {});
const CustomizePage = lazy(() => import('@/customize/CustomizePage').then((m) => ({ default: m.CustomizePage })));
const McpPage = lazy(() => import('@/customize/McpPage').then((m) => ({ default: m.McpPage })));
const ScheduledPage = lazy(() => import('@/scheduled/ScheduledPage').then((m) => ({ default: m.ScheduledPage })));
const ActivityPage = lazy(() => import('@/activity/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const ArchivedPage = lazy(() => import('@/archived/ArchivedPage').then((m) => ({ default: m.ArchivedPage })));
const PersonasPage = lazy(() => import('@/personas/PersonasPage').then((m) => ({ default: m.PersonasPage })));
const KnowledgePage = lazy(() => import('@/knowledge/KnowledgePage').then((m) => ({ default: m.KnowledgePage })));
const MinutesPage = lazy(() => import('@/minutes/MinutesPage').then((m) => ({ default: m.MinutesPage })));
const ArtifactsPage = lazy(() => import('@/artifacts/ArtifactsPage').then((m) => ({ default: m.ArtifactsPage })));
const ProjectsPage = lazy(() => import('@/projects/ProjectsPage').then((m) => ({ default: m.ProjectsPage })));
const PluginPage = lazy(() => import('@/plugin/PluginPage').then((m) => ({ default: m.PluginPage })));

function PaneLoader() {
  const t = useT();
  return (
    <div role="status" aria-label={t('common.loading')} className="flex min-h-0 flex-1 items-center justify-center">
      <span className="spark spin" aria-hidden />
    </div>
  );
}

function WorkspaceLoader() {
  return (
    <div aria-busy className="flex h-full flex-col gap-2 p-2">
      <div className="h-9 shrink-0 rounded-md surface-flat bg-chrome" />
      <div className="min-h-0 flex-1 overflow-hidden rounded-md surface-flat bg-card">
        <PaneLoader />
      </div>
    </div>
  );
}

/**
 * Rename, open in an external app, transcript view, output style, export, archive.
 * Opens where the user clicked: the menu hangs off an invisible anchor placed at
 * the pointer (or under the button, for a keyboard activation).
 */
function SessionMenu({
  sid,
  meta,
  onRename,
  children,
}: {
  sid: string;
  meta: SessionMeta;
  onRename: () => void;
  children: (props: { onClick: (e: MouseEvent<HTMLElement>) => void }) => ReactNode;
}) {
  const t = useT();
  const view = useApp((st) => st.prefs.viewMode);
  const personas = useApp((st) => st.personas ?? []);
  const viewHint = useShortcutHint('view');
  const [open, setOpen] = useState(false);
  const hasThoughts = useApp((st) => open && hasThinking(st.sessions[sid]));
  const views = VIEW_MODES.filter((m) => m.id !== 'thinking' || hasThoughts);
  const [at, setAt] = useState({ x: 0, y: 0 });
  // The picker is a fallback: the host's `personas` signal keeps the list fresh while the menu is open.
  useEffect(() => {
    if (open && !personas.length) void loadPersonas();
  }, [open, personas.length]);
  const onClick = (e: MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    // A keyboard "click" has no pointer position.
    setAt(e.detail === 0 ? { x: rect.left, y: rect.bottom } : { x: e.clientX, y: e.clientY });
    setOpen(true);
  };
  return (
    <>
      {children({ onClick })}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={0} className="w-60" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DropdownMenuItem onSelect={onRename}>{t('main.rename')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copyText(meta.cwd)}>
            {t(meta.worktree ? 'main.copyWorktreePath' : 'main.copyFolderPath')}
          </DropdownMenuItem>
          <OpenInSubmenu id={sid} />
          <DropdownMenuItem onSelect={() => void exportHtml(sid)}>{t('main.exportHtml')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex justify-between text-xs text-muted-foreground">
            {t('main.transcriptView')}
            <span>{viewHint}</span>
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={view} onValueChange={(v) => setViewMode(v as ViewMode)}>
            {views.map((m) => (
              <DropdownMenuRadioItem key={m.id} value={m.id} title={m.desc}>
                {m.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">{t('main.outputStyle')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={meta.outputStyle} onValueChange={(v) => setOutputStyle(v as OutputStyle)}>
            {OUTPUT_STYLE_INFO.map((o) => (
              <DropdownMenuRadioItem key={o.id} value={o.id} title={o.desc}>
                {o.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <UserRoundIcon className="size-4" />
              {t('personas.label')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-56">
              <DropdownMenuRadioGroup
                value={meta.personaId ?? ''}
                onValueChange={(v) => void setSessionPersona(sid, v || null)}
              >
                <DropdownMenuRadioItem value="">{t('personas.none')}</DropdownMenuRadioItem>
                {personas.map((p) => (
                  <DropdownMenuRadioItem key={p.id} value={p.id}>
                    <span className="truncate">{p.name.trim() || t('personas.untitled')}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={showPersonas}>{t('personas.manage')}</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void archiveSession(sid)}>{t('main.archive')}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => void deleteSession(sid)}>
            {t('main.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The icon in front of the title says where a Code session runs: a worktree or the project folder itself. */
function SessionIcon({ meta }: { meta: SessionMeta }) {
  const t = useT();
  const cls = 'size-4 shrink-0 text-muted-foreground';
  if (meta.kind === 'chat')
    return (
      <span className="flex shrink-0 items-center p-1.5">
        <MessageSquareIcon className={cls} />
      </span>
    );
  if (meta.kind === 'work')
    return (
      <span className="flex shrink-0 items-center p-1.5">
        <FolderIcon className={cls} />
      </span>
    );
  const isWorktree = meta.worktree || !!meta.external;
  const Icon = isWorktree ? GitForkIcon : LaptopIcon;
  return (
    <span
      className="no-drag flex shrink-0 cursor-default items-center p-1.5 select-none"
      title={t('main.envTip', { env: t(isWorktree ? 'main.envWorktree' : 'main.envLocal'), path: meta.cwd })}
    >
      <Icon className={cls} />
    </span>
  );
}

/** Project and branch of a Code session; the tooltip has the base branch. */
function SessionBranch({ meta }: { meta: SessionMeta }) {
  const t = useT();
  const prHidden = useApp((st) => st.sessions[meta.id]?.prHidden ?? false);
  return (
    <span
      className="hidden min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground @lg:flex"
      title={t('main.branchTip', { branch: meta.branch ?? '-', base: meta.baseBranch ?? '-' })}
    >
      <span className={cn('shrink-0', meta.branch && 'hidden @xl:inline')}>{fname(meta.projectPath)}</span>
      {meta.branch && (
        <>
          <GitBranchIcon className="size-3 shrink-0" />
          <span className="truncate">{meta.branch}</span>
        </>
      )}
      {prHidden && (
        <button
          className="no-drag shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground"
          title={t('main.showPrBar')}
          aria-label={t('main.showPrBar')}
          onClick={() => updateSession(meta.id, (v) => void (v.prHidden = false))}
        >
          <EyeIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

/** The persona card the session adopted, when the store still knows it. */
function PersonaBadge({ id }: { id: string }) {
  const t = useT();
  const persona = useApp((st) => (st.personas ?? []).find((p) => p.id === id));
  if (!persona) return null;
  return (
    <span
      className="flex max-w-40 items-center gap-1 truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
      title={persona.description.trim() || t('personas.label')}
    >
      <UserRoundIcon className="size-3 shrink-0" />
      <span className="truncate">{persona.name.trim() || t('personas.untitled')}</span>
    </span>
  );
}

function Header({ sid, title }: { sid?: string; title?: string }) {
  const t = useT();
  const collapsed = useApp((st) => st.sidebarCollapsed);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const meta = useApp((st) => (sid ? st.sessions[sid]?.meta : undefined));
  const workspace = useApp(
    useShallow((st) => {
      const session = sid ? st.sessions[sid] : undefined;
      if (!session) return { hasTabs: false, visible: false };
      const hasTabs = openWorkspaceTabs(session, canTerminal).length > 0;
      return { hasTabs, visible: hasTabs && !session.workspaceHidden };
    }),
  );
  const work = meta?.kind === 'work';
  // Chat has no workspace, so it has no dock to toggle.
  const chat = meta?.kind === 'chat';
  const hasWorkspaceTabs = workspace.hasTabs;
  const workspaceVisible = workspace.visible;
  return (
    <header
      className={cn(
        'app-drag @container flex h-11 shrink-0 items-center gap-1 px-3',
        collapsed && isMac && 'pl-[84px]',
      )}
    >
      {collapsed && <SidebarToggle />}
      {meta && sid ? (
        <>
          {renamingId === meta.id ? (
            <span className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-sm font-medium">
              <SessionIcon meta={meta} />
              <InlineEdit
                value={meta.title}
                ariaLabel={t('main.rename')}
                maxLength={MAX_SESSION_TITLE}
                className="w-56"
                onCommit={(next) => {
                  setRenamingId(null);
                  void setSessionTitle(meta.id, next);
                }}
                onCancel={() => setRenamingId(null)}
              />
            </span>
          ) : (
            <span className="flex min-w-0 items-center text-sm font-medium">
              <SessionIcon meta={meta} />
              <span
                className="no-drag flex min-w-0 cursor-text items-center rounded-md px-1.5 py-1 hover:bg-accent"
                title={t('main.rename')}
                onDoubleClick={() => setRenamingId(meta.id)}
              >
                <span className="truncate">{meta.title}</span>
              </span>
              <SessionMenu sid={sid} meta={meta} onRename={() => setRenamingId(meta.id)}>
                {(trigger) => (
                  <button
                    {...trigger}
                    aria-label={t('main.sessionMenu')}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <ChevronDownIcon className="size-3.5" />
                  </button>
                )}
              </SessionMenu>
            </span>
          )}
          {work ? (
            <span className="truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {meta.scratch ? t('main.tempWorkspace') : fname(meta.projectPath)}
            </span>
          ) : meta.kind === 'code' ? (
            <SessionBranch meta={meta} />
          ) : null}
          {meta.personaId && <PersonaBadge id={meta.personaId} />}
          <span className="flex-1" />
          <SessionOverview key={meta.id} sid={meta.id} />
          {!chat && (
            <IconBtn
              title={t(workspaceVisible ? 'panel.hideWorkspace' : 'panel.showWorkspace')}
              className="no-drag aria-expanded:bg-accent aria-expanded:text-foreground"
              aria-expanded={workspaceVisible}
              aria-controls={hasWorkspaceTabs ? WORKSPACE_PANEL_ID : undefined}
              onClick={() => (hasWorkspaceTabs ? toggleWorkspaceVisibility(meta.id) : openNewWorkspaceTab(meta.id))}
              onPointerEnter={preloadWorkspace}
              onFocus={preloadWorkspace}
            >
              <PanelRightIcon className="size-4" aria-hidden />
            </IconBtn>
          )}
        </>
      ) : (
        <span className="px-2 text-sm text-muted-foreground">
          {title ??
            (useApp.getState().view === 'work'
              ? t(useApp.getState().welcomeKind === 'work' ? 'main.newTask' : 'chat.new')
              : t('main.newSession'))}
        </span>
      )}
      <WindowControls target="main" />
    </header>
  );
}

// ------------------------------------------------------------ welcome screens

function CodeWelcome() {
  const t = useT();
  const progress = useApp((st) => st.prImport);
  const stage = progress && 'stage' in progress ? progress.stage : null;
  const error = progress && 'error' in progress ? progress.error : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6">
        <h1 className="flex items-center gap-3 font-serif text-3xl font-normal tracking-tight">
          <span className="spark size-6!" aria-hidden />
          {t('main.letsBuild')}
        </h1>
        <div className="flex w-full max-w-sm flex-col items-center">
          <button
            type="button"
            className="rounded-md surface-flat px-3 py-1.5 text-sm enabled:hover:bg-accent disabled:opacity-60"
            disabled={stage !== null}
            onClick={() => void startFromPr()}
          >
            {t('prstart.label')}
          </button>
          <div role="status" className="mt-2 flex items-center gap-2 text-sm text-muted-foreground empty:mt-0">
            {stage && stage !== 'input' && (
              <>
                {stage === 'folder' ? (
                  <FolderIcon aria-hidden className="size-4 shrink-0" />
                ) : (
                  <LoaderCircleIcon aria-hidden className="size-4 shrink-0 text-primary motion-safe:animate-spin" />
                )}
                {t(`prstart.stage.${stage}`)}
              </>
            )}
          </div>
          {error !== null && (
            <div
              role="alert"
              className="mt-2 flex w-full items-start gap-2 rounded-lg surface-flat bg-card px-3 py-2 text-sm"
            >
              <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="min-w-0">
                <div className="font-medium">{t('prstart.failed')}</div>
                <div className="break-words text-muted-foreground">{error}</div>
              </div>
            </div>
          )}
        </div>
        <Inbox />
      </div>
      <CodeComposer />
    </div>
  );
}

/** Ideas drawn from the recent Work sessions; the fixed ones show until (or unless) the model has some. */
function WorkIdeas() {
  const t = useT();
  const enabled = useApp((st) => st.settings.workIdeas !== false);
  const [written, setIdeas] = useState<readonly WorkIdea[] | null>(null);
  const ideas = written ?? workIdeas();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void call('sessions:workIdeas')
      .then((list) => live && list && setIdeas(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled]);
  if (!enabled) return null;
  return (
    <div className="mt-8">
      <div className="mb-2 text-sm text-muted-foreground">{t('main.ideasForYou')}</div>
      <div className="grid gap-2 sm:grid-cols-3">
        {ideas.map((idea) => (
          <button
            key={idea.label}
            onClick={() => drafts.setText(welcomeDraftKey(), idea.prompt)}
            className="rounded-xl surface-flat bg-card px-3.5 py-3 text-left text-sm hover:bg-accent"
          >
            {idea.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The Chat side's landing page: the conversation is the whole task, so there is no folder to pick. */
function ChatWelcome() {
  const t = useT();
  const h = new Date().getHours();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-16">
      <div className="w-full max-w-2xl">
        <h1 className="mb-8 flex items-center justify-center gap-3 font-serif text-4xl font-normal tracking-tight">
          <span className="spark size-7!" aria-hidden />
          {h < 5 || h >= 22 ? t('main.stillUp') : t('main.youreHere')}
        </h1>
        <CodeComposer chat />
      </div>
    </div>
  );
}

function WorkWelcome() {
  const t = useT();
  const h = new Date().getHours();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-16">
      <div className="w-full max-w-2xl">
        <h1 className="mb-8 flex items-center justify-center gap-3 font-serif text-4xl font-normal tracking-tight">
          <span className="spark size-7!" aria-hidden />
          {h < 5 || h >= 22 ? t('main.stillUp') : t('main.youreHere')}
        </h1>
        <WorkComposer />
        <WorkIdeas />
        <RecentArtifacts />
      </div>
    </div>
  );
}

// ------------------------------------------------------------ thread

/** Render the submitted draft without inventing a session id for controls that need a live host session. */
function CreatingThread({ preview }: { preview: NonNullable<AppState['creating']> }) {
  const t = useT();
  const draft = useDrafts((st) => (preview.kind === 'draft' ? st.drafts[preview.key] : undefined));
  const text = preview.kind === 'task' ? preview.prompt : draft?.text;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[786px] flex-col gap-4 px-6 pt-6 pb-4">
        <div className="flex flex-col items-end gap-1.5">
          {draft && <AttachmentTiles attachments={draft.attachments} />}
          {draft && <ContextCards references={draft.references.filter((ref) => !ref.token)} />}
          {text && (
            <div
              data-selectable
              className="max-w-[85%] rounded-2xl bg-user-bubble px-4 py-2.5 break-words whitespace-pre-wrap"
            >
              {text}
            </div>
          )}
        </div>
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <span aria-hidden className="spark spin" />
          {t('transcript.setupRunning')}
        </div>
      </div>
    </div>
  );
}

/** How long the right dock takes to hand its width to the conversation (and to take it back). */
const WORKSPACE_ANIM_MS = 220;
/** How long the minutes page takes to animate out before it leaves the layout. */
const MINUTES_EXIT_MS = 220;

/**
 * Open and close the right dock through its width (see the `data-workspace-split` rules in
 * globals.css): the panel's flex-grow animates, so the conversation on its left compresses and expands
 * with it instead of snapping. A panel that is already open renders at once (its content may want
 * focus); a closing one stays in the split at zero width until the transition ends, then leaves it.
 */
function useDockVisibility(open: boolean) {
  /** Kept rendered while closing, so the width can animate before the panel leaves the layout. */
  const [held, setHeld] = useState(open);
  /** Forced to zero width: the first frame of an opening, or all of a closing. */
  const [closed, setClosed] = useState(!open);
  const heldRef = useRef(open);
  const raf = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const forceClosed = (value: boolean) => setClosed(value);

  useEffect(() => {
    if (open) {
      clearTimeout(timer.current);
      // Staying held while open is what lets the next close render before its removal.
      heldRef.current = true;
      setHeld(true);
      return () => clearTimeout(timer.current);
    }
    // Already removed from the layout: nothing to animate.
    if (!heldRef.current) return;
    forceClosed(true);
    if (prefersReducedMotion()) {
      heldRef.current = false;
      setHeld(false);
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      heldRef.current = false;
      setHeld(false);
    }, WORKSPACE_ANIM_MS + 40);
    return () => clearTimeout(timer.current);
    // `closed`/`held` change only through the setters above; a requested open/close is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Opening: the panel is committed at zero width first, then released, so flex-grow has a start value.
  useEffect(() => {
    if (!open || !closed) return;
    const first = requestAnimationFrame(() => {
      raf.current = requestAnimationFrame(() => forceClosed(false));
    });
    raf.current = first;
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(raf.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, closed]);

  return { render: open || held, closed };
}

function useWorkspaceShell(sid: string) {
  return useApp(
    useShallow((st) => {
      const s = st.sessions[sid];
      if (!s) return undefined;
      const shell: WorkspaceTabsSource & Pick<SessionView, 'workspaceHidden' | 'workspaceExpanded'> = {
        meta: s.meta,
        panels: s.panels,
        detail: s.detail,
        sessionInfoOpen: s.sessionInfoOpen,
        sideTabs: s.sideTabs,
        workspaceResources: s.workspaceResources,
        workspaceNewOpen: s.workspaceNewOpen,
        workspaceTabOrder: s.workspaceTabOrder,
        workspaceHidden: s.workspaceHidden,
        workspaceExpanded: s.workspaceExpanded,
      };
      return shell;
    }),
  );
}

/** The transcript and its dock subscribe to the live session themselves; the thread shell above them does not. */
function TranscriptSession({ sid }: { sid: string }) {
  const s = useApp((st) => st.sessions[sid]);
  return s ? <Transcript s={s} /> : null;
}

function AskDockSession({ sid }: { sid: string }) {
  const item = useApp((st) => {
    const s = st.sessions[sid];
    if (!s?.waiting) return undefined;
    return s.items.find((i): i is ItemOf<'ask'> => i.kind === 'ask' && !i.resolved && !!i.requestId);
  });
  return item ? <AskDock sid={sid} item={item} /> : null;
}

function WorkspaceSession({ sid, tabs }: { sid: string; tabs: WorkspaceTab[] }) {
  const s = useApp((st) => st.sessions[sid]);
  if (!s) return null;
  return (
    <Suspense fallback={<WorkspaceLoader />}>
      <Workspace s={s} tabs={tabs} />
    </Suspense>
  );
}

function Thread({ sid }: { sid: string }) {
  const shell = useWorkspaceShell(sid);
  const browserApproval = useBrowserTaskApproval(sid);
  const tabs = shell ? openWorkspaceTabs(shell, canTerminal) : [];
  const hidden = shell?.workspaceHidden ?? false;
  const dock = useDockVisibility(!hidden && tabs.length > 0);
  // Kept through the close transition, so an expanded workspace fades out instead of jumping into the split.
  const expanded = dock.render && (shell?.workspaceExpanded ?? false);
  // The conversation/workspace split belongs to the session, so switching back restores it.
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: `${sid}:thread` });
  if (!shell) return null;
  const conversation = (
    <div className="relative flex h-full min-w-0 flex-col">
      <TranscriptSession sid={sid} />
      <AskDockSession sid={sid} />
      <BrowserTaskDock sid={sid} approval={browserApproval} />
      <TaskDock sid={sid} />
      <CodeComposer />
    </div>
  );
  // Keep the split mounted while the last tab closes, so its width can animate away like the
  // header's hide button; `dock.render` drops it once that transition has ended.
  // A hidden dock with tabs still open stays in the layout (like before), so restoring it does not
  // remount the panels; only a finished close with no tabs left gives the space back.
  if (!tabs.length && !dock.render) return <div className="min-h-0 flex-1">{conversation}</div>;
  return (
    <ResizablePanelGroup
      orientation="horizontal"
      id={`${sid}:thread`}
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
      className="relative"
      data-workspace-split=""
    >
      <ResizablePanel id="conversation" minSize={320} inert={expanded}>
        {conversation}
      </ResizablePanel>
      <ResizableHandle
        className={cn('bg-transparent', expanded && 'invisible')}
        disabled={expanded || hidden}
        hidden={!dock.render}
      />
      {/* The dock keeps its place in the split while its width animates away, then leaves the layout. */}
      <ResizablePanel
        id={WORKSPACE_PANEL_ID}
        minSize={220}
        defaultSize="48%"
        hidden={!dock.render}
        inert={hidden}
        data-dock=""
        data-closed={dock.closed ? '' : undefined}
        style={{ overflow: 'hidden' }}
      >
        {/* Full width without moving or remounting the tab contents, or changing the saved split. */}
        <div
          className={cn(
            'h-full p-1 pb-2 transition-opacity duration-200 ease-out motion-reduce:transition-none',
            hidden && 'opacity-0',
            expanded && 'absolute inset-0 z-20 bg-background',
          )}
        >
          <WorkspaceSession sid={sid} tabs={tabs} />
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

export function Main() {
  const t = useT();
  const sessionId = useCurrentSessionId();
  const view = useApp((st) => st.view);
  /**
   * Switching sides repaints the sidebar at once and leaves this pane behind a placeholder for a
   * couple of frames: mounting the other conversation (or unmounting the previous one) is the slow
   * part, and without the pause the whole window would stall before even the tab changed.
   */
  const [shownView, setShownView] = useState(view);
  const switching = view !== shownView;
  const targetHeavy = useApp((st) => {
    const s = st.current ? st.sessions[st.current] : undefined;
    return !!s && (s.loaded || s.items.length > 0);
  });
  const wasHeavy = useRef(false);
  useEffect(() => {
    if (!switching) wasHeavy.current = targetHeavy;
  }, [switching, targetHeavy]);
  const heavySwitch = switching && (targetHeavy || wasHeavy.current);
  /** The pane of the view being left, kept mounted under the placeholder so its unmount cannot
   *  delay the sidebar's repaint; it is replaced in the frame that mounts the new one. */
  const heldPane = useRef<ReactNode>(null);
  useEffect(() => {
    if (!switching) return;
    if (!heavySwitch) {
      setShownView(view);
      return;
    }
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setShownView(view));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [switching, heavySwitch, view]);
  const creating = useApp((st) => st.creating);
  const welcomeKind = useApp((st) => st.welcomeKind);
  const customize = useApp((st) => st.customize);
  const mcpPage = useApp((st) => st.mcpPage);
  const scheduled = useApp((st) => st.scheduled);
  const archived = useApp((st) => st.archived);
  const activity = useApp((st) => st.activity);
  const artifacts = useApp((st) => st.artifacts);
  const projects = useApp((st) => st.workProjects);
  const personasPage = useApp((st) => st.personasPage);
  const knowledgePage = useApp((st) => st.knowledgePage);
  const minutesPage = useApp((st) => st.minutesPage);
  const [leavingMinutes, setLeavingMinutes] = useState(false);
  const [prevMinutesPage, setPrevMinutesPage] = useState(minutesPage);
  if (prevMinutesPage !== minutesPage) {
    setPrevMinutesPage(minutesPage);
    if (minutesPage) setLeavingMinutes(false);
    else if (!prefersReducedMotion()) setLeavingMinutes(true);
  }
  useEffect(() => {
    if (!leavingMinutes) return;
    const timer = window.setTimeout(() => setLeavingMinutes(false), MINUTES_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [leavingMinutes]);
  const pluginPage = useApp((st) => st.pluginPage);
  const plugins = useApp((st) => st.plugins);
  // The plugin page's title is the plugin's own (its manifest names it); the others have a fixed one.
  const [pluginId, pluginPageId] = (pluginPage ?? '').split(':');
  const pluginTitle = plugins
    .find((p) => p.id === pluginId)
    ?.contributions.pages.find((p) => p.id === pluginPageId)?.title;
  const title = mcpPage
    ? t('page.mcp')
    : customize
      ? t('page.customize')
      : scheduled
        ? t('page.scheduled')
        : archived
          ? t('page.archived')
          : activity
            ? t('page.activity')
            : artifacts
              ? t('page.artifacts')
              : projects
                ? t('page.projects')
                : personasPage
                  ? t('page.personas')
                  : knowledgePage
                    ? t('page.knowledge')
                    : minutesPage
                      ? t('page.minutes')
                      : pluginPage
                        ? pluginTitle
                        : undefined;
  const page = mcpPage ? (
    <McpPage />
  ) : customize ? (
    <CustomizePage />
  ) : scheduled ? (
    <ScheduledPage />
  ) : archived ? (
    <ArchivedPage />
  ) : activity ? (
    <ActivityPage />
  ) : artifacts ? (
    <ArtifactsPage />
  ) : projects ? (
    <ProjectsPage />
  ) : personasPage ? (
    <PersonasPage />
  ) : knowledgePage ? (
    <KnowledgePage />
  ) : pluginPage ? (
    <PluginPage />
  ) : null;
  const pane = page ? (
    <Suspense fallback={<PaneLoader />}>{page}</Suspense>
  ) : sessionId ? (
    <Thread key={sessionId} sid={sessionId} />
  ) : creating ? (
    <CreatingThread preview={creating} />
  ) : view === 'work' ? (
    welcomeKind === 'work' ? (
      <WorkWelcome />
    ) : (
      <ChatWelcome />
    )
  ) : (
    <CodeWelcome />
  );
  // A stable render remembers its pane; a switch keeps rendering that one until the new pane's
  // commit, so the sidebar and the star paint before anything is mounted or unmounted.
  if (!switching) heldPane.current = pane;
  const minutesPane = (
    <Suspense fallback={<PaneLoader />}>
      <MinutesPage />
    </Suspense>
  );
  // Clipped at the pane edges: the minutes exit animation translates its absolutely positioned
  // copy past the bottom, which would otherwise trigger the resizable panel's overflow-auto
  // scrollbar and shift the whole pane sideways for the duration of the animation.
  return (
    <main className="flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <Header sid={page ? undefined : (sessionId ?? undefined)} title={title} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {minutesPage ? (
          <div key="page-minutes" className="flex min-h-0 flex-1 flex-col">
            {minutesPane}
          </div>
        ) : leavingMinutes ? (
          <>
            <div
              key="page-minutes"
              aria-hidden
              className="minutes-page-leave pointer-events-none absolute inset-0 z-20 flex min-h-0 flex-col overflow-hidden bg-background"
            >
              {minutesPane}
            </div>
            {heavySwitch ? (
              <>
                {heldPane.current}
                <div aria-hidden className="absolute inset-0 z-10 grid place-items-center bg-background">
                  <span className="spark switch-spark" />
                </div>
              </>
            ) : (
              pane
            )}
          </>
        ) : heavySwitch ? (
          <>
            {heldPane.current}
            <div aria-hidden className="absolute inset-0 z-10 grid place-items-center bg-background">
              <span className="spark switch-spark" />
            </div>
          </>
        ) : (
          pane
        )}
      </div>
    </main>
  );
}
