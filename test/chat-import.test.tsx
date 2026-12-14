// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SessionMeta } from '@shared/protocol';

const { DialogHost } = await import('../src/renderer/src/components/dialogs/DialogHost');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { setApp } = await import('../src/renderer/src/store/app');
const { dialogs, useDialogs } = await import('../src/renderer/src/store/dialogs');

beforeEach(() => {
  useDialogs.setState({ current: null });
  setApp((st) => {
    st.chatImport = null;
  });
});

function mountDialog() {
  return render(
    <TooltipProvider>
      <DialogHost />
    </TooltipProvider>,
  );
}

describe('chat-history import dialog', () => {
  it('sends the picked Cherry Studio conversations to cherry:import', async () => {
    const meta = { id: 'cherry-session', kind: 'chat', title: 'Cherry chat' } as SessionMeta;
    invoke.mockImplementation(async (channel) => (channel === 'cherry:import' ? [meta] : null));
    const decision = dialogs.chatImport('cherry', '/tmp/cherry-backup.zip', {
      account: null,
      chats: [
        { id: 'topic:1', title: 'Cherry chat', updatedAt: 1000, messages: 2, attachments: 0, pinned: false },
        {
          id: 'agent:2',
          title: 'Agent run',
          updatedAt: 2000,
          messages: 3,
          attachments: 1,
          pinned: false,
          kind: 'agent',
          imported: true,
        },
      ],
    });
    mountDialog();
    expect(screen.getByText('Import Cherry Studio history')).toBeTruthy();
    expect(screen.getByText('Agent')).toBeTruthy();
    // The already imported agent row is not selected; only the new topic is.
    expect(screen.getByText('1 selected')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import 1' }));
    });
    await expect(decision).resolves.toEqual([meta]);
    expect(invoke).toHaveBeenCalledWith('cherry:import', {
      path: '/tmp/cherry-backup.zip',
      ids: ['topic:1'],
    });
  });

  it('keeps DeepSeek exports on deepseek:import', async () => {
    const meta = { id: 'deepseek-session', kind: 'chat', title: 'DeepSeek chat' } as SessionMeta;
    invoke.mockImplementation(async (channel) => (channel === 'deepseek:import' ? [meta] : null));
    const decision = dialogs.chatImport('deepseek', '/tmp/deepseek-data.zip', {
      account: 'me@example.com',
      chats: [{ id: 'flow-1', title: 'DeepSeek chat', updatedAt: 1000, messages: 2, attachments: 0, pinned: false }],
    });
    mountDialog();
    expect(screen.getByText('Import chat history')).toBeTruthy();
    expect(screen.getByText('Account: me@example.com')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import 1' }));
    });
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    await expect(decision).resolves.toEqual([meta]);
    expect(invoke).toHaveBeenCalledWith('deepseek:import', { zip: '/tmp/deepseek-data.zip', ids: ['flow-1'] });
  });
});
