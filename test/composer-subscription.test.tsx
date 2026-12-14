// @vitest-environment jsdom
import './renderer-dom';
import { Profiler } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';

const { ComposerInput } = await import('../src/renderer/src/components/composer/ComposerInput');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { drafts, getDraft, sessionDraftKey, useDrafts } = await import('../src/renderer/src/store/drafts');
const { emptySession } = await import('../src/renderer/src/store/transcript');

const id = 'composer-subscription';
const key = sessionDraftKey(id);
const meta = { id, kind: 'code', title: 'Composer', cwd: '/repo', projectPath: '/repo' } as SessionMeta;

beforeEach(() => {
  useDrafts.setState({ drafts: {}, active: null });
  drafts.activate(key);
  setApp((st) => {
    st.current = id;
    st.view = 'code';
    st.sessions = { [id]: emptySession(meta) };
  });
});

it('does not re-render the composer for transcript-only streaming updates', () => {
  const onRender = vi.fn<(...args: unknown[]) => void>();
  render(
    <Profiler id="composer" onRender={onRender}>
      <ComposerInput placeholder="Message" />
    </Profiler>,
  );
  const before = onRender.mock.calls.length;

  act(() => {
    setApp((st) => {
      st.sessions[id].items = [{ kind: 'text', key: 'streaming', text: 'new tokens', live: true }];
    });
  });

  expect(onRender).toHaveBeenCalledTimes(before);
});

it('builds user history on demand when ArrowUp is pressed', () => {
  setApp((st) => {
    st.sessions[id].items = [{ kind: 'user', key: 'u1', text: 'Earlier message', attachments: [], delivered: true }];
  });
  render(<ComposerInput placeholder="Message" />);
  const input = screen.getByRole('textbox');

  fireEvent.keyDown(input, { key: 'ArrowUp' });

  expect(getDraft(key).text).toBe('Earlier message');
  expect(getApp().current).toBe(id);
});

it('does not re-render the full composer for transcript-only streaming updates', async () => {
  const { CodeComposer } = await import('../src/renderer/src/components/composer/Composers');
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
  const onRender = vi.fn<(...args: unknown[]) => void>();
  render(
    <TooltipProvider>
      <Profiler id="code-composer" onRender={onRender}>
        <CodeComposer />
      </Profiler>
    </TooltipProvider>,
  );
  const before = onRender.mock.calls.length;
  act(() => {
    setApp((st) => {
      st.sessions[id].items = [{ kind: 'text', key: 'streaming', text: 'new tokens', live: true }];
    });
  });
  expect(onRender).toHaveBeenCalledTimes(before);
});
