// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { HostEvent, PiEvent, SessionMeta } from '@shared/protocol';
import { DEFAULT_PR_BAR } from '@shared/pr-bar-settings';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { decodeCommandMessage } from '@shared/command-message';

const { PrBar } = await import('@/components/composer/PrBar');
const { TooltipProvider } = await import('@/components/ui/tooltip');
const { handleHostEvent, send } = await import('@/store/actions');
const { getApp, setApp } = await import('@/store/app');
const { drafts, getDraft, sessionDraftKey, useDrafts } = await import('@/store/drafts');
const { primeSuggestion, resumeSuggestion } = await import('@/store/predict');
const { emptySession } = await import('@/store/transcript');

const id = 'prediction-session';
const key = sessionDraftKey(id);
const meta = {
  id,
  kind: 'code',
  title: 'Prediction',
  cwd: '/repo',
  projectPath: '/repo',
  branch: 'feature',
  baseBranch: 'main',
} as SessionMeta;
const calls = () => invoke.mock.calls.filter(([channel]) => channel === 'sessions:suggest');
const ghost = () => getDraft(key).suggestion;
const pi = (event: PiEvent): HostEvent => ({ type: 'pi', sessionId: id, event });
const turn = (text: string) => [
  pi({ type: 'agent_start' }),
  pi({ type: 'message_end', message: { role: 'user', content: text } }),
  pi({ type: 'agent_settled', aborted: false }),
];

async function deliver(...events: HostEvent[]) {
  events.forEach(handleHostEvent);
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

beforeEach(() => {
  useDrafts.setState({ drafts: {}, active: null });
  drafts.activate(key);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  setApp((st) => {
    st.current = id;
    st.view = 'code';
    st.sessions = { [id]: emptySession(meta) };
    st.settings = { ...st.settings, ...DEFAULT_SETTINGS, sound: false, pet: false, prBar: DEFAULT_PR_BAR };
  });
  invoke.mockImplementation(async (channel) => {
    if (channel === 'sessions:prompt') return { disposition: 'started' };
    if (channel === 'sessions:suggest') return { text: 'Run the targeted regression test' };
    return null;
  });
});

it('requests a whole-conversation prediction after a delivered Composer message', async () => {
  drafts.setText(key, 'Review the changes');
  await send();
  expect(calls()).toHaveLength(0);
  await deliver(...turn('Review the changes'));
  expect(calls()).toEqual([['sessions:suggest', id, { model: 'session', modelId: null, context: 'all' }]]);
  expect(ghost()).toBe('Run the targeted regression test');
});

it('sends the PR Bar button prompt without asking for a prediction', async () => {
  drafts.setText(key, 'half-written user message');
  setApp((st) => {
    st.sessions[id].gitState = {
      dirty: ['index.ts'],
      ahead: 1,
      behind: 0,
      baseBehind: 0,
      base: 'main',
      upstream: null,
      hasRemote: true,
      forge: 'github',
    };
  });
  render(
    <TooltipProvider>
      <PrBar s={getApp().sessions[id]} overview />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create PR' }));
  const prompt = () => invoke.mock.calls.find(([channel]) => channel === 'sessions:prompt');
  await waitFor(() => expect(prompt()).toBeDefined());
  const { text } = prompt()![2] as { text: string };
  expect(decodeCommandMessage(text)).toMatchObject({ name: 'create-pr', user: false });
  // The action button must not overwrite or clear the draft the user is editing.
  expect(getDraft(key).text).toBe('half-written user message');
  await waitFor(() => expect(getDraft(key).sending).toBe(false));
  await deliver(...turn(text));
  expect(calls()).toHaveLength(0);
  expect(ghost()).toBeNull();
});

it('drops a delayed prediction if the user types and clears the draft', async () => {
  const reply = deferred<{ text: string }>();
  invoke.mockReturnValueOnce(reply.promise);
  const pending = primeSuggestion(id);
  drafts.setText(key, 'Different direction');
  drafts.setText(key, '');
  reply.resolve({ text: 'Stale suggestion' });
  await pending;
  expect(ghost()).toBeNull();
});

it('clears visible ghost text and ignores late predictions across new turns or host exit', async () => {
  await primeSuggestion(id);
  expect(ghost()).not.toBeNull();
  const reply = deferred<{ text: string }>();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((channel, ...args) =>
    channel === 'sessions:suggest' ? reply.promise : original(channel, ...args),
  );
  const pending = primeSuggestion(id);
  expect(ghost()).toBeNull();
  await deliver(pi({ type: 'agent_start' }), { type: 'host_exit', code: 1, stderr: '' });
  reply.resolve({ text: 'Stale suggestion' });
  await pending;
  expect(ghost()).toBeNull();
});

it('cancels a hidden prediction when an automated turn takes over in the same event batch', async () => {
  setApp((st) => void (st.settings.suggestionFullContext = false));
  await primeSuggestion(id);
  expect(calls()[0]).toEqual(['sessions:suggest', id, { model: 'session', modelId: null, context: 6 }]);
  drafts.setText(key, 'Review');
  await send();
  setApp((st) => void (st.current = null));
  await deliver(...turn('Review'), ...turn('Automated update'));
  setApp((st) => void (st.current = id));
  resumeSuggestion();
  expect(calls()).toHaveLength(1);
  expect(ghost()).toBeNull();
});
