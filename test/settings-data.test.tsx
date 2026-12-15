// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { DeepSeekExportSummary } from '../src/shared/deepseek';
import type { SessionMeta } from '../src/shared/protocol';

const { SettingsApp } = await import('../src/renderer/src/settings/SettingsApp');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { useDialogs } = await import('../src/renderer/src/store/dialogs');

it('imports DeepSeek history from Settings → Data and focuses the new session in the main window', async () => {
  const url = location.href;
  history.replaceState(null, '', '#data');
  useDialogs.setState({ current: null });
  const meta = { id: 'deepseek-session', kind: 'chat', title: 'DeepSeek chat' } as SessionMeta;
  const summary: DeepSeekExportSummary = {
    formatVersion: 3,
    account: 'me@example.com',
    chats: [{ id: 'flow-1', title: 'DeepSeek chat', updatedAt: 1000, messages: 2, attachments: 0, pinned: false }],
  };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'settings:get') return { locale: 'en' };
    if (channel === 'deepseek:pick') return '/tmp/deepseek-data.zip';
    if (channel === 'deepseek:scan') return summary;
    if (channel === 'deepseek:import') return [meta];
    if (channel === 'projects:list' || channel === 'work:folders' || channel === 'terminal:shells') return [];
    return null;
  });
  const { unmount } = render(
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>,
  );
  try {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import DeepSeek…' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Import Cherry Studio…' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import DeepSeek…' }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Import chat history')).toBeTruthy();
    expect(within(dialog).getByText('Account: me@example.com')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Import 1' }));
    });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('deepseek:import', { zip: '/tmp/deepseek-data.zip', ids: ['flow-1'] }),
    );
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('sessions:focus', 'deepseek-session'));
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});

it('starts with Settings groups folded and expands them on demand', () => {
  const url = location.href;
  history.replaceState(null, '', '#general');
  invoke.mockImplementation(async (channel) => {
    if (channel === 'settings:get') return { locale: 'en' };
    if (channel === 'projects:list' || channel === 'work:folders' || channel === 'terminal:shells') return [];
    return null;
  });
  const { unmount } = render(
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>,
  );
  try {
    const nav = screen.getByRole('navigation');
    expect(within(nav).queryByText('Basics')).toBeNull();
    const general = within(nav).getByText('General').closest('li')!;
    fireEvent.click(general.querySelector('button')!);
    expect(within(nav).getByText('Basics')).toBeTruthy();
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});
