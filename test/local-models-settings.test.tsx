// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

it('deletes a specific speech model from its own context menu, not the whole speech category', async () => {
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
    const embeddingCard = screen.getByText('Embedding model').closest('section');
    fireEvent.contextMenu(embeddingCard!);
    const missingRemove = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(missingRemove.hasAttribute('data-disabled')).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    const speechCard = screen.getByText('Speech recognition model').closest('section');
    expect(speechCard).toBeTruthy();
    fireEvent.contextMenu(speechCard!);
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();

    const senseVoice = screen.getByRole('radio', { name: /SenseVoice-Small/ });
    fireEvent.contextMenu(senseVoice);
    const speechRemove = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(speechRemove.getAttribute('data-variant')).toBe('destructive');
    fireEvent.click(speechRemove);

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Delete SenseVoice-Small?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('localModels:delete', 'speech', 'sensevoice-small'));
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});

it('lists all four speech models with size and requirements and saves the selected one', async () => {
  const url = location.href;
  history.replaceState(null, '', '#localModels');
  let saved = { locale: 'en', speechModel: 'paraformer-zh-streaming' };
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'settings:get') return saved;
    if (channel === 'settings:set') {
      saved = { ...saved, ...(args[0] as Record<string, unknown>) };
      return saved;
    }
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
    await waitFor(() => expect(screen.getByText('SenseVoice-Small')).toBeTruthy());
    expect(screen.getByText('Fun-ASR-Nano-2512')).toBeTruthy();
    expect(screen.getByText('Qwen3-ASR-0.6B')).toBeTruthy();
    expect(screen.getByText(/226 MB · CPU only/)).toBeTruthy();
    expect(screen.getByText(/~896 MB · Runs on CPU/)).toBeTruthy();
    expect(screen.getByText(/~3\.9 GB · Runs on CPU/)).toBeTruthy();
    expect(screen.getByText(/~3\.8 GB · Runs on CPU/)).toBeTruthy();

    const qwen = screen.getByRole('radio', { name: /Qwen3-ASR-0\.6B/ });
    expect(qwen.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(qwen);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings:set', { speechModel: 'qwen3-asr' }));
    await waitFor(() => expect(qwen.getAttribute('aria-checked')).toBe('true'));
    expect(screen.queryByText(/not connected to Minutes yet/)).toBeNull();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('localModels:status', 'qwen3-asr'));
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});

it('configures the custom OpenAI-compatible local service', async () => {
  const url = location.href;
  history.replaceState(null, '', '#localModels');
  let saved: Record<string, unknown> = {
    locale: 'en',
    speechModel: 'paraformer-zh-streaming',
    customSpeech: { baseUrl: '', model: '', apiKey: '', startCommand: '', stopCommand: '' },
  };
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'settings:get') return saved;
    if (channel === 'settings:set') {
      saved = { ...saved, ...(args[0] as Record<string, unknown>) };
      return saved;
    }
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
    await waitFor(() => expect(screen.getByText('Custom local service (OpenAI-compatible)')).toBeTruthy());
    fireEvent.click(screen.getByRole('radio', { name: /Custom local service/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings:set', { speechModel: 'custom-openai' }));
    expect(await screen.findByText('Local service connection')).toBeTruthy();
    expect(screen.getByText('Enter an http(s) base URL and model name.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://127.0.0.1:8000/v1' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'whisper-1' } });
    fireEvent.change(screen.getByLabelText('API key (optional)'), { target: { value: 'secret' } });
    fireEvent.change(screen.getByLabelText('Start command (optional)'), {
      target: { value: 'whisper-server --port 8000' },
    });
    fireEvent.change(screen.getByLabelText('Stop command (optional)'), {
      target: { value: 'pkill -f whisper-server' },
    });
    expect(screen.getByText('POST http://127.0.0.1:8000/v1/audio/transcriptions')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('settings:set', {
        customSpeech: {
          baseUrl: 'http://127.0.0.1:8000/v1',
          model: 'whisper-1',
          apiKey: 'secret',
          startCommand: 'whisper-server --port 8000',
          stopCommand: 'pkill -f whisper-server',
        },
      }),
    );
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});

it('deletes the configured custom service without removing its VAD file', async () => {
  const url = location.href;
  history.replaceState(null, '', '#localModels');
  let saved: Record<string, unknown> = {
    locale: 'en',
    speechModel: 'custom-openai',
    customSpeech: {
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'whisper-1',
      apiKey: 'secret',
      startCommand: 'whisper-server --port 8000',
      stopCommand: 'pkill -f whisper-server',
    },
  };
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'settings:get') return saved;
    if (channel === 'settings:set') {
      saved = { ...saved, ...(args[0] as Record<string, unknown>) };
      return saved;
    }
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
    const custom = await screen.findByRole('radio', { name: /Custom local service/ });
    fireEvent.contextMenu(custom);
    const remove = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(remove.hasAttribute('data-disabled')).toBe(false);
    fireEvent.click(remove);

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Delete Custom local service (OpenAI-compatible)?')).toBeTruthy();
    expect(within(dialog).getByText('The saved local service URL and model name will be cleared.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('settings:set', {
        customSpeech: { baseUrl: '', model: '', apiKey: '', startCommand: '', stopCommand: '' },
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith('localModels:delete', 'speech', 'custom-openai');
  } finally {
    unmount();
    history.replaceState(null, '', url);
  }
});
