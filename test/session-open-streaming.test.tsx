// @vitest-environment jsdom
import './renderer-dom';
import { act } from '@testing-library/react';
import { deferred, invoke } from './renderer-dom';
import { beforeEach, expect, it } from 'vitest';
import type { OpenSessionResult, SessionMeta } from '../src/shared/protocol';

const { openSession, handleHostEvent } = await import('../src/renderer/src/store/actions');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { drafts, activeDraft, sessionDraftKey, useDrafts } = await import('../src/renderer/src/store/drafts');

const id = 'stream-open';
const meta = {
  id,
  kind: 'chat',
  title: 'Chat',
  cwd: '/tmp/chat',
  projectPath: null,
  updatedAt: 1,
} as unknown as SessionMeta;

const openResult = (overrides: Partial<OpenSessionResult> = {}): OpenSessionResult => ({
  meta,
  messages: [{ role: 'user', content: 'Please look', timestamp: 1 }],
  queuedPeers: [],
  isStreaming: true,
  isCompacting: false,
  hiddenMessages: 0,
  handoffMessages: 0,
  pending: [],
  model: null,
  thinking: null,
  levels: [],
  stats: null,
  ...overrides,
});

const flushFrame = () =>
  act(async () => {
    // Pure token deltas are coalesced on a short timer, not a frame.
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
  });

beforeEach(() => {
  useDrafts.setState({ drafts: {}, active: null });
  setApp((st) => {
    st.current = null;
    st.view = 'work';
    st.sessions = { [id]: emptySession(meta) };
  });
});

it('resumes the partial streaming reply included in an open snapshot', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'sessions:open')
      return openResult({
        streamingMessage: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Planning the answer' },
            { type: 'text', text: 'Hel' },
          ],
        },
      });
    return null;
  });

  await act(async () => void (await openSession(id)));

  const s = getApp().sessions[id];
  expect(s.running).toBe(true);
  expect(s.items.some((item) => item.kind === 'foot')).toBe(false);
  const live = s.items.find((item) => item.kind === 'text');
  expect(live).toMatchObject({ text: 'Hel', live: true });

  handleHostEvent({
    type: 'pi',
    sessionId: id,
    event: {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'lo' },
    },
  });
  await flushFrame();

  const texts = getApp()
    .sessions[id].items.filter((item) => item.kind === 'text')
    .map((item) => (item.kind === 'text' ? item.text : ''));
  expect(texts).toEqual(['Hello']);
});

it('shares one sessions:open call between concurrent opens of the same session', async () => {
  const opening = deferred<OpenSessionResult>();
  invoke.mockImplementation(async (channel) => {
    if (channel === 'sessions:open') return opening.promise;
    return null;
  });

  const first = openSession(id);
  const second = openSession(id);
  expect(invoke.mock.calls.filter(([channel]) => channel === 'sessions:open')).toHaveLength(1);
  opening.resolve(openResult());
  await act(async () => {
    await Promise.all([first, second]);
  });
  expect(getApp().sessions[id].loaded).toBe(true);
  expect(invoke.mock.calls.filter(([channel]) => channel === 'sessions:open')).toHaveLength(1);
});

it('marks a failed accepted prompt and brings its draft back', async () => {
  const draftKey = sessionDraftKey(id);
  drafts.activate(draftKey);
  drafts.clear(draftKey);
  setApp((st) => {
    const s = st.sessions[id];
    s.items.push({
      kind: 'user',
      key: 'failed-submission',
      text: 'Retry me',
      attachments: [],
      clientId: 'client-fail',
      queued: true,
      wire: 'Retry me',
      submission: { text: 'Retry me', attachments: [], clientId: 'client-fail' },
    });
    s.pendingUser.push('failed-submission');
  });

  handleHostEvent({
    type: 'notify',
    sessionId: id,
    message: 'The run failed before delivery.',
    level: 'error',
    clientId: 'client-fail',
  });
  await flushFrame();

  const item = getApp().sessions[id].items.find((i) => i.key === 'failed-submission');
  expect(item).toMatchObject({ kind: 'user', failed: true, queued: false });
  expect(activeDraft()?.text).toBe('Retry me');
});
