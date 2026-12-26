// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { Sidebar } from '@/components/layout/Sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getApp, setApp } from '@/store/app';
import { archiveSession } from '@/store/actions';
import { emptySession } from '@/store/transcript';
import type { SessionKind, SessionMeta } from '@shared/protocol';

const title = 'Review layout';
const summary = 'The right panel now uses tabs.';

function mountSidebar(kind: SessionKind, description: string, unread = false) {
  const meta = {
    id: 's1',
    kind,
    title,
    description,
    projectPath: '/project',
    updatedAt: Date.now(),
  } as SessionMeta;
  setApp((state) => {
    state.view = kind === 'code' ? 'code' : 'work';
    state.current = null;
    state.sessions = { [meta.id]: { ...emptySession(meta), loaded: true, unread } };
  });
  const { container } = render(
    <TooltipProvider delayDuration={0}>
      <Sidebar />
    </TooltipProvider>,
  );
  return { container, id: meta.id, session: screen.getByRole('button', { name: title }) };
}

it('keeps Code summaries out of the sidebar until the session is hovered', async () => {
  const { container, session } = mountSidebar('code', summary);
  expect(session.textContent).toBe(title);
  expect(screen.queryByRole('tooltip')).toBeNull();

  fireEvent.pointerMove(session, { pointerType: 'mouse' });
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip.textContent).toContain(`${title}\n${summary}\n`);
  expect(container.textContent).not.toContain(summary);
});

it('shows the Work session tooltip on keyboard focus without repeating the title', () => {
  const { session } = mountSidebar('work', title);
  act(() => session.focus());

  const tooltip = screen.getByRole('tooltip');
  expect(tooltip.id).toBe(session.getAttribute('aria-describedby'));
  expect(tooltip.textContent?.split('\n').filter((line) => line === title)).toHaveLength(1);

  fireEvent.keyDown(session, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps modified clicks for selection and opens the session on a plain click', async () => {
  invoke.mockResolvedValue(null);
  const { id, session } = mountSidebar('work', summary, true);

  fireEvent.click(session, { ctrlKey: true });
  expect(getApp().current).toBeNull();
  expect(getApp().sessions[id].unread).toBe(true);
  expect(invoke).not.toHaveBeenCalledWith('sessions:state', id);

  fireEvent.click(session);
  expect(getApp().current).toBe(id);
  expect(getApp().sessions[id].unread).toBe(false);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('sessions:state', id));
});

it('opens inline rename on double click and restores the title on Escape', () => {
  const { session } = mountSidebar('work', summary);
  fireEvent.doubleClick(session);
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Rename' });
  expect(input.value).toBe(title);
  expect(screen.queryByRole('button', { name: title })).toBeNull();

  fireEvent.change(input, { target: { value: 'New title' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Rename' })).toBeNull();
  expect(screen.getByRole('button', { name: title })).toBeTruthy();
});

it('does not show the title tooltip when a context menu closes from an outside click', async () => {
  const { session } = mountSidebar('work', summary);
  act(() => session.focus());
  expect(screen.getByRole('tooltip').textContent).toContain(summary);

  fireEvent.pointerDown(session, { button: 2 });
  fireEvent.contextMenu(session, { button: 2 });
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect((await screen.findAllByRole('menuitem')).length).toBeGreaterThan(0);

  fireEvent.pointerDown(document.body, { button: 0 });
  fireEvent.pointerUp(document.body, { button: 0 });
  fireEvent.mouseDown(document.body, { button: 0 });
  fireEvent.mouseUp(document.body, { button: 0 });
  fireEvent.click(document.body);
  await waitFor(() => expect(screen.queryAllByRole('menuitem')).toHaveLength(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  // Closing the menu restores focus to the row button; that restoration must not open the tooltip.
  expect(screen.queryByRole('tooltip')).toBeNull();

  // Keyboard focus and pointer hover still open it.
  session.blur();
  act(() => session.focus());
  expect(screen.getByRole('tooltip').textContent).toContain(summary);
  fireEvent.keyDown(session, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();

  fireEvent.pointerMove(session, { pointerType: 'mouse' });
  expect(await screen.findByRole('tooltip')).toBeTruthy();
});

it('shows Projects in Code instead of the Chat sidebar', () => {
  setApp((state) => {
    state.view = 'work';
    state.current = null;
    state.sessions = {};
  });
  const view = () =>
    render(
      <TooltipProvider delayDuration={0}>
        <Sidebar />
      </TooltipProvider>,
    );
  const first = view();
  expect(screen.queryByRole('button', { name: 'Projects' })).toBeNull();
  first.unmount();

  act(() => setApp((state) => void (state.view = 'code')));
  view();
  expect(screen.getByRole('button', { name: 'Projects' })).toBeTruthy();
});

it('keeps every level of a session tree visible under its root', () => {
  const at = Date.now();
  const make = (id: string, title: string, parentId?: string): SessionMeta =>
    ({
      id,
      kind: 'work',
      title,
      projectPath: '/project',
      parentId,
      updatedAt: at,
    }) as SessionMeta;
  setApp((state) => {
    state.view = 'work';
    state.current = null;
    state.sessions = {
      root: { ...emptySession(make('root', 'Root task')), loaded: true },
      child: { ...emptySession(make('child', 'Child task', 'root')), loaded: true },
      grand: { ...emptySession(make('grand', 'Grandchild task', 'child')), loaded: true },
    };
  });
  render(
    <TooltipProvider delayDuration={0}>
      <Sidebar />
    </TooltipProvider>,
  );
  expect(screen.getByRole('button', { name: 'Root task' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Child task' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Grandchild task' })).toBeTruthy();
});

it('slides an archived row out before the host archives it', async () => {
  vi.useFakeTimers();
  try {
    const mk = (id: string): SessionMeta =>
      ({
        id,
        kind: 'work',
        title: `Task ${id}`,
        projectPath: '/project',
        updatedAt: Date.now(),
      }) as SessionMeta;
    invoke.mockResolvedValue(null);
    setApp((state) => {
      state.view = 'work';
      state.current = null;
      state.sessions = {
        a: { ...emptySession(mk('a')), loaded: true },
        b: { ...emptySession(mk('b')), loaded: true },
      };
    });
    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <Sidebar />
      </TooltipProvider>,
    );
    const rowA = screen.getByRole('button', { name: 'Task a' });
    expect(rowA.closest('[data-exiting]')).toBeNull();

    act(() => {
      void archiveSession('a');
    });
    const leaving = container.querySelector('[data-exiting="true"]');
    expect(leaving?.textContent).toContain('Task a');
    expect(leaving?.getAttribute('aria-hidden')).toBe('true');
    expect(invoke).not.toHaveBeenCalledWith('sessions:archive', 'a');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(invoke).toHaveBeenCalledWith('sessions:archive', 'a');
    expect(getApp().sessions.a.meta.archived).toBe(true);
    expect(getApp().exitingSessions.a).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it('puts the update pill inside the app menu button', () => {
  setApp((state) => {
    state.view = 'work';
    state.current = null;
    state.sessions = {};
    state.update.available = {
      version: '9.9.9',
      name: 'v9.9.9',
      notes: '',
      url: 'https://github.com/yuyou11/pi-studio/releases/tag/v9.9.9',
      publishedAt: '',
      asset: null,
    };
  });
  onTestFinished(() => setApp((state) => void (state.update.available = null)));
  render(
    <TooltipProvider delayDuration={0}>
      <Sidebar />
    </TooltipProvider>,
  );

  const trigger = screen.getByRole('button', { name: /Pi-studio/ });
  const badge = within(trigger).getByText('Update');
  expect(trigger.contains(badge)).toBe(true);
  expect(badge.className).toContain('bg-destructive');
  expect(badge.getAttribute('title')).toBe('v9.9.9 available');
});
