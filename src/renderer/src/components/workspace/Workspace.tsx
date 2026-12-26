import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  BotIcon,
  FileDiffIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  InfoIcon,
  ListChecksIcon,
  Maximize2Icon,
  MessageSquareIcon,
  Minimize2Icon,
  PlusIcon,
  SquareTerminalIcon,
  XIcon,
} from 'lucide-react';
import { SideChatView } from '@/components/side/SideChat';
import { fname } from '@/lib/format';
import { bridge, canTerminal } from '@/lib/api';
import { WORKSPACE_WEB_PARTITION } from '@shared/workspace-web';
import { useT } from '@/lib/i18n';
import {
  closeDetail,
  closeNewWorkspaceTab,
  closeWorkspaceResource,
  openNewWorkspaceTab,
  openWorkspaceWebLink,
  reorderWorkspaceTab,
  selectWorkspaceTab,
  togglePanel,
  toggleSessionInfo,
  toggleWorkspaceExpanded,
} from '@/store/actions';
import {
  isSideChatTab,
  isWorkspaceResource,
  selectedWorkspaceTab,
  sideChatId,
  workspacePanelTabs,
  type WorkspaceTabEdge,
} from '@/store/layout';
import { createSide, hideSide, reportSideError, useSideList } from '@/store/side';
import { SessionInfo, sideChatLabel } from './SessionOverview';
import type { SessionView, WorkspaceTab } from '@/store/types';
import { IconBtn } from './PanelToolbar';
import { WorkPanel, DetailPanel, DiffPanel, FilesPanel, PreviewPanel, TasksPanel, WorkspaceFilePanel } from './Panels';
import { NewWorkspaceTab } from './NewWorkspaceTab';
import { WorkspaceBrowser } from './WorkspaceBrowser';
import { WorkspaceArtifact } from './WorkspaceArtifact';
import { BrowserTaskPane } from './BrowserTaskPane';
import { TerminalPanel } from './TerminalPanel';

const TABS = {
  progress: { label: 'progress.title', icon: ListChecksIcon, Panel: WorkPanel },
  tasks: { label: 'tasks.title', icon: BotIcon, Panel: TasksPanel },
  diff: { label: 'panel.changes', icon: FileDiffIcon, Panel: DiffPanel },
  preview: { label: 'panel.preview', icon: GlobeIcon, Panel: PreviewPanel },
  files: { label: 'panel.files', icon: FolderIcon, Panel: FilesPanel },
  terminal: { label: 'main.terminal', icon: SquareTerminalIcon, Panel: TerminalPanel },
  detail: { label: 'panel.details', icon: FileIcon, Panel: DetailPanel },
  sessionInfo: { label: 'overview.title', icon: InfoIcon, Panel: SessionInfo },
} as const;

const CODE_TABS = ['tasks', 'terminal', 'diff', 'preview', 'files'] as const;
const WORK_TABS = ['progress', 'tasks'] as const;
/** A chat has no repository and no folder to browse: only its own summary opens on the right. */
const CHAT_TABS = [] as const;
const WORKSPACE_TAB_DRAG_TYPE = 'application/x-pi-workspace-tab';

type PanelRenderer = (s: SessionView, visible: boolean) => ReactNode;

/**
 * Keeps every tab mounted while letting only the visible one follow session updates.
 * A hidden tab renders the session it last showed and catches up when it is activated again.
 */
const PanelBoundary = memo(
  function PanelBoundary({ s, visible, render }: { s: SessionView; visible: boolean; render: PanelRenderer }) {
    const shown = useRef(s);
    useEffect(() => {
      if (visible) shown.current = s;
    }, [visible, s]);
    return <>{render(visible ? s : shown.current, visible)}</>;
  },
  (prev, next) => {
    if (prev.visible !== next.visible) return false;
    if (!next.visible) return true;
    return prev.s === next.s && prev.render === next.render;
  },
);

export function NewWorkspaceTabButton({ sid }: { sid: string }) {
  const t = useT();
  return (
    <IconBtn title={t('panel.newWorkspaceTab')} className="mx-1 self-center" onClick={() => openNewWorkspaceTab(sid)}>
      <PlusIcon className="size-4" aria-hidden />
    </IconBtn>
  );
}

const CHOICE_CLASS =
  'flex min-w-0 items-center gap-2 rounded-lg surface-flat px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50';

function WorkspaceChoices({ s, tabs }: { s: SessionView; tabs: WorkspaceTab[] }) {
  const t = useT();
  const sid = s.meta.id;
  const choices = [
    ...(s.meta.kind === 'work' ? WORK_TABS : s.meta.kind === 'chat' ? CHAT_TABS : CODE_TABS),
    'sessionInfo',
  ] as const;
  const openingSide = useRef(false);
  async function addSide() {
    if (openingSide.current) return;
    openingSide.current = true;
    try {
      await createSide(sid);
      closeNewWorkspaceTab(sid);
    } catch (error) {
      reportSideError(error);
    } finally {
      openingSide.current = false;
    }
  }
  return (
    <>
      {choices
        .filter((tab) => !tabs.includes(tab) && (tab !== 'terminal' || canTerminal))
        .map((tab) => {
          const { icon: Icon, label } = TABS[tab];
          return (
            <button
              key={tab}
              type="button"
              className={CHOICE_CLASS}
              onClick={() => {
                if (tab === 'sessionInfo') toggleSessionInfo(sid, true);
                else togglePanel(sid, tab, true);
                closeNewWorkspaceTab(sid);
              }}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">{t(label)}</span>
            </button>
          );
        })}
      <button type="button" className={CHOICE_CLASS} onClick={() => void addSide()}>
        <MessageSquareIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{t('side.new')}</span>
      </button>
    </>
  );
}

/** One dock for all open panels. Switching tabs hides their contents without unmounting them. */
export function Workspace({ s, tabs }: { s: SessionView; tabs: WorkspaceTab[] }) {
  const t = useT();
  const prefix = useId();
  const sid = s.meta.id;
  const active = selectedWorkspaceTab(s, tabs);
  const { chats } = useSideList(sid, s.sideTabs.length > 0);
  const list = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<WorkspaceTab, HTMLButtonElement>());
  const draggedTab = useRef<WorkspaceTab | null>(null);
  const [insertion, setInsertion] = useState<{ tab: WorkspaceTab; edge: WorkspaceTabEdge } | null>(null);
  const focusAfterMove = useRef<WorkspaceTab | null>(null);

  useEffect(
    () =>
      bridge.on('preview:open', ({ partition, url, disposition }) => {
        if (partition.startsWith(WORKSPACE_WEB_PARTITION)) {
          openWorkspaceWebLink(sid, partition, url, disposition === 'background-tab');
        }
      }),
    [sid],
  );

  useLayoutEffect(() => {
    const tab = focusAfterMove.current;
    if (!tab) return;
    focusAfterMove.current = null;
    const button = buttons.current.get(tab);
    button?.focus();
    button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [s.workspaceTabOrder]);

  useEffect(() => {
    if (s.workspaceHidden) return;
    const selected = list.current?.querySelector('[data-state="active"]');
    selected?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active, s.workspaceHidden, tabs.length, t]);

  function close(tab: WorkspaceTab, moveFocus: boolean) {
    const index = tabs.indexOf(tab);
    const target = tab === active ? (tabs[index + 1] ?? tabs[index - 1]) : active;
    if (isSideChatTab(tab)) hideSide(sid, sideChatId(tab));
    else if (tab === 'detail') closeDetail(sid);
    else if (tab === 'sessionInfo') toggleSessionInfo(sid, false);
    else if (tab === 'new') closeNewWorkspaceTab(sid);
    else if (isWorkspaceResource(tab)) closeWorkspaceResource(sid, tab);
    else togglePanel(sid, tab, false);
    if (!moveFocus) return;
    if (target) buttons.current.get(target)?.focus();
    else requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-composer-input]')?.focus());
  }

  function finishDrag() {
    draggedTab.current = null;
    setInsertion(null);
  }

  function insertionEdge(event: DragEvent<HTMLDivElement>): WorkspaceTabEdge {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return event.clientX < left + width / 2 ? 'before' : 'after';
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: WorkspaceTab) {
    const index = tabs.indexOf(tab);
    if (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      if (step) {
        event.preventDefault();
        const target = tabs[index + step];
        if (target) {
          focusAfterMove.current = tab;
          reorderWorkspaceTab(sid, tab, target, step < 0 ? 'before' : 'after');
        }
        return;
      }
    }
    const next =
      event.key === 'ArrowLeft'
        ? tabs[(index - 1 + tabs.length) % tabs.length]
        : event.key === 'ArrowRight'
          ? tabs[(index + 1) % tabs.length]
          : event.key === 'Home'
            ? tabs[0]
            : event.key === 'End'
              ? tabs.at(-1)
              : undefined;
    if (next) {
      event.preventDefault();
      selectWorkspaceTab(sid, next);
      buttons.current.get(next)?.focus();
    } else if (event.key === 'Delete') {
      event.preventDefault();
      close(tab, true);
    }
  }

  return (
    <section
      data-slot="workspace"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg surface-flat bg-card"
    >
      <div className="panel-tabs">
        <div ref={list} role="tablist" aria-label={t('main.panels')} className="flex min-w-0 flex-1 overflow-x-auto">
          {tabs.map((tab) => {
            let Icon: typeof FileIcon;
            let label: string;
            let title: string | undefined;
            if (isSideChatTab(tab)) {
              const index = chats.findIndex((chat) => chat.id === sideChatId(tab));
              Icon = MessageSquareIcon;
              label = sideChatLabel(t, chats[index], index);
            } else if (isWorkspaceResource(tab)) {
              const resource = s.workspaceResources.find((resource) => resource.id === tab);
              if (!resource) return null;
              Icon = resource.kind === 'web' || resource.kind === 'browser-task' ? GlobeIcon : FileIcon;
              if (resource.kind === 'artifact') label = title = resource.title;
              else if (resource.kind === 'browser-task') {
                title = resource.task.origin;
                label = t('browserTask.title');
              } else {
                title = resource.kind === 'file' ? resource.detail.path : resource.url;
                label = resource.kind === 'file' ? fname(resource.detail.path) : new URL(resource.url).host;
              }
            } else if (tab === 'new') {
              Icon = PlusIcon;
              label = t('panel.newTab');
            } else {
              Icon = TABS[tab].icon;
              label = t(
                tab === 'detail' && s.detail?.type === 'plan'
                  ? 'plan.title'
                  : tab === 'detail' && s.detail?.type === 'compression'
                    ? 'compact.summaryTitle'
                    : TABS[tab].label,
              );
            }
            const id = `${prefix}-${tab}`;
            return (
              <div
                key={tab}
                data-state={active === tab ? 'active' : 'inactive'}
                data-insert={insertion?.tab === tab ? insertion.edge : undefined}
                className="workspace-tab panel-tab gap-1 pr-1.5 pl-2.5"
                onDragStart={(event) => {
                  draggedTab.current = tab;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData(WORKSPACE_TAB_DRAG_TYPE, tab);
                  event.dataTransfer.setDragImage(event.currentTarget, 16, 16);
                }}
                onDragOver={(event) => {
                  if (!draggedTab.current || draggedTab.current === tab) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  const edge = insertionEdge(event);
                  setInsertion((current) => (current?.tab === tab && current.edge === edge ? current : { tab, edge }));
                }}
                onDragLeave={(event) => {
                  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                  setInsertion((current) => (current?.tab === tab ? null : current));
                }}
                onDrop={(event) => {
                  const source = draggedTab.current;
                  if (!source || source === tab) return;
                  event.preventDefault();
                  reorderWorkspaceTab(sid, source, tab, insertionEdge(event));
                  finishDrag();
                }}
              >
                <button
                  ref={(element) => {
                    if (element) buttons.current.set(tab, element);
                    else buttons.current.delete(tab);
                  }}
                  id={`${id}-tab`}
                  type="button"
                  role="tab"
                  aria-selected={active === tab}
                  aria-controls={`${id}-panel`}
                  aria-keyshortcuts={tabs.length > 1 ? 'Shift+ArrowLeft Shift+ArrowRight' : undefined}
                  tabIndex={active === tab ? 0 : -1}
                  title={title ?? label}
                  draggable={tabs.length > 1}
                  className="flex h-full min-w-0 items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&[draggable=true]]:cursor-grab"
                  onDragEnd={finishDrag}
                  onClick={() => selectWorkspaceTab(sid, tab)}
                  onKeyDown={(event) => onKeyDown(event, tab)}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span className="max-w-36 truncate">{label}</span>
                </button>
                <IconBtn
                  title={t('panel.closeTab', { name: label })}
                  className="size-5 rounded-sm"
                  onClick={(event) => close(tab, document.activeElement === event.currentTarget)}
                >
                  <XIcon className="size-3" />
                </IconBtn>
              </div>
            );
          })}
          <NewWorkspaceTabButton sid={sid} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5 px-1">
          <IconBtn
            title={t(s.workspaceExpanded ? 'panel.restoreWorkspace' : 'panel.expandWorkspace')}
            onClick={() => toggleWorkspaceExpanded(sid)}
          >
            {s.workspaceExpanded ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
          </IconBtn>
        </div>
      </div>
      {workspacePanelTabs(s, canTerminal).map((tab) => {
        const visible = !s.workspaceHidden && active === tab;
        let content: ReactNode;
        if (isSideChatTab(tab)) {
          content = (
            <PanelBoundary
              s={s}
              visible={visible}
              render={(_, shown) => <SideChatView sid={sid} chatId={sideChatId(tab)} mode="embedded" active={shown} />}
            />
          );
        } else if (tab === 'new') {
          content = (
            <PanelBoundary
              s={s}
              visible={visible}
              render={(current, shown) => (
                <NewWorkspaceTab
                  sid={sid}
                  cwd={current.meta.cwd}
                  active={shown}
                  choices={<WorkspaceChoices s={current} tabs={tabs} />}
                />
              )}
            />
          );
        } else if (isWorkspaceResource(tab)) {
          content = (
            <PanelBoundary
              s={s}
              visible={visible}
              render={(current, shown) => {
                const resource = current.workspaceResources.find((item) => item.id === tab);
                if (!resource) return null;
                return resource.kind === 'file' ? (
                  <WorkspaceFilePanel s={current} d={resource.detail} />
                ) : resource.kind === 'artifact' ? (
                  <WorkspaceArtifact id={resource.artifactId} />
                ) : resource.kind === 'browser-task' ? (
                  <BrowserTaskPane sid={sid} task={resource.task} visible={shown} />
                ) : (
                  <WorkspaceBrowser id={resource.id} url={resource.url} />
                );
              }}
            />
          );
        } else {
          const { Panel } = TABS[tab];
          content = <PanelBoundary s={s} visible={visible} render={(current) => <Panel s={current} />} />;
        }
        const id = `${prefix}-${tab}`;
        return (
          <div
            key={tab}
            id={`${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-tab`}
            data-slot="workspace-panel"
            data-tab={tab}
            hidden={active !== tab}
            className="min-h-0 min-w-0 flex-1"
          >
            {content}
          </div>
        );
      })}
    </section>
  );
}
