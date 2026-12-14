// @vitest-environment jsdom
import './renderer-dom';
import { Profiler } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';

const { useSessionSummaries, setApp } = await import('../src/renderer/src/store/app');
const { emptySession } = await import('../src/renderer/src/store/transcript');

const id = 'summary-session';
const meta = {
  id,
  kind: 'code',
  title: 'Summary session',
  projectPath: '/repo',
  cwd: '/repo',
} as SessionMeta;

function Probe() {
  const list = useSessionSummaries();
  return (
    <div>
      <span data-testid="count">{list.length}</span>
      <span data-testid="title">{list[0]?.meta.title}</span>
      <span data-testid="running">{String(list[0]?.running ?? false)}</span>
    </div>
  );
}

beforeEach(() => {
  setApp((st) => {
    st.sessions = { [id]: emptySession(meta) };
    st.current = id;
  });
});

it('keeps the summary list stable across streaming transcript writes', () => {
  const onRender = vi.fn<(...args: unknown[]) => void>();
  render(
    <Profiler id="probe" onRender={onRender}>
      <Probe />
    </Profiler>,
  );
  const before = onRender.mock.calls.length;
  act(() => {
    setApp((st) => {
      st.sessions[id].items = [{ kind: 'text', key: 'stream', text: 'new tokens', live: true }];
    });
  });
  expect(onRender).toHaveBeenCalledTimes(before);
  expect(screen.getByTestId('count').textContent).toBe('1');

  act(() => {
    setApp((st) => {
      st.sessions[id].running = true;
    });
  });
  expect(onRender.mock.calls.length).toBeGreaterThan(before);
  expect(screen.getByTestId('running').textContent).toBe('true');
});

it('publishes metadata changes', () => {
  render(<Probe />);
  act(() => {
    setApp((st) => {
      st.sessions[id].meta = { ...meta, title: 'Renamed' };
    });
  });
  expect(screen.getByTestId('title').textContent).toBe('Renamed');
});

it('notifies mounted probes only when a summary field changed', () => {
  const onRender = vi.fn<(...args: unknown[]) => void>();
  render(
    <Profiler id="probe" onRender={onRender}>
      <Probe />
    </Profiler>,
  );
  const before = onRender.mock.calls.length;
  act(() => {
    setApp((st) => {
      st.sessions[id].items = [{ kind: 'text', key: 'stream', text: 'more tokens', live: true }];
    });
  });
  expect(onRender.mock.calls.length).toBe(before);
});
