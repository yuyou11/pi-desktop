// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LocalModelStatus } from '../src/shared/local-models';
import type { MinutesRecording } from '../src/shared/minutes';

const { MinutesPage } = await import('../src/renderer/src/minutes/MinutesPage');
const { useMinutes } = await import('../src/renderer/src/store/minutes');
const { getApp, setApp } = await import('../src/renderer/src/store/app');

const speechStatus = (ready: boolean): LocalModelStatus[] => [
  {
    id: 'speech',
    ready,
    downloading: false,
    bytes: ready ? 237_202_501 : 0,
    totalBytes: 226 * 1024 * 1024,
    dir: '/tmp/speech',
    missing: ready ? [] : ['encoder.int8.onnx'],
  },
];

const saved: MinutesRecording = {
  id: 'min_saved',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_005_000,
  endedAt: 1_700_000_005_000,
  durationMs: 5000,
  status: 'saved',
  text: 'old transcript',
};
const active: MinutesRecording = {
  id: 'min_active',
  createdAt: 1_700_000_010_000,
  updatedAt: 1_700_000_012_000,
  endedAt: null,
  durationMs: 2000,
  status: 'recording',
  text: 'live transcript',
};

beforeEach(() => {
  setApp((state) => {
    state.minutesPage = true;
  });
  useMinutes.setState({
    recordings: [],
    selectedId: null,
    screen: 'list',
    modelReady: null,
    loaded: false,
    level: 0,
    starting: false,
    stopping: false,
    error: null,
  });
  invoke.mockReset();
});

it('shows the download hint after starting a new recording when the speech model is missing', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(false);
    if (channel === 'minutes:list') return [];
    return null;
  });
  render(<MinutesPage />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'New recording' })).toBeTruthy());
  expect(
    screen.queryByText('Please download the speech recognition model in Settings → Local models first.'),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New recording' }));
  expect(
    screen.getByText('Please download the speech recognition model in Settings → Local models first.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(screen.getByRole('button', { name: 'New recording' })).toBeTruthy();
});

it('opens the recorder from the plus button with a start button and disabled pause', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [];
    return null;
  });
  render(<MinutesPage />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'New recording' })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'New recording' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start recording' })).toBeTruthy());
  const pause = screen.getByRole<HTMLButtonElement>('button', { name: 'Pause recording' });
  expect(pause.disabled).toBe(true);
  expect(pause.className).toContain('border-black');
  expect(screen.getByText('Speech recognition results will appear here.')).toBeTruthy();
});

it('shows saved audio and text and lets an unfinished recording return to the recorder', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [active, saved];
    return null;
  });
  const { container } = render(<MinutesPage />);
  await waitFor(() => expect(screen.getByText('old transcript')).toBeTruthy());
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'New recording' }).disabled).toBe(true);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /old transcript/ }));
  });
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Transcript' }).value).toBe('old transcript');
  const audio = container.querySelector('audio');
  expect(audio?.getAttribute('src')).toContain('pidesk-minutes://min_saved/audio.wav');
  expect(audio?.hasAttribute('controls')).toBe(false);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  expect(screen.getByRole('slider', { name: 'Playback position' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  await waitFor(() => expect(play).toHaveBeenCalled());
  fireEvent.play(audio!);
  expect(await screen.findByRole('button', { name: 'Pause playback' })).toBeTruthy();
  Object.defineProperty(audio!, 'paused', { configurable: true, value: false });
  fireEvent.click(screen.getByRole('button', { name: 'Pause playback' }));
  expect(pause).toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /live transcript/ }));
  });
  expect(screen.getByRole('button', { name: 'Stop and save' })).toBeTruthy();
  expect(screen.getByText('live transcript')).toBeTruthy();
});

it('adds the minutes entry to the Chat sidebar nav', async () => {
  const { Sidebar } = await import('../src/renderer/src/components/layout/Sidebar');
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
  setApp((state) => {
    state.view = 'work';
    state.minutesPage = false;
    state.current = null;
    state.sessions = {};
  });
  render(
    <TooltipProvider delayDuration={0}>
      <Sidebar />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Minutes' }));
  expect(getApp().minutesPage).toBe(true);
});

it('renames and deletes history entries from the context menu with confirmation', async () => {
  const { DialogHost } = await import('../src/renderer/src/components/dialogs/DialogHost');
  const renamed = { ...saved, title: 'Weekly sync' };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'minutes:rename') return renamed;
    if (channel === 'minutes:delete') return null;
    return null;
  });
  setApp((state) => {
    state.minutesPage = true;
  });
  render(
    <>
      <MinutesPage />
      <DialogHost />
    </>,
  );
  const row = await screen.findByRole('button', { name: /old transcript/ });
  fireEvent.contextMenu(row);
  const openFolder = await screen.findByRole('menuitem', { name: 'Open containing folder' });
  const remove = screen.getByRole('menuitem', { name: 'Delete' });
  expect(remove.getAttribute('data-variant')).toBe('destructive');
  fireEvent.click(openFolder);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:reveal', saved.id));

  fireEvent.contextMenu(row);
  const rename = await screen.findByRole('menuitem', { name: 'Rename' });
  fireEvent.click(rename);
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Weekly sync' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:rename', saved.id, 'Weekly sync'));
  expect(await screen.findByText('Weekly sync')).toBeTruthy();

  fireEvent.contextMenu(screen.getByRole('button', { name: /old transcript/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Delete minutes?')).toBeTruthy();
  const confirm = within(dialog).getByRole('button', { name: 'Delete' });
  expect(confirm.className).toContain('bg-destructive');
  fireEvent.click(confirm);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:delete', saved.id));
  await waitFor(() => expect(screen.queryByText('old transcript')).toBeNull());
});

it('disables opening the folder for unfinished recordings', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [active];
    return null;
  });
  render(<MinutesPage />);
  const row = await screen.findByRole('button', { name: /live transcript/ });
  fireEvent.contextMenu(row);
  const openFolder = await screen.findByRole('menuitem', { name: 'Open containing folder' });
  expect(openFolder.hasAttribute('data-disabled')).toBe(true);
  fireEvent.click(openFolder);
  expect(invoke).not.toHaveBeenCalledWith('minutes:reveal', active.id);
});

it('edits and saves the transcript of a completed recording', async () => {
  const edited = { ...saved, text: 'corrected transcript', updatedAt: saved.updatedAt + 1000 };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'minutes:updateText') return edited;
    return null;
  });
  render(<MinutesPage />);
  const row = await screen.findByRole('button', { name: /old transcript/ });
  await act(async () => {
    fireEvent.click(row);
  });
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Transcript' });
  expect(box.value).toBe('old transcript');
  fireEvent.change(box, { target: { value: 'corrected transcript' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:updateText', saved.id, 'corrected transcript'));
  await waitFor(() =>
    expect(useMinutes.getState().recordings.find((recording) => recording.id === saved.id)?.text).toBe(
      'corrected transcript',
    ),
  );
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save text' })).toBeNull());
});

it('shows a thinking state while summarizing and re-summarizes from the source transcript', async () => {
  const summarized = { ...saved, summary: 'First summary' };
  const pending = deferred<MinutesRecording>();
  let summaryCalls = 0;
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'minutes:summarize') {
      summaryCalls += 1;
      return summaryCalls === 1 ? summarized : pending.promise;
    }
    return null;
  });
  render(<MinutesPage />);
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /old transcript/ }));
  });
  const summaryButton = await screen.findByRole<HTMLButtonElement>('button', { name: 'AI summary' });
  expect(summaryButton.disabled).toBe(false);
  fireEvent.click(summaryButton);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:summarize', saved.id, null));
  expect(await screen.findByText('First summary')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'AI summary' }));
  await waitFor(() => expect(summaryCalls).toBe(2));
  const thinking = await screen.findByRole('status');
  expect(thinking.textContent).toContain('Thinking…');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Thinking…' }).disabled).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith('minutes:summarize', saved.id, null);

  await act(async () => {
    pending.resolve({ ...summarized, summary: 'Second summary' });
  });
  expect(await screen.findByText('Second summary')).toBeTruthy();
  expect(screen.queryByText('First summary')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it('saves a dirty transcript before asking the model to summarize it', async () => {
  const edited = { ...saved, text: 'corrected transcript' };
  const summarized = { ...edited, summary: 'Summary of the edit' };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'minutes:updateText') return edited;
    if (channel === 'minutes:summarize') return summarized;
    return null;
  });
  render(<MinutesPage />);
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /old transcript/ }));
  });
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Transcript' });
  fireEvent.change(box, { target: { value: 'corrected transcript' } });
  fireEvent.click(screen.getByRole('button', { name: 'AI summary' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:updateText', saved.id, 'corrected transcript'));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:summarize', saved.id, null));
  expect(await screen.findByText('Summary of the edit')).toBeTruthy();
});

it('defaults the summary model picker to the conversation default and can pass a chosen model', async () => {
  const models = [
    {
      provider: 'openai',
      id: 'gpt-4o',
      name: 'GPT-4o',
      contextWindow: 128000,
      maxTokens: 16384,
      reasoning: false,
      supportsFast: false,
      input: ['text'],
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    },
    {
      provider: 'anthropic',
      id: 'claude-sonnet',
      name: 'Claude Sonnet',
      contextWindow: 200000,
      maxTokens: 16384,
      reasoning: true,
      supportsFast: false,
      input: ['text'],
      cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
    },
  ];
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'models:list') return { models, defaultModel: 'openai/gpt-4o' };
    if (channel === 'minutes:summarize') return { ...saved, summary: 'Chosen model summary' };
    return null;
  });
  render(<MinutesPage />);
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /old transcript/ }));
  });
  const picker = await screen.findByRole('combobox', { name: 'AI summary model' });
  expect(picker.textContent).toContain('Conversation default');
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('models:list'));

  fireEvent.pointerDown(picker, { button: 0, ctrlKey: false, pointerType: 'mouse', pointerId: 1 });
  const option = await screen.findByRole('option', { name: 'Claude Sonnet' });
  fireEvent.click(option);
  expect(picker.textContent).toContain('Claude Sonnet');
  fireEvent.click(screen.getByRole('button', { name: 'AI summary' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('minutes:summarize', saved.id, 'anthropic/claude-sonnet'));
  expect(await screen.findByText('Chosen model summary')).toBeTruthy();
});

it('plays an exit animation before leaving the minutes page for another view', async () => {
  const { Main } = await import('../src/renderer/src/components/layout/Main');
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [saved];
    if (channel === 'artifacts:list') return [];
    return null;
  });
  setApp((state) => {
    state.view = 'work';
    state.current = null;
    state.welcomeKind = 'chat';
    state.minutesPage = true;
    state.sessions = {};
  });
  const { container } = render(
    <TooltipProvider>
      <Main />
    </TooltipProvider>,
  );
  expect(await screen.findByText('old transcript')).toBeTruthy();
  expect(container.querySelector('.minutes-page-leave')).toBeNull();

  await act(async () => {
    setApp((state) => {
      state.minutesPage = false;
    });
  });
  expect(container.querySelector('.minutes-page-leave')).toBeTruthy();
  await waitFor(() => expect(container.querySelector('.minutes-page-leave')).toBeNull());
});

it('loads the status of the speech model selected in settings', async () => {
  setApp((state) => {
    state.settings = { ...state.settings, speechModel: 'qwen3-asr' };
  });
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [];
    return null;
  });
  try {
    render(<MinutesPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New recording' })).toBeTruthy());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('localModels:status', 'qwen3-asr'));
    fireEvent.click(screen.getByRole('button', { name: 'New recording' }));
    expect(await screen.findByRole('button', { name: 'Start recording' })).toBeTruthy();
  } finally {
    setApp((state) => {
      state.settings = { ...state.settings, speechModel: 'paraformer-zh-streaming' };
    });
  }
});

it('asks for the local service config before recording with the custom speech model', async () => {
  setApp((state) => {
    state.settings = {
      ...state.settings,
      speechModel: 'custom-openai',
      customSpeech: { baseUrl: '', model: '', apiKey: '', startCommand: '', stopCommand: '' },
    };
  });
  invoke.mockImplementation(async (channel) => {
    if (channel === 'localModels:status') return speechStatus(true);
    if (channel === 'minutes:list') return [];
    return null;
  });
  try {
    render(<MinutesPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New recording' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'New recording' }));
    expect(
      await screen.findByText('Configure the local speech service in Settings → Local models first.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
  } finally {
    setApp((state) => {
      state.settings = {
        ...state.settings,
        speechModel: 'paraformer-zh-streaming',
        customSpeech: { baseUrl: '', model: '', apiKey: '', startCommand: '', stopCommand: '' },
      };
    });
  }
});
