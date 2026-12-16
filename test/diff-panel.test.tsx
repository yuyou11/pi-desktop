// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitInfo,
  DiffBase,
  DiffComparison,
  FileChange,
  FileContent,
  OpenSessionResult,
  PrThread,
  SessionMeta,
} from '../src/shared/protocol';
import type { ReviewHandle, ReviewProps } from '../src/renderer/src/components/common/ReviewCodeView';
import type { PathTree } from '../src/renderer/src/components/workspace/PathTree';

const review = vi.hoisted(() => ({
  scrollToItem: vi.fn<(id: string) => void>(),
  scrollToLine: vi.fn<(id: string, line: number, side?: string) => void>(),
  focusThread: vi.fn<(thread: PrThread) => void>(),
}));

// The real menu, hooks, store, actions and lazy-content cache stay mounted.
// Only layout/virtualized viewers are replaced: jsdom cannot measure or run their workers.
vi.mock('react-resizable-panels', () => ({
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: () => {} }),
}));
vi.mock('../src/renderer/src/components/ui/resizable', () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({
    children,
    hidden,
    id,
    inert,
  }: {
    children: ReactNode;
    hidden?: boolean;
    id?: string;
    inert?: boolean;
  }) => (
    <div id={id} hidden={hidden} inert={inert}>
      {children}
    </div>
  ),
  ResizableHandle: ({ hidden }: { hidden?: boolean }) => <hr data-slot="resizable-handle" hidden={hidden} />,
}));
vi.mock('../src/renderer/src/components/common/ReviewCodeView', async () => {
  const { forwardRef, useEffect, useImperativeHandle } = await import('react');
  return {
    HEADER_TOGGLE_ATTR: 'data-header-toggle',
    ReviewCodeView: forwardRef<ReviewHandle, ReviewProps>(function Viewer(
      { items, threads = [], onNeed, renderPrefix, renderMetadata },
      ref,
    ) {
      useImperativeHandle(ref, () => review, []);
      useEffect(() => {
        const missing = items.filter((item) => item.kind === 'diff' && !item.ready).map((item) => item.id);
        if (missing.length) onNeed?.(missing);
      }, [items, onNeed]);
      return (
        <div data-testid="review" data-threads={threads.map((thread) => thread.id).join(',')}>
          {items.map((item) => (
            <article key={item.id} data-testid={`review:${item.path}`}>
              {renderPrefix?.(item)}
              <span>{item.path}</span>
              {renderMetadata?.(item)}
              {item.kind === 'file' && <pre data-testid={`file:${item.path}`}>{item.text}</pre>}
              {item.kind === 'diff' && item.ready && !item.collapsed && (
                <pre data-testid={`code:${item.path}`}>
                  {item.before} → {item.after}
                </pre>
              )}
            </article>
          ))}
        </div>
      );
    }),
  };
});
vi.mock('../src/renderer/src/components/workspace/PathTree', () => ({
  PathTree: ({ label, paths, selected, decorate, onOpen, snapshotOf, flat }: ComponentProps<typeof PathTree>) => (
    <nav aria-label={label} data-flat={!!flat}>
      {paths.map((path) => {
        const annotation = decorate?.(path);
        return (
          <div key={path}>
            <button data-selected={selected === path} onClick={() => onOpen(path)}>
              {path} {annotation && 'text' in annotation ? annotation.text : null}
            </button>
            <button onClick={() => snapshotOf?.(path)}>Snapshot {path}</button>
          </div>
        );
      })}
    </nav>
  ),
}));

const { Main } = await import('../src/renderer/src/components/layout/Main');
const { toolFromArgs } = await import('../src/renderer/src/lib/tools');
const { NewWorkspaceTabButton, Workspace } = await import('../src/renderer/src/components/workspace/Workspace');
const { DEFAULT_PANELS, openWorkspaceTabs, readWorkspaceTab, readWorkspaceTabOrder, writePanels, writeWorkspaceTab } =
  await import('../src/renderer/src/store/layout');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { getApp, setApp, updateSession, useApp } = await import('../src/renderer/src/store/app');
const { diffTarget, handleHostEvent, openFileRef, openPlan, openSession, requestFind } =
  await import('../src/renderer/src/store/actions');
const { useShortcuts } = await import('../src/renderer/src/lib/use-shortcuts');

const change = (path: string, status: FileChange['status'] = 'M'): FileChange => ({
  path,
  status,
  add: 2,
  del: 1,
  binary: false,
  rev: 'revision',
});
const commit: CommitInfo = {
  hash: 'c'.repeat(40),
  short: 'ccccccc',
  subject: 'Change app',
  author: 'Coder',
  date: '2026-01-01T00:00:00Z',
};
const thread: PrThread = {
  id: 'review-thread',
  path: 'src/app.ts',
  line: 1,
  side: 'new',
  resolved: false,
  outdated: false,
  comments: [],
};
let sequence = 0;
let id: string;
let branch: DiffComparison;
let lastCommit: DiffComparison;
let turn: DiffComparison;
let release: DiffComparison;
let commitFiles: FileChange[];
const host = async (channel: string, ...args: unknown[]): Promise<unknown> => {
  if (channel === 'sessions:diff') {
    const target = args[1] as DiffBase;
    return target.kind === 'lastTurn'
      ? turn
      : target.kind === 'lastCommit'
        ? lastCommit
        : target.ref === 'release'
          ? release
          : branch;
  }
  if (channel === 'sessions:changeContent') {
    const [, path, hash, base] = args;
    return {
      before: `${hash || base}:before:${path}`,
      after: `${hash || base}:after:${path}`,
      binary: false,
    } satisfies FileContent;
  }
  if (channel === 'sessions:commitChanges') return commitFiles;
  if (channel === 'sessions:changes')
    return {
      repo: true,
      files: branch.files,
      state: { dirty: [], ahead: 0, behind: 0, baseBehind: 0, base: null, upstream: null },
    };
  if (channel === 'git:branchBases') return ['main', 'release'].map((name) => ({ ...commit, name }));
  if (channel === 'sessions:prThreads') return [];
  if (channel === 'sessions:files') return ['src/app.ts'];
  if (channel === 'sessions:readFile') return 'file contents';
  if (channel === 'app:openTargets') return [];
  throw new Error(`Unexpected host call: ${channel}`);
};

function MountedPanel() {
  useShortcuts();
  const s = useApp((state) => state.sessions[id]);
  const tabs = openWorkspaceTabs(s, true);
  return (
    <TooltipProvider>
      {tabs.length ? <Workspace s={s} tabs={tabs} /> : <NewWorkspaceTabButton sid={id} />}
    </TooltipProvider>
  );
}
const since = () => screen.getByRole('button', { name: 'Compare against…' });
const fileRow = (path: string) =>
  within(screen.getByRole('navigation', { name: 'Changed files' })).getByRole('button', {
    name: new RegExp(`^${path} `),
  });
function newWorkspaceTab() {
  fireEvent.click(screen.getByRole('button', { name: 'New workspace tab' }));
  return screen.getByRole('tabpanel', { name: 'New tab' });
}
async function addWorkspaceTab(name: string) {
  fireEvent.click(await within(newWorkspaceTab()).findByRole('button', { name }));
}

async function pickScope(name: 'Last commit' | 'Last turn') {
  fireEvent.keyDown(since(), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(name) }));
  await waitFor(() => expect(since().textContent).toContain(name));
}
async function panelOption(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Panel options' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

beforeEach(() => {
  review.scrollToItem.mockClear();
  review.scrollToLine.mockClear();
  review.focusThread.mockClear();
  Object.assign(diffTarget, { path: null, line: undefined, side: undefined, thread: false });
  id = `panel-${++sequence}`;
  branch = { base: 'branch-base', files: [change('src/app.ts')], commits: [commit] };
  lastCommit = { base: 'head-base', files: [change('dirty.ts', 'A')], commits: [] };
  turn = { base: null, files: [{ ...change('turn.ts'), before: 'turn before', after: 'turn after' }], commits: [] };
  release = { base: 'release-base', files: [change('release.ts')], commits: [] };
  commitFiles = [change('commit.ts')];
  invoke.mockImplementation(host);
  const meta = {
    id,
    kind: 'code',
    cwd: '/project',
    projectPath: '/project',
    branch: 'topic',
    baseBranch: 'main',
    baseCommit: 'recorded',
  } as SessionMeta;
  const s = emptySession(meta);
  s.panels.diff = true;
  s.changes = branch.files;
  s.prThreads = [thread];
  setApp((state) => {
    state.sessions = { [id]: s };
    state.current = id;
    state.settings = {};
  });
});

describe('Workspace tabs', () => {
  it('previews drop positions, ignores canceled and external drags, and moves only the tab buttons', () => {
    updateSession(id, (s) => {
      s.panels.tasks = true;
    });
    render(<MountedPanel />);
    const dock = within(screen.getByRole('tablist', { name: 'Panels' }));
    const tasks = dock.getByRole('tab', { name: 'Background tasks' });
    const changes = dock.getByRole('tab', { name: 'Changes' });
    const panel = screen.getByRole('tabpanel', { name: 'Background tasks' });
    const target = tasks.parentElement!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 100, 32));
    const order = () => dock.getAllByRole('tab');
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData() {},
      setDragImage: vi.fn<DataTransfer['setDragImage']>(),
    };
    // jsdom has no native drag session; send drag events with pointer coordinates and a transfer object.
    const drag = (element: HTMLElement, type: string, init?: MouseEventInit) =>
      fireEvent(
        element,
        Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }), { dataTransfer }),
      );

    expect(drag(target, 'dragover', { clientX: 125 })).toBe(true);
    expect(drag(target, 'drop', { clientX: 125 })).toBe(true);
    expect(target.hasAttribute('data-insert')).toBe(false);
    expect(order()).toEqual([tasks, changes]);

    drag(changes, 'dragstart');
    expect(dataTransfer.effectAllowed).toBe('move');
    expect(dataTransfer.setDragImage).toHaveBeenCalledWith(changes.parentElement, 16, 16);
    expect(drag(changes, 'dragover')).toBe(true);
    expect(drag(changes, 'drop')).toBe(true);
    expect(drag(target, 'dragover', { clientX: 175 })).toBe(false);
    expect(dataTransfer.dropEffect).toBe('move');
    expect(target.getAttribute('data-insert')).toBe('after');
    drag(changes, 'dragleave', { relatedTarget: target });
    expect(target.getAttribute('data-insert')).toBe('after');
    drag(target, 'dragover', { clientX: 125 });
    drag(target, 'dragover', { clientX: 130 });
    expect(target.getAttribute('data-insert')).toBe('before');
    drag(tasks, 'dragleave', { relatedTarget: dock.getByRole('button', { name: 'Close Background tasks' }) });
    expect(target.getAttribute('data-insert')).toBe('before');
    drag(target, 'dragleave');
    expect(target.hasAttribute('data-insert')).toBe(false);
    drag(target, 'dragover', { clientX: 125 });
    drag(changes, 'dragend');
    expect(target.hasAttribute('data-insert')).toBe(false);
    expect(order()).toEqual([tasks, changes]);
    expect(readWorkspaceTabOrder(id)).toEqual([]);

    drag(changes, 'dragstart');
    drag(target, 'drop', { clientX: 175 });
    expect(order()).toEqual([tasks, changes]);
    expect(readWorkspaceTabOrder(id)).toEqual([]);
    drag(changes, 'dragstart');
    drag(target, 'dragover', { clientX: 125 });
    expect(drag(target, 'drop', { clientX: 125 })).toBe(false);
    expect(target.hasAttribute('data-insert')).toBe(false);
    expect(order()).toEqual([changes, tasks]);
    expect(readWorkspaceTabOrder(id)).toEqual(['diff', 'tasks']);
    expect(screen.getByRole('tabpanel', { name: 'Background tasks' })).toBe(panel);
  });

  it('moves the focused tab with Shift+Arrow, preserving focus and respecting the ends', () => {
    updateSession(id, (s) => {
      s.panels.tasks = true;
      s.activeTab = 'diff';
    });
    render(<MountedPanel />);
    const dock = screen.getByRole('tablist', { name: 'Panels' });
    const changes = within(dock).getByRole('tab', { name: 'Changes' });
    const tasks = within(dock).getByRole('tab', { name: 'Background tasks' });
    const order = () => within(dock).getAllByRole('tab');
    changes.focus();
    fireEvent.keyDown(changes, { key: 'ArrowRight', shiftKey: true });
    expect(order()).toEqual([tasks, changes]);
    fireEvent.keyDown(changes, { key: 'ArrowLeft', shiftKey: true });
    expect(order()).toEqual([changes, tasks]);
    expect(document.activeElement).toBe(changes);
    expect(changes.getAttribute('aria-selected')).toBe('true');
    expect(readWorkspaceTabOrder(id)).toEqual(['diff', 'tasks']);
    fireEvent.keyDown(changes, { key: 'ArrowRight', shiftKey: true });
    expect(order()).toEqual([tasks, changes]);
    expect(document.activeElement).toBe(changes);
    expect(dock.lastElementChild).toBe(within(dock).getByRole('button', { name: 'New workspace tab' }));
    fireEvent.keyDown(changes, { key: 'ArrowLeft', shiftKey: true, ctrlKey: true });
    expect(order()).toEqual([tasks, changes]);
    expect(document.activeElement).toBe(tasks);
    expect(tasks.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(tasks, { key: 'End', shiftKey: true });
    expect(order()).toEqual([tasks, changes]);
    expect(document.activeElement).toBe(changes);
    expect(changes.getAttribute('aria-selected')).toBe('true');
  });

  it('ignores corrupt tab order data and filters out duplicates and transient tabs', () => {
    const key = `pd_workspace_tab_order:${id}`;
    localStorage.setItem(key, '{');
    expect(readWorkspaceTabOrder(id)).toEqual([]);
    localStorage.setItem(key, JSON.stringify(['diff', 'side:chat', 'diff', null, 'tasks']));
    expect(readWorkspaceTabOrder(id)).toEqual(['diff', 'tasks']);
  });

  it('removes runtime side tabs from the order after the host exits', async () => {
    updateSession(id, (s) => {
      s.panels.tasks = true;
      s.sideTabs = ['side:chat'];
      s.workspaceTabOrder = ['side:chat', 'diff', 'tasks'];
      s.activeTab = 'side:chat';
    });
    handleHostEvent({ type: 'host_exit', code: 1, stderr: '' });
    await waitFor(() => expect(getApp().sessions[id].sideTabs).toEqual([]));
    const s = getApp().sessions[id];
    expect(s.workspaceTabOrder).toEqual(['diff', 'tasks']);
    expect(s.activeTab).toBe('diff');
  });

  it.each([false, true])('loads files from a restored Files tab (session already loaded: %s)', async (loaded) => {
    const { meta } = getApp().sessions[id];
    writePanels(id, { ...DEFAULT_PANELS, diff: true, files: true });
    writeWorkspaceTab(id, 'files');
    setApp((state) => {
      state.sessions[id] = { ...emptySession(meta), loaded };
      state.current = null;
    });
    const listing = deferred<string[]>();
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'sessions:open')
        return {
          meta,
          messages: [],
          queuedPeers: [],
          isStreaming: false,
          isCompacting: false,
          hiddenMessages: 0,
          handoffMessages: 0,
          pending: [],
          model: null,
          thinking: null,
          levels: [],
          stats: null,
        } satisfies OpenSessionResult;
      if (channel === 'sessions:commands') return [];
      if (channel === 'work:resolveCode' || channel === 'sessions:state') return null;
      if (channel === 'sessions:files') return listing.promise;
      return host(channel, ...args);
    });
    await act(() => openSession(id));
    render(<MountedPanel />);
    const files = within(screen.getByRole('tabpanel', { name: 'Files' }));
    expect(files.getByText('Loading files…')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('sessions:files', id);
    await act(async () => listing.resolve(['src/app.ts']));
    expect(files.queryByText('Loading files…')).toBeNull();
    expect(files.getByRole('button', { name: 'src/app.ts' })).toBeTruthy();
    await act(() => openSession(id));
    expect(invoke.mock.calls.filter(([channel]) => channel === 'sessions:files')).toEqual([['sessions:files', id]]);
  });

  it.each(['edit', 'bash'])('refreshes open Files and Changes after a session %s tool finishes', async (toolName) => {
    const path = 'src/app.ts';
    let text = 'first';
    let paths = [path];
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'sessions:files') return paths;
      if (channel === 'sessions:readFile') return text;
      if (channel === 'sessions:changeContent') return { before: 'start', after: text, binary: false };
      return host(channel, ...args);
    });
    updateSession(id, (s) => void (s.running = true));
    render(<MountedPanel />);
    expect((await screen.findByTestId(`code:${path}`)).textContent).toBe('start → first');
    await act(() => openFileRef(path, 7, undefined, true));
    const filesTab = screen.getByRole('tabpanel', { name: 'Files' });
    expect(within(filesTab).getByTestId(`file:${path}`).textContent).toBe('first');

    text = 'later'; // Same number of bytes and lines, a different revision.
    paths = [path, 'src/new.ts'];
    branch = { ...branch, files: [{ ...change(path), rev: 'next-revision' }, change('src/new.ts', 'A')] };
    act(() =>
      handleHostEvent({
        type: 'pi',
        sessionId: id,
        event: { type: 'tool_execution_end', toolCallId: 'tool', toolName, isError: toolName === 'bash' },
      }),
    );
    await waitFor(() => expect(within(filesTab).getByTestId(`file:${path}`).textContent).toBe('later'));
    expect(within(filesTab).getByRole('button', { name: 'src/new.ts' })).toBeTruthy();
    expect(getApp().sessions[id]).toMatchObject({
      running: true,
      activeTab: 'files',
      fileDetail: { path, line: 7 },
      fileTabs: [{ path, pinned: true }],
    });
    // Changes is hidden, so it catches up when it is shown again.
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    await waitFor(() => expect(screen.getByTestId(`code:${path}`).textContent).toBe('start → later'));
  });

  it('does not replace a newly opened file when an older preview refresh finishes', async () => {
    render(<MountedPanel />);
    await act(() => openFileRef('src/app.ts'));
    const stale = deferred<string>();
    invoke.mockImplementation((channel, ...args) => {
      if (channel === 'sessions:readFile')
        return args[1] === 'src/app.ts' ? stale.promise : Promise.resolve('new file');
      return host(channel, ...args);
    });
    invoke.mockClear();
    await panelOption('Refresh');
    expect(invoke).toHaveBeenCalledWith('sessions:readFile', id, 'src/app.ts');
    await act(() => openFileRef('src/other.ts'));
    await act(async () => stale.resolve('old file, updated'));
    const filesTab = within(screen.getByRole('tabpanel', { name: 'Files' }));
    expect(filesTab.queryByTestId('file:src/app.ts')).toBeNull();
    expect(filesTab.getByTestId('file:src/other.ts').textContent).toBe('new file');
  });

  it('shows live session, branch and PR information and routes changes to the existing Diff tab', async () => {
    invoke.mockImplementation((channel, ...args) => {
      if (channel === 'sessions:sideList') return Promise.resolve([]);
      if (channel === 'app:openExternal') return Promise.resolve();
      return host(channel, ...args);
    });
    updateSession(id, (s) => {
      s.meta.title = 'Fix the login redirect';
      s.meta.description = 'Tracked to a stale cache key';
      s.meta.mode = 'auto';
      s.meta.cwd = '/worktrees/redirect';
      s.meta.worktree = true;
      s.pr = {
        num: 42,
        title: 'Refresh redirect',
        state: 'open',
        draft: false,
        url: 'https://github.com/org/project/pull/42',
        ci: 'pending',
      };
    });
    render(
      <TooltipProvider>
        <Main />
      </TooltipProvider>,
    );
    const overview = screen.getByRole('button', { name: 'Session overview' });
    fireEvent.click(overview);
    const dialog = screen.getByRole('dialog', { name: 'Session overview' });
    expect(within(dialog).getByText('Tracked to a stale cache key')).toBeTruthy();
    expect(within(dialog).getByText('project · topic')).toBeTruthy();
    expect(within(dialog).getByText('+2')).toBeTruthy();
    expect(within(dialog).getByText('−1')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /#42.*Refresh redirect/ }));
    const info = await screen.findByRole('tabpanel', { name: 'Session overview' });
    expect(within(info).getByText('/worktrees/redirect')).toBeTruthy();
    expect(within(info).getByText('Git worktree', { exact: false })).toBeTruthy();
    fireEvent.click(within(info).getByRole('button', { name: /#42/ }));
    expect(invoke).toHaveBeenCalledWith('app:openExternal', 'https://github.com/org/project/pull/42');

    act(() =>
      handleHostEvent({
        type: 'meta',
        sessionId: id,
        meta: { ...getApp().sessions[id].meta, description: 'Tests now passing' },
      }),
    );
    expect(await within(info).findByText('Tests now passing')).toBeTruthy();
    fireEvent.click(overview);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Session overview' })).getByRole('button', { name: /project · topic/ }),
    );
    expect(await screen.findByRole('tabpanel', { name: 'Changes' })).toBeTruthy();
    expect(screen.getAllByRole('tab', { name: 'Changes' })).toHaveLength(1);
  });

  it('opens task output from the real session layout and restores the dock without remounting the task tab', async () => {
    const shell = toolFromArgs('shell-result', 'pidesk_bg_shell', { command: 'npm test', description: 'Run tests' });
    updateSession(id, (s) => {
      s.panels.diff = false;
      s.items.push({
        kind: 'group',
        key: 'task-group',
        open: false,
        thoughts: [],
        tools: [{ ...shell, status: 'done', sh: { command: 'npm test', output: 'Checks passed', exitCode: 0 } }],
      });
    });
    render(
      <TooltipProvider>
        <Main />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New workspace tab' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show right workspace' }));
    const launcher = screen.getByRole('tabpanel', { name: 'New tab' });
    fireEvent.click(await within(launcher).findByRole('button', { name: 'Background tasks' }));
    const taskTab = screen.getByRole('tabpanel', { name: 'Background tasks' });
    fireEvent.click(within(taskTab).getByRole('button', { name: 'View output' }));
    const detail = screen.getByRole('tabpanel', { name: 'Details' });
    expect(within(detail).getByText(/Checks passed/)).toBeTruthy();
    const transcriptItem = document.querySelector('[data-item-key="task-group"]');
    expect(transcriptItem).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand workspace' }));
    expect(transcriptItem?.closest('[inert]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
    expect(transcriptItem?.closest('[inert]')).toBeNull();
    fireEvent.click(within(detail).getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('tabpanel', { name: 'Background tasks' })).toBe(taskTab);
    expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand workspace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close Background tasks' }));
    // The last tab closes through the same width transition as the header's hide button.
    expect(screen.getByRole('tablist', { name: 'Panels' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull());
    expect(getApp().sessions[id].workspaceExpanded).toBe(false);
    expect(screen.queryByRole('button', { name: 'New workspace tab' })).toBeNull();
  });

  it('keeps the title bar controls available and restores hidden tabs without remounting them', async () => {
    render(
      <TooltipProvider>
        <Main />
      </TooltipProvider>,
    );
    await act(() => openFileRef('src/app.ts', 1, undefined, true));
    const add = screen.getByRole('button', { name: 'New workspace tab' });
    const header = screen.getByRole('button', { name: 'Hide right workspace' }).closest('header')!;
    expect(add.closest('[role="tablist"]')).toBe(screen.getByRole('tablist', { name: 'Panels' }));
    expect(header.contains(add)).toBe(false);
    const hide = () => within(header).getByRole('button', { name: 'Hide right workspace' });
    const show = () => within(header).getByRole('button', { name: 'Show right workspace' });
    const files = screen.getByRole('tabpanel', { name: 'Files' });
    expect(hide().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(hide());
    // The dock slides out for one animation frame before the split gives up its space.
    expect(screen.getByRole('tablist', { name: 'Panels' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull());
    expect(files.closest('[hidden]')?.id).toBe(show().getAttribute('aria-controls'));
    expect(show().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'New workspace tab' })).toBeNull();
    fireEvent.click(show());
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);

    fireEvent.click(screen.getByRole('button', { name: 'Expand workspace' }));
    fireEvent.click(hide());
    await waitFor(() => expect(document.querySelector('[data-slot="resizable-handle"][hidden]')).not.toBeNull());
    expect(document.getElementById('conversation')?.hasAttribute('inert')).toBe(false);
    fireEvent.click(show());
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(screen.getByRole('tabpanel', { name: 'Changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore workspace' })).toBeTruthy();
    expect(screen.getAllByRole('tab', { name: 'Changes' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);

    fireEvent.click(screen.getByRole('button', { name: 'Close Files' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close Changes' }));
    expect(screen.getByRole('tablist', { name: 'Panels' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'New workspace tab' })).toBeNull();
    fireEvent.click(show());
    expect(screen.getByRole('tabpanel', { name: 'New tab' })).toBeTruthy();
  });

  it('omits panels that are already open and keeps the existing file preview when returning', async () => {
    render(<MountedPanel />);
    await act(() => openFileRef('src/app.ts', 1, undefined, true));
    const tab = (name: string) => within(screen.getByRole('tablist', { name: 'Panels' })).getByRole('tab', { name });
    const files = screen.getByRole('tabpanel', { name: 'Files' });
    fireEvent.keyDown(tab('Files'), { key: 'Home' });
    expect(document.activeElement).toBe(tab('Changes'));
    fireEvent.keyDown(tab('Changes'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tab('Files'));
    fireEvent.click(tab('Changes'));
    const page = within(newWorkspaceTab());
    expect(page.queryByRole('button', { name: 'Files' })).toBeNull();
    expect(page.queryByRole('button', { name: 'Changes' })).toBeNull();
    expect(page.getByRole('button', { name: 'Preview' })).toBeTruthy();
    fireEvent.click(tab('Files'));
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);
    expect(screen.getAllByRole('tab', { name: 'Files' })).toHaveLength(1);
    expect(invoke.mock.calls.filter(([channel]) => channel === 'sessions:readFile')).toHaveLength(1);
  });

  it('opens typed relative paths, local paths, and URLs as separate workspace tabs', async () => {
    invoke.mockImplementation((channel, ...args) => {
      if (channel === 'sessions:workspaceFile' || channel === 'workspace:localFile') {
        return Promise.resolve({ text: 'file contents' });
      }
      return host(channel, ...args);
    });
    render(<MountedPanel />);
    const enter = async (value: string, moveNewTab = false) => {
      const page = within(newWorkspaceTab());
      if (moveNewTab)
        fireEvent.keyDown(screen.getByRole('tab', { name: 'New tab' }), { key: 'ArrowLeft', shiftKey: true });
      const field = page.getByRole('textbox', { name: 'File path or URL' });
      if (moveNewTab) field.focus();
      expect(document.activeElement).toBe(field);
      fireEvent.change(field, { target: { value } });
      fireEvent.click(page.getByRole('button', { name: 'Open' }));
    };

    await enter('src/app.ts', true);
    const file = await screen.findByRole('tabpanel', { name: 'app.ts' });
    const dock = within(screen.getByRole('tablist', { name: 'Panels' }));
    expect(dock.getAllByRole('tab')).toEqual([
      dock.getByRole('tab', { name: 'app.ts' }),
      dock.getByRole('tab', { name: 'Changes' }),
    ]);
    expect(invoke).toHaveBeenCalledWith('sessions:workspaceFile', id, 'src/app.ts');
    await enter('/local/notes.txt');
    expect(await screen.findByRole('tabpanel', { name: 'notes.txt' })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('workspace:localFile', '/local/notes.txt');

    await enter('https://example.com/docs');
    const web = await screen.findByRole('tabpanel', { name: 'example.com' });
    expect(web.querySelector('webview')?.getAttribute('src')).toBe('https://example.com/docs');
    await enter('https://example.com/docs');
    expect(screen.getAllByRole('tab', { name: 'example.com' })).toHaveLength(1);
    expect(screen.getByRole('tabpanel', { name: 'example.com' })).toBe(web);

    await enter('file:///somewhere');
    expect(screen.getByRole('alert').textContent).toContain('valid file path');
    expect(screen.getByRole('tabpanel', { name: 'New tab' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'app.ts' }));
    expect(screen.getByRole('tabpanel', { name: 'app.ts' })).toBe(file);
  });

  it('selects a neighboring file or clears only the preview when closing inner file tabs', async () => {
    render(<MountedPanel />);
    await act(() => openFileRef('src/app.ts', 1, undefined, true));
    await act(() => openFileRef('src/other.ts', 1, undefined, true));
    const files = screen.getByRole('tabpanel', { name: 'Files' });
    await act(async () => void fireEvent.click(within(files).getByRole('button', { name: 'Close other.ts' })));
    expect(getApp().sessions[id].fileDetail?.path).toBe('src/app.ts');
    fireEvent.click(within(files).getByRole('button', { name: 'Close app.ts' }));
    expect(within(files).getByText(/Pick a file/)).toBeTruthy();
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);
  });

  it('keeps Work file previews in a standalone detail tab and offers shared tabs without Code panels', async () => {
    updateSession(id, (s) => {
      s.meta.kind = 'work';
    });
    render(<MountedPanel />);
    const page = within(newWorkspaceTab());
    expect(page.getByRole('button', { name: 'Background tasks' })).toBeTruthy();
    expect(page.getByRole('button', { name: 'Session overview' })).toBeTruthy();
    expect(page.getByRole('button', { name: 'New side chat' })).toBeTruthy();
    expect(page.queryByRole('button', { name: 'Files' })).toBeNull();
    // Nothing opens by itself: Progress is a Work panel the user asks for, like the shared tabs.
    fireEvent.click(page.getByRole('button', { name: 'Progress' }));
    const progress = screen.getByRole('tabpanel', { name: 'Progress' });
    await act(() => openFileRef('notes.md'));
    expect(within(screen.getByRole('tabpanel', { name: 'Details' })).getByText('file contents')).toBeTruthy();
    expect(getApp().sessions[id].fileTabs).toEqual([]);
    expect(getApp().sessions[id].fileDetail).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close Details' }));
    expect(screen.getByRole('tabpanel', { name: 'Progress' })).toBe(progress);
  });

  it('loads image, media and error previews in the Files tab without opening Details', async () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'sessions:readImage') return { src, mimeType: 'image/png' };
      if (channel === 'sessions:readMedia')
        return { kind: 'video', src: 'file:///project/video.mp4', mimeType: 'video/mp4' };
      if (channel === 'sessions:readFile') throw new Error('File no longer exists');
      return host(channel, ...args);
    });
    render(<MountedPanel />);
    await act(() => openFileRef('photo.png'));
    const files = screen.getByRole('tabpanel', { name: 'Files' });
    expect(within(files).getByRole('img', { name: 'photo.png' }).getAttribute('src')).toBe(src);
    await act(() => openFileRef('video.mp4'));
    expect(files.querySelector('video')?.getAttribute('src')).toBe('file:///project/video.mp4');
    await act(() => openFileRef('missing.txt'));
    expect(within(files).getByText('File no longer exists')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
  });

  it('keeps open content and search state when switching, and closes tabs without stealing the selection', async () => {
    render(<MountedPanel />);
    await screen.findByTestId('review');
    const dock = screen.getByRole('tablist', { name: 'Panels' });
    const tab = (name: string) => within(dock).getByRole('tab', { name });
    await act(() => openFileRef('src/app.ts', 1, undefined, true));
    const files = screen.getByRole('tabpanel', { name: 'Files' });
    expect(within(files).getByRole('tab', { name: /app\.ts/ })).toBeTruthy();

    fireEvent.keyDown(tab('Files'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tab('Changes'));
    expect(screen.queryByRole('tabpanel', { name: 'Files' })).toBeNull();
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(readWorkspaceTab(id)).toBe('diff');

    act(() => requestFind('all'));
    expect(screen.getByPlaceholderText('Search in all files')).toBe(document.activeElement);
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);
    expect(getApp().sessions[id].fileDetail?.text).toBe('file contents');

    // Plan and task detail requests must not replace the file shown in Files.
    act(() => openPlan(id, 'plan-key'));
    expect(tab('Plan').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab('Plan'), { key: 'Delete' });
    expect(tab('Files').getAttribute('aria-selected')).toBe('true');
    expect(getApp().sessions[id].fileTabs).toEqual([{ path: 'src/app.ts', pinned: true }]);

    fireEvent.click(within(dock).getByRole('button', { name: 'Close Changes' }));
    expect(screen.getByRole('tabpanel', { name: 'Files' })).toBe(files);
    fireEvent.keyDown(tab('Files'), { key: 'Delete' });
    expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull();
    expect(readWorkspaceTab(id)).toBeNull();
  });
});

describe('Diff panel scope orchestration', () => {
  it('honors the remapped local find shortcut without opening the Files panel', async () => {
    setApp((state) => void (state.settings.shortcuts = { findFile: 'F7', findAll: null }));
    render(<MountedPanel />);
    const contents = await screen.findByTestId('review');
    const search = () => screen.queryByPlaceholderText('Find in changes');
    fireEvent.keyDown(contents, { key: 'f', ctrlKey: true });
    fireEvent.keyDown(contents, { key: 'F', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(contents, { key: 'F7', repeat: true });
    expect(search()).toBeNull();
    fireEvent.keyDown(contents, { key: 'F7' });
    expect(search()).toBe(document.activeElement);
    expect(getApp().sessions[id].panels.files).toBe(false);
  });

  it('switches files, lazy contents, commits, counts and review threads without changing the PR target', async () => {
    render(<MountedPanel />);
    expect(await screen.findByText('branch-base:before:src/app.ts → branch-base:after:src/app.ts')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Commits' }).textContent).toContain('Change app');
    expect(screen.getByTestId('review').getAttribute('data-threads')).toBe(thread.id);
    expect(invoke).toHaveBeenCalledWith('sessions:changeContent', id, 'src/app.ts', null, 'branch-base');
    await pickScope('Last commit');
    await waitFor(() => expect(screen.queryByTestId('review:src/app.ts')).toBeNull());
    expect(await screen.findByTestId('code:dirty.ts')).toBeTruthy();
    expect(screen.getByTestId('code:dirty.ts').textContent).toBe(' → head-base:after:dirty.ts');
    expect(screen.queryByRole('navigation', { name: 'Commits' })).toBeNull();
    expect(screen.getByTestId('review').getAttribute('data-threads')).toBe('');
    await pickScope('Last turn');
    expect(await screen.findByText('turn before → turn after')).toBeTruthy();
    expect(
      invoke.mock.calls.some(([channel, , path]) => channel === 'sessions:changeContent' && path === 'turn.ts'),
    ).toBe(false);
    expect(getApp().sessions[id].meta).toMatchObject({ branch: 'topic', baseBranch: 'main', baseCommit: 'recorded' });
    fireEvent.click(screen.getByRole('button', { name: 'Close Changes' }));
    expect(getApp().sessions[id].diffScope).toBe('lastTurn');
    await addWorkspaceTab('Changes');
    expect(await screen.findByText('turn before → turn after')).toBeTruthy();
    expect(since().textContent).toContain('Last turn');
  });

  it('selects a different branch as a view preference and refreshes its resolved content base', async () => {
    render(<MountedPanel />);
    await screen.findByTestId('code:src/app.ts');
    fireEvent.keyDown(since(), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: /^main/ }), { key: 'ArrowRight' });
    fireEvent.click(await screen.findByRole('option', { name: /^release/ }));
    expect(await screen.findByText('release-base:before:release.ts → release-base:after:release.ts')).toBeTruthy();
    expect(getApp().sessions[id]).toMatchObject({
      diffScope: 'branch',
      diffBranch: 'release',
      meta: { baseBranch: 'main' },
    });
    expect(screen.getByTestId('review').getAttribute('data-threads')).toBe('');
    release = { ...release, base: 'new-release-base', files: [change('release.ts')] };
    await panelOption('Refresh');
    expect(
      await screen.findByText('new-release-base:before:release.ts → new-release-base:after:release.ts'),
    ).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('sessions:changeContent', id, 'release.ts', null, 'new-release-base');
  });

  it('loads individual commits and returns to all changes when the commit is toggled off', async () => {
    render(<MountedPanel />);
    const button = await screen.findByRole('button', { name: /Change app/ });
    fireEvent.click(button);
    await screen.findByTestId('code:commit.ts');
    expect(screen.queryByTestId('review:src/app.ts')).toBeNull();
    expect(screen.getByTestId('review').getAttribute('data-threads')).toBe('');
    expect(invoke).toHaveBeenCalledWith('sessions:changeContent', id, 'commit.ts', commit.hash, undefined);
    fireEvent.click(button);
    expect(await screen.findByTestId('code:src/app.ts')).toBeTruthy();
    fireEvent.click(button);
    await screen.findByTestId('code:commit.ts');
    fireEvent.click(screen.getByRole('button', { name: 'All changes' }));
    expect(await screen.findByTestId('code:src/app.ts')).toBeTruthy();
  });

  it('ignores an in-flight commit response after switching the comparison scope', async () => {
    const pending = deferred<FileChange[]>();
    invoke.mockImplementation((channel, ...args) =>
      channel === 'sessions:commitChanges' ? pending.promise : host(channel, ...args),
    );
    render(<MountedPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Change app/ }));
    await pickScope('Last turn');
    await screen.findByTestId('code:turn.ts');
    await act(async () => pending.resolve(commitFiles));
    expect(screen.queryByTestId('review:commit.ts')).toBeNull();
    expect(screen.getByTestId('code:turn.ts').textContent).toContain('turn before');
  });

  it('shows loading, errors, retry and empty states rather than data from the wrong scope', async () => {
    const pending = deferred<DiffComparison>();
    invoke.mockImplementation((channel, ...args) =>
      channel === 'sessions:diff' ? pending.promise : host(channel, ...args),
    );
    render(<MountedPanel />);
    expect(screen.getByText('Loading changes…')).toBeTruthy();
    await act(async () => pending.reject(new Error('offline')));
    expect(await screen.findByText('Unable to load changes. Try refreshing.')).toBeTruthy();
    invoke.mockImplementation(host);
    await panelOption('Refresh');
    await screen.findByTestId('code:src/app.ts');
    branch = { ...branch, files: [], commits: [] };
    await panelOption('Refresh');
    expect(await screen.findByText(/No changes yet/)).toBeTruthy();
  });

  it('keeps deleted contents available and does not try to render binary files', async () => {
    branch = { ...branch, files: [change('deleted.ts', 'D'), { ...change('image.png'), binary: true }], commits: [] };
    render(<MountedPanel />);
    expect(await screen.findByTestId('code:deleted.ts')).toBeTruthy();
    expect(screen.getByTestId('code:deleted.ts').textContent).toBe('branch-base:before:deleted.ts → ');
    expect(screen.queryByTestId('review:image.png')).toBeNull();
    expect(fileRow('image.png').textContent).toContain('binary');
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot deleted.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot image.png' }));
    expect(
      invoke.mock.calls.filter(([channel, , path]) => channel === 'sessions:changeContent' && path === 'image.png'),
    ).toHaveLength(0);
  });

  it('retains folding and navigation behavior while a changed generated file is reopened on refresh', async () => {
    branch = { ...branch, files: [change('package-lock.json'), change('src/app.ts')], commits: [] };
    render(<MountedPanel />);
    await screen.findByTestId('code:src/app.ts');
    expect(screen.queryByTestId('code:package-lock.json')).toBeNull();
    const generated = screen.getByTestId('review:package-lock.json');
    fireEvent.click(within(generated).getByTitle('Show diff'));
    expect(screen.getByTestId('code:package-lock.json')).toBeTruthy();
    fireEvent.click(within(generated).getByTitle('Hide diff'));
    branch = { ...branch, files: branch.files.map((file) => ({ ...file, rev: 'updated' })) };
    await panelOption('Refresh');
    expect(await screen.findByTestId('code:package-lock.json')).toBeTruthy();
    fireEvent.click(fileRow('src/app.ts'));
    await waitFor(() => expect(review.scrollToItem).toHaveBeenCalledWith('src/app.ts'));
    await panelOption('Collapse all');
    expect(screen.queryByTestId('code:src/app.ts')).toBeNull();
    await panelOption('Expand all');
    expect(screen.getByTestId('code:src/app.ts')).toBeTruthy();
    await panelOption('Flat list');
    expect(screen.getByRole('navigation', { name: 'Changed files' }).getAttribute('data-flat')).toBe('true');
    await panelOption('Tree view');
    expect(screen.getByRole('navigation', { name: 'Changed files' }).getAttribute('data-flat')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Hide changed files' }));
    expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
  });

  it('restores the default base before following an explicit file jump', async () => {
    updateSession(id, (s) => {
      s.diffScope = 'lastTurn';
      s.diffBranch = 'release';
    });
    Object.assign(diffTarget, { path: 'src/app.ts', line: 2, side: 'additions' });
    render(<MountedPanel />);
    await waitFor(() => expect(review.scrollToLine).toHaveBeenCalledWith('src/app.ts', 2, 'additions'));
    expect(getApp().sessions[id]).toMatchObject({ diffScope: 'branch', diffBranch: null });
    expect(diffTarget.path).toBeNull();
    expect(screen.getByTestId('review').getAttribute('data-threads')).toBe(thread.id);
  });

  it('uses session snapshots without Git and still offers the latest turn', async () => {
    updateSession(id, (s) => {
      s.meta.baseCommit = null;
      s.sessionChanges = [{ ...change('session.ts'), before: 'session before', after: 'session after' }];
    });
    render(<MountedPanel />);
    expect(screen.getByText('session before → session after')).toBeTruthy();
    expect(invoke.mock.calls.some(([channel]) => channel === 'sessions:diff')).toBe(false);
    expect(since().textContent).toContain('Current session changes');
    await pickScope('Last turn');
    expect(await screen.findByText('turn before → turn after')).toBeTruthy();
  });
});
