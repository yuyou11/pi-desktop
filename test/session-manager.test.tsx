// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { SessionSummary } from '../src/shared/protocol';

const { SettingsApp } = await import('../src/renderer/src/settings/SettingsApp');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { useDialogs, dialogs } = await import('../src/renderer/src/store/dialogs');

const archived = (id: string, title: string): SessionSummary =>
  ({
    id,
    kind: 'chat',
    title,
    projectPath: '/tmp/chat',
    cwd: '/tmp/chat',
    archived: true,
    updatedAt: 2000,
  }) as SessionSummary;

it('lists archived sessions in Settings, restores one, and batch-deletes checked ones', async () => {
  const url = location.href;
  history.replaceState(null, '', '#sessionManager');
  useDialogs.setState({ current: null });
  const rows = [
    archived('a', 'Archived A'),
    archived('b', 'Archived B'),
    { id: 'active', kind: 'work', title: 'Active task', archived: false, updatedAt: 3000 } as SessionSummary,
  ];
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'settings:get') return { locale: 'en' };
    if (channel === 'sessions:list') return rows;
    if (channel === 'sessions:unarchive') {
      const row = rows.find((x) => x.id === args[0]);
      if (row) row.archived = false;
      return row ? { ...row, archived: false } : null;
    }
    if (channel === 'sessions:inspect') return { worktree: null, branch: null, dirty: 0, unpushed: 0 };
    if (channel === 'sessions:remove') {
      const id = String(args[0]);
      const index = rows.findIndex((x) => x.id === id);
      if (index >= 0) rows.splice(index, 1);
      return { worktreeRemoved: false, branchKept: null };
    }
    if (channel === 'projects:list' || channel === 'work:folders' || channel === 'terminal:shells') return [];
    return null;
  });
  const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
  const { unmount } = render(
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>,
  );
  try {
    await waitFor(() => expect(screen.getByText('Archived A')).toBeTruthy());
    expect(screen.queryByText('Active task')).toBeNull();
    expect(screen.getByText('2 archived')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Unarchive' })[0]);
    });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('sessions:unarchive', 'a'));

    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Archived B' }));
    });
    expect(screen.getByText('1 selected')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Delete selected/ }));
    });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('sessions:remove', 'b'));
    expect(confirm).toHaveBeenCalledWith('Delete “Archived B”?', expect.any(String), 'Delete', true);
    await waitFor(() => expect(screen.queryByText('Archived B')).toBeNull());
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});
