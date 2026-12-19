// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { LocalModelStatus } from '../src/shared/local-models';

const { SettingsApp } = await import('../src/renderer/src/settings/SettingsApp');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');

const statuses: LocalModelStatus[] = [
  {
    id: 'embedding',
    ready: false,
    downloading: false,
    bytes: 0,
    totalBytes: 614 * 1024 * 1024,
    dir: '/tmp/knowledge/models',
    missing: ['onnx/model_quantized.onnx'],
  },
  {
    id: 'speech',
    ready: true,
    downloading: false,
    bytes: 237_202_501,
    totalBytes: 226 * 1024 * 1024,
    dir: '/tmp/speech/models',
    missing: [],
  },
];

it('shows the local model cards in Settings and starts a download', async () => {
  const url = location.href;
  history.replaceState(null, '', '#localModels');
  invoke.mockImplementation(async (channel) => {
    if (channel === 'settings:get') return { locale: 'en' };
    if (channel === 'localModels:status') return statuses;
    if (channel === 'projects:list' || channel === 'work:folders' || channel === 'terminal:shells') return [];
    return null;
  });
  const { unmount } = render(
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>,
  );
  try {
    await waitFor(() => expect(screen.getByText('Embedding model')).toBeTruthy());
    expect(screen.getByText('Speech recognition model')).toBeTruthy();
    expect(screen.getByText('Qwen3-Embedding-0.6B')).toBeTruthy();
    expect(screen.getByText('Paraformer-zh-streaming')).toBeTruthy();
    expect(screen.getByText('Not downloaded · ~614 MB')).toBeTruthy();
    expect(screen.getByText('Ready · 226.2 MB')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Download model' })).toHaveLength(1);

    await fireEvent.click(screen.getByRole('button', { name: 'Download model' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('localModels:download', 'embedding'));
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});
