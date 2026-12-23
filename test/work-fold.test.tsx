// @vitest-environment jsdom
import './renderer-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SessionMeta } from '@shared/protocol';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Transcript } from '@/components/thread/Transcript';
import { emptySession, replay } from '@/store/transcript';
import { setApp, useApp } from '@/store/app';
import type { SessionView } from '@/store/types';

const meta = { id: 'work-fold', cwd: '/project', title: 'Fold', kind: 'code' } as SessionMeta;

function show(session: SessionView, viewMode: 'normal' | 'thinking' | 'verbose' = 'normal') {
  setApp((state) => {
    state.sessions[meta.id] = session;
    state.prefs.viewMode = viewMode;
  });
  function Host() {
    const s = useApp((state) => state.sessions[meta.id]);
    return s ? <Transcript s={s} /> : null;
  }
  return render(
    <TooltipProvider>
      <Host />
    </TooltipProvider>,
  );
}

const readCall = (id: string, path: string) => ({
  type: 'toolCall' as const,
  id,
  name: 'read',
  arguments: { path },
});
const runCall = (id: string, command: string) => ({
  type: 'toolCall' as const,
  id,
  name: 'bash',
  arguments: { command },
});
const result = (id: string, name: string) => ({
  role: 'toolResult' as const,
  toolCallId: id,
  toolName: name,
  content: [],
});

beforeEach(() => {
  setApp((state) => {
    state.sessions = {};
    state.current = null;
  });
});

afterEach(() => {
  setApp((state) => {
    state.sessions = {};
    state.current = null;
  });
});

it('folds thinking, commands and reads above a reply and toggles the row', () => {
  const session = emptySession(meta);
  session.loaded = true;
  replay(
    session,
    [
      { role: 'user', content: 'Check the file' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Plan the change' },
          readCall('read-1', 'src/a.ts'),
          runCall('bash-1', 'npm test'),
        ],
      },
      result('read-1', 'read'),
      result('bash-1', 'bash'),
      { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    ],
    'normal',
  );
  show(session);

  const button = screen.getByRole('button', { name: '1 thinking round · 1 command · 1 file read' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  // The summary arrow sits at the right end of the row.
  expect(button.lastElementChild?.matches('svg')).toBe(true);
  expect(screen.queryByRole('button', { name: /Thought ·/ })).toBeNull();

  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Thought · Plan the change' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Ran a command, read a file' })).toBeTruthy();
  expect(screen.getByText('Done.')).toBeTruthy();
  const content = document.getElementById(button.getAttribute('aria-controls')!)!;
  expect(content.className).toContain('animate-collapsible-down');

  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Thought · Plan the change' })).toBeNull();
});

it('omits zero counts and counts repeated reads of one file once', () => {
  const session = emptySession(meta);
  session.loaded = true;
  replay(
    session,
    [
      { role: 'user', content: 'Check the file' },
      {
        role: 'assistant',
        content: [readCall('read-1', 'src/a.ts'), readCall('read-2', 'src/a.ts'), runCall('bash-1', 'npm test')],
      },
      result('read-1', 'read'),
      result('read-2', 'read'),
      result('bash-1', 'bash'),
      { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    ],
    'normal',
  );
  show(session);

  const button = screen.getByRole('button', { name: '1 command · 1 file read' });
  expect(button.textContent).not.toContain('0 ');
  expect(button.textContent).not.toContain('thinking');
});

it('starts a new summary before each assistant text block', () => {
  const session = emptySession(meta);
  session.loaded = true;
  replay(
    session,
    [
      { role: 'user', content: 'Check two things' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'First thought' },
          { type: 'text', text: 'First reply.' },
        ],
      },
      { role: 'assistant', content: [readCall('read-1', 'src/a.ts')] },
      result('read-1', 'read'),
      { role: 'assistant', content: [{ type: 'text', text: 'Second reply.' }] },
    ],
    'normal',
  );
  show(session);

  expect(document.querySelectorAll('[data-work-fold]')).toHaveLength(2);
  const first = screen.getByRole('button', { name: '1 thinking round' });
  const second = screen.getByRole('button', { name: '1 file read' });
  expect(first.getAttribute('aria-expanded')).toBe('false');
  expect(second.getAttribute('aria-expanded')).toBe('false');

  // The first summary only owns the work before the first reply.
  fireEvent.click(first);
  expect(screen.getByRole('button', { name: 'Thought · First thought' })).toBeTruthy();
  expect(screen.queryByTitle('Read a.ts')).toBeNull();
  expect(screen.getByText('First reply.')).toBeTruthy();
  expect(screen.getByText('Second reply.')).toBeTruthy();

  // The second summary stays independent.
  fireEvent.click(second);
  fireEvent.click(screen.getByRole('button', { name: 'Read a file' }));
  expect(screen.getByTitle('Read a.ts')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Thought · First thought' })).toBeTruthy();
});

it('keeps the fold open by default in detail view modes', () => {
  const session = emptySession(meta);
  session.loaded = true;
  replay(
    session,
    [
      { role: 'user', content: 'Check the file' },
      {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'Plan the change' }, readCall('read-1', 'src/a.ts')],
      },
      result('read-1', 'read'),
      { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    ],
    'verbose',
  );
  show(session, 'verbose');

  const button = screen.getByRole('button', { name: '1 thinking round · 1 file read' });
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByTitle('Read a.ts')).toBeTruthy();
});
