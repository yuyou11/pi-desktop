// @vitest-environment jsdom
// The Chat side's landing page starts a chat, not a Work task: a chat has no folder, no worktree
// and no workspace panels, so pressing Enter there must not open the right column.
import { invoke } from './renderer-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { OpenSessionResult, SessionMeta } from '../src/shared/protocol';
import type { KnowledgeBase } from '../src/shared/knowledge';

vi.mock(import('@/components/workspace/Workspace'), () => ({
  NewWorkspaceTabButton: () => <></>,
  Workspace: () => <></>,
}));

const { Main } = await import('../src/renderer/src/components/layout/Main');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { activeDraft, drafts, useDrafts } = await import('../src/renderer/src/store/drafts');
const { send, showTaskWelcome, showWelcome } = await import('../src/renderer/src/store/actions');
const { openWorkspaceTabs } = await import('../src/renderer/src/store/layout');
const { emptySession } = await import('../src/renderer/src/store/transcript');

const chatMeta = {
  id: 'chat-1',
  kind: 'chat',
  title: 'New chat',
  projectPath: '/chats/chat-1',
  cwd: '/chats/chat-1',
  branch: null,
  baseBranch: null,
  baseCommit: null,
  worktree: false,
  createdAt: 0,
  updatedAt: 0,
  pr: null,
} as SessionMeta;

const openResult = (meta: SessionMeta): OpenSessionResult =>
  ({
    meta,
    messages: [],
    queuedPeers: [],
    model: null,
    thinking: null,
    levels: [],
    stats: null,
    isStreaming: false,
    isCompacting: false,
    hiddenMessages: 0,
    handoffMessages: 0,
    pending: [],
  }) as OpenSessionResult;

beforeEach(() => {
  useDrafts.setState({ active: null, drafts: {} });
  setApp((st) => {
    st.view = 'work';
    st.welcomeKind = 'chat';
    st.prefs.workFolder = null;
    st.prefs.model = 'vendor/known-model';
    st.prefs.fastModels = [];
    st.models = [];
    st.workFolders = [];
    st.settings.pet = false;
    st.sessions = {};
    st.current = null;
    st.knowledge.bases = [];
  });
  showWelcome();
});

it('starts a chat when the Chat welcome gets its first message', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'sessions:create') return chatMeta;
    if (channel === 'sessions:open') return openResult(chatMeta);
    if (channel === 'sessions:prompt') return { disposition: 'sent' };
    return null;
  });
  drafts.setText(activeDraft()!.key, '你好，介绍一下你自己');
  await send();
  const created = invoke.mock.calls.find(([channel]) => channel === 'sessions:create')?.[1];
  expect(created).toMatchObject({ kind: 'chat', projectPath: null });
  expect(getApp().current).toBe(chatMeta.id);
  // A chat keeps the right column closed: its default panels produce no tab.
  expect(openWorkspaceTabs(getApp().sessions[chatMeta.id], false)).toEqual([]);
});

it('gives a chat no workspace at all, whatever asks for a tab', () => {
  const s = emptySession(chatMeta);
  s.panels.diff = true;
  s.panels.files = true;
  s.panels.tasks = true;
  s.sessionInfoOpen = true;
  s.detail = { type: 'plan', key: 'plan-1' };
  s.sideTabs = ['side:c1'];
  s.workspaceResources = [{ id: 'resource:web-1', kind: 'web', url: 'https://example.com' }];
  s.workspaceNewOpen = true;
  expect(openWorkspaceTabs(s, true)).toEqual([]);
});

it('starts a Work task from the task page without opening a panel', async () => {
  const workMeta = {
    ...chatMeta,
    id: 'work-1',
    kind: 'work',
    projectPath: '/work/task-1',
    cwd: '/work/task-1',
  } as SessionMeta;
  showTaskWelcome();
  invoke.mockImplementation(async (channel) => {
    if (channel === 'sessions:create') return workMeta;
    if (channel === 'sessions:open') return openResult(workMeta);
    if (channel === 'sessions:prompt') return { disposition: 'sent' };
    return null;
  });
  drafts.setText(activeDraft()!.key, '整理收件箱');
  await send();
  const created = invoke.mock.calls.find(([channel]) => channel === 'sessions:create')?.[1];
  expect(created).toMatchObject({ kind: 'work' });
  // Nothing opens on its own, Work included; the progress card is one the user asks for.
  expect(openWorkspaceTabs(getApp().sessions[workMeta.id], false)).toEqual([]);
  setApp((st) => void (st.sessions[workMeta.id].panels.progress = true));
  expect(openWorkspaceTabs(getApp().sessions[workMeta.id], false)).toEqual(['progress']);
});

it('shows each welcome for its own side', async () => {
  invoke.mockImplementation(async (channel) => (channel === 'artifacts:list' ? [] : null));
  const { container, rerender } = render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  await act(async () => {});
  expect(screen.getByPlaceholderText('Ask anything')).toBeTruthy();
  expect(container.textContent).not.toContain('Ideas for you');
  await act(async () => showTaskWelcome());
  rerender(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  expect(screen.getByPlaceholderText('How can I help you today?')).toBeTruthy();
  expect(screen.getByText('Ideas for you')).toBeTruthy();
});

it.each(['chat', 'work'] as const)(
  'lets the %s welcome attach knowledge bases before the session exists',
  async (kind) => {
    const kb = {
      id: 'kb1',
      name: 'Handbook',
      sources: [],
      excluded: [],
      createdAt: 0,
      updatedAt: 0,
      lastIndexedAt: null,
      fileCount: 1,
      chunkCount: 3,
      model: null,
      dim: null,
      settings: { chunkSize: 1024, chunkOverlap: 200, topK: 6, minScore: 0 },
      agentAccess: 'read',
    } as KnowledgeBase;
    const meta = {
      ...chatMeta,
      id: `${kind}-1`,
      kind,
      ...(kind === 'work' ? { projectPath: '/work/task-1', cwd: '/work/task-1' } : {}),
      knowledgeBaseIds: ['kb1'],
    } as SessionMeta;
    invoke.mockImplementation(async (channel) => {
      if (channel === 'sessions:create') return meta;
      if (channel === 'sessions:open') return openResult(meta);
      if (channel === 'sessions:prompt') return { disposition: 'sent' };
      if (channel === 'artifacts:list' || channel === 'git:branches') return [];
      return null;
    });
    setApp((st) => {
      st.knowledge.bases = [kb];
    });
    if (kind === 'work') showTaskWelcome();
    render(
      <TooltipProvider>
        <Main />
      </TooltipProvider>,
    );
    await act(async () => {});
    fireEvent.keyDown(screen.getByRole('button', { name: 'Knowledge' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Handbook' }));
    expect(activeDraft()?.knowledgeBaseIds).toEqual(['kb1']);
    drafts.setText(activeDraft()!.key, 'Use the handbook');
    await send();
    const created = invoke.mock.calls.find(([channel]) => channel === 'sessions:create')?.[1];
    expect(created).toMatchObject({ kind, knowledgeBaseIds: ['kb1'] });
  },
);
