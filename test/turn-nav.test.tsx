// @vitest-environment jsdom
// The query rail beside a conversation: one bar per visible user message, hover preview, click jump.
import { invoke } from './renderer-dom';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';

vi.mock(import('@/components/workspace/Workspace'), () => ({
  NewWorkspaceTabButton: () => <></>,
  Workspace: () => <></>,
}));

const { Main } = await import('../src/renderer/src/components/layout/Main');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { setApp } = await import('../src/renderer/src/store/app');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { forgetScroll } = await import('../src/renderer/src/store/scroll');

const meta = (id: string): SessionMeta =>
  ({
    id,
    kind: 'chat',
    title: 'Turns',
    projectPath: `/chats/${id}`,
    cwd: `/chats/${id}`,
    branch: null,
    baseBranch: null,
    baseCommit: null,
    worktree: false,
    createdAt: 0,
    updatedAt: 0,
    pr: null,
  }) as unknown as SessionMeta;

function seed(id: string, pairs: { user: string; text: string }[]) {
  const s = emptySession(meta(id));
  s.loaded = true;
  s.items = pairs.flatMap((pair, i) => [
    { kind: 'user' as const, key: `u${i}`, text: pair.user, attachments: [], delivered: true },
    { kind: 'text' as const, key: `a${i}`, text: pair.text, live: false },
  ]);
  setApp((st) => {
    st.view = 'work';
    st.sessions = { [id]: s };
    st.current = id;
    st.prefs.viewMode = 'normal';
  });
}

const renderMain = () =>
  render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );

beforeEach(() => {
  invoke.mockImplementation(async () => null);
  setApp((st) => {
    st.sessions = {};
    st.current = null;
    st.settings.pet = false;
  });
  forgetScroll('short');
  forgetScroll('single');
  forgetScroll('long');
});

it('shows a bar per turn with a query and reply preview on hover', async () => {
  seed('short', [
    { user: '读取项目结构', text: '## 项目结构概览\n工作区下有一个主项目' },
    { user: '修复问题', text: '已修复' },
  ]);
  const { unmount } = renderMain();
  const nav = document.querySelector('[data-turn-nav]');
  expect(nav?.getAttribute('data-item-count')).toBe('2');
  expect(nav?.getAttribute('aria-label')).toBe('Conversation turns');
  const first = document.querySelector<HTMLButtonElement>('[data-turn-nav-item="u0"]');
  expect(first?.getAttribute('aria-label')).toBe('Jump to turn 1');
  const barOf = (key: string) => document.querySelector<HTMLElement>(`[data-turn-nav-item="${key}"] > span > span`)!;
  // Fixed pixel geometry: interface density must not scale the rail's bars or row pitch.
  expect(first?.style.width).toBe('24px');
  expect(first?.style.height).toBe('10px');
  expect(barOf('u0').style.width).toBe('8px');
  expect(barOf('u0').style.height).toBe('2px');

  fireEvent.pointerEnter(first!);
  await waitFor(() => expect(document.querySelector('[data-turn-nav-tooltip="u0"]')).not.toBeNull(), {
    timeout: 3000,
  });
  // Only the hovered bar grows; the neighbouring turn keeps its original length.
  expect(barOf('u0').style.transform).toBe('scaleX(3)');
  expect(barOf('u1').style.transform).toBe('scaleX(1)');
  const tooltip = document.querySelector('[data-turn-nav-tooltip="u0"]');
  expect(tooltip?.textContent).toContain('读取项目结构');
  expect(tooltip?.textContent).toContain('## 项目结构概览');
  expect(tooltip?.className).toContain('animate-in');
  expect(tooltip?.className).toContain('data-[state=closed]:animate-out');
  unmount();
});

it('jumps to the queried turn and flashes its row', async () => {
  seed('short', [
    { user: '读取项目结构', text: 'done' },
    { user: '修复问题', text: '已修复' },
  ]);
  const { unmount } = renderMain();
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-turn-nav-item="u0"]')!);
  await waitFor(() => expect(document.querySelector('[data-item-key="u0"]')?.getAttribute('data-flash')).toBe('1'));
  unmount();
});

it('hides the rail when there is only one turn', () => {
  seed('single', [{ user: 'only one', text: 'done' }]);
  const { unmount } = renderMain();
  expect(document.querySelector('[data-turn-nav]')).toBeNull();
  unmount();
});

it('mounts a windowed-out turn before jumping to it', async () => {
  seed(
    'long',
    Array.from({ length: 70 }, (_, i) => ({ user: `query ${i}`, text: `answer ${i}` })),
  );
  const { unmount } = renderMain();
  expect(document.querySelector('[data-item-key="u0"]')).toBeNull();
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-turn-nav-item="u0"]')!);
  await waitFor(() => expect(document.querySelector('[data-item-key="u0"]')?.getAttribute('data-flash')).toBe('1'), {
    timeout: 3000,
  });
  unmount();
});
