// @vitest-environment jsdom
import './renderer-dom';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';

const { TaskDock } = await import('../src/renderer/src/components/thread/Transcript');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { setApp } = await import('../src/renderer/src/store/app');
const { toolFromArgs } = await import('../src/renderer/src/lib/tools');

const meta = { id: 'dock', kind: 'code', title: 'Dock', cwd: '/p', projectPath: '/p' } as SessionMeta;

beforeEach(() => {
  setApp((st) => {
    st.current = null;
    st.sessions = {};
  });
});

it('shows background tasks that outlive the turn above the composer', () => {
  setApp((st) => void (st.sessions = { [meta.id]: emptySession(meta) }));
  const { container } = render(<TaskDock sid={meta.id} />);
  expect(container.textContent).toBe('');

  const tool = toolFromArgs('t1', 'pidesk_task', { description: 'Check the layout' });
  tool.status = 'running';
  act(() =>
    setApp(
      (st) =>
        void st.sessions[meta.id].items.push({
          kind: 'group',
          key: 'g1',
          thoughts: [],
          tools: [tool],
          open: true,
        }),
    ),
  );
  expect(screen.getByRole('button', { name: /1 running task/i })).toBeTruthy();

  act(() => {
    setApp((st) => void (st.sessions[meta.id] = emptySession(meta)));
  });
  expect(screen.queryByRole('button')).toBeNull();
});
