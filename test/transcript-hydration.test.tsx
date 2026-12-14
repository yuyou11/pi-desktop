// @vitest-environment jsdom
// A long conversation mounts its newest rows first and fills the history in idle slices; a short one,
// or one reopened in the middle, mounts in a single commit. See Transcript.tsx.
import { invoke } from './renderer-dom';
import { act, render, waitFor } from '@testing-library/react';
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
const { forgetScroll, rememberScroll } = await import('../src/renderer/src/store/scroll');
const { firstWindowStart, TRANSCRIPT_FIRST_MAX_ROWS } =
  await import('../src/renderer/src/components/thread/Transcript');
const { revealItem } = await import('../src/renderer/src/lib/quote-links');

const meta = (id: string): SessionMeta =>
  ({
    id,
    kind: 'chat',
    title: 'Long chat',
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

function seed(id: string, rows: number) {
  const s = emptySession(meta(id));
  s.loaded = true;
  s.items = Array.from({ length: rows }, (_, i) => ({
    kind: 'text' as const,
    key: `row-${i}`,
    text: `row ${i}`,
    live: false,
  }));
  setApp((st) => {
    st.view = 'work';
    st.sessions = { [id]: s };
    st.current = id;
    st.prefs.viewMode = 'normal';
  });
}

const rendered = () => document.querySelectorAll('[data-item-key]').length;

beforeEach(() => {
  invoke.mockImplementation(async () => null);
  setApp((st) => {
    st.sessions = {};
    st.current = null;
    st.settings.pet = false;
  });
  forgetScroll('long');
  forgetScroll('short');
  forgetScroll('middle');
});

it('mounts the newest rows first, then the rest', async () => {
  seed('long', 100);
  const { unmount } = render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  expect(rendered()).toBe(TRANSCRIPT_FIRST_MAX_ROWS);
  expect(rendered()).toBeLessThan(100);
  await waitFor(() => expect(rendered()).toBe(100), { timeout: 5000 });
  unmount();
});

it('sizes the first window by content, not only by row count', () => {
  const short = Array.from({ length: 100 }, (_, i) => ({
    kind: 'text' as const,
    key: `s${i}`,
    text: 'short row',
    live: false,
  }));
  expect(firstWindowStart(short as never)).toBe(100 - TRANSCRIPT_FIRST_MAX_ROWS);
  const dense = Array.from({ length: 100 }, (_, i) => ({
    kind: 'text' as const,
    key: `d${i}`,
    text: 'x'.repeat(2500),
    live: false,
  }));
  // Two and a half rows of 2500 characters: the minimum, not twenty rows of formulas.
  expect(firstWindowStart(dense as never)).toBe(97);
});

it('mounts a windowed-out row before revealing it', async () => {
  seed('long', 200);
  const { unmount } = render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  expect(document.querySelector('[data-item-key="row-0"]')).toBeNull();
  // Unmounted rows are represented by at most two spacer elements, not one div per row.
  expect(document.querySelectorAll('[data-row-spacer]').length).toBeLessThanOrEqual(2);
  let revealed = false;
  act(() => {
    revealed = revealItem('row-0');
  });
  expect(revealed).toBe(true);
  await waitFor(() => expect(document.querySelector('[data-item-key="row-0"]')).not.toBeNull());
  expect(document.querySelector('[data-item-key="row-0"]')?.getAttribute('data-flash')).toBe('1');
  unmount();
});

it('renders a short conversation in one commit', () => {
  seed('short', 12);
  render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  expect(rendered()).toBe(12);
});

it('renders a conversation reopened in the middle in one commit', () => {
  rememberScroll('middle', { top: 420, stick: false });
  seed('middle', 100);
  render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  // The saved offset is only meaningful once every row above it exists.
  expect(rendered()).toBe(100);
});
