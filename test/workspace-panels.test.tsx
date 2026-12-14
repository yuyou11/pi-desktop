// @vitest-environment jsdom
import './renderer-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';
import type { SessionView } from '../src/renderer/src/store/types';

const panels = vi.hoisted(() => ({
  counts: {} as Record<string, number>,
  latest: {} as Record<string, SessionView>,
}));

// The panels themselves have their own tests; here they just count renders and expose the session they saw.
vi.mock('../src/renderer/src/components/workspace/Panels', async () => {
  const React = await import('react');
  const panel = (name: string) =>
    function MockPanel({ s }: { s: SessionView }) {
      panels.counts[name] = (panels.counts[name] ?? 0) + 1;
      panels.latest[name] = s;
      return React.createElement('div', { 'data-testid': `panel-${name}` }, s.statusText);
    };
  return {
    DiffPanel: panel('diff'),
    FilesPanel: panel('files'),
    PreviewPanel: panel('preview'),
    TasksPanel: panel('tasks'),
    WorkPanel: panel('progress'),
    DetailPanel: panel('detail'),
    WorkspaceFilePanel: panel('workspaceFile'),
  };
});

const { Workspace } = await import('../src/renderer/src/components/workspace/Workspace');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { setApp, updateSession, useApp } = await import('../src/renderer/src/store/app');
const { openWorkspaceTabs } = await import('../src/renderer/src/store/layout');

let id: string;
let sequence = 0;

function Harness() {
  const s = useApp((state) => state.sessions[id]);
  return (
    <TooltipProvider>
      <Workspace s={s} tabs={openWorkspaceTabs(s, true)} />
    </TooltipProvider>
  );
}

beforeEach(() => {
  panels.counts = {};
  panels.latest = {};
  id = `workspace-panels-${++sequence}`;
  const meta = {
    id,
    kind: 'code',
    cwd: '/project',
    projectPath: '/project',
    branch: 'topic',
    baseBranch: 'main',
    baseCommit: 'recorded',
  } as SessionMeta;
  const s = emptySession(meta);
  s.panels.diff = true;
  s.panels.files = true;
  s.activeTab = 'diff';
  setApp((state) => {
    state.sessions = { [id]: s };
    state.current = id;
    state.settings = {};
  });
});

it('keeps hidden tabs from rendering on session updates and catches them up when activated', () => {
  render(<Harness />);
  expect(panels.counts).toMatchObject({ diff: 1, files: 1 });
  expect(screen.getByTestId('panel-diff').textContent).toBe('');
  expect(screen.getByTestId('panel-files').textContent).toBe('');
  expect(panels.latest.files.statusText).toBe('');

  act(() => {
    updateSession(id, (s) => void (s.statusText = 'streaming 1'));
  });
  // The active tab follows the session; the hidden one does not even get the new prop.
  expect(panels.counts).toMatchObject({ diff: 2, files: 1 });
  expect(screen.getByTestId('panel-diff').textContent).toBe('streaming 1');
  expect(screen.getByTestId('panel-files').textContent).toBe('');
  expect(panels.latest.files.statusText).toBe('');

  fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
  expect(panels.counts).toMatchObject({ diff: 3, files: 2 });
  expect(screen.getByTestId('panel-files').textContent).toBe('streaming 1');

  act(() => {
    updateSession(id, (s) => void (s.statusText = 'streaming 2'));
  });
  expect(panels.counts).toMatchObject({ diff: 3, files: 3 });
  expect(screen.getByTestId('panel-files').textContent).toBe('streaming 2');

  fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
  expect(panels.counts).toMatchObject({ diff: 4, files: 4 });
  expect(screen.getByTestId('panel-diff').textContent).toBe('streaming 2');
});

it('hides every tab while the whole workspace is hidden', () => {
  render(<Harness />);
  expect(panels.counts).toMatchObject({ diff: 1, files: 1 });

  act(() => {
    updateSession(id, (s) => void (s.workspaceHidden = true));
  });
  expect(panels.counts).toMatchObject({ diff: 2, files: 1 });

  act(() => {
    updateSession(id, (s) => void (s.statusText = 'while hidden'));
  });
  expect(panels.counts).toMatchObject({ diff: 2, files: 1 });
  expect(screen.getByTestId('panel-diff').textContent).toBe('');

  act(() => {
    updateSession(id, (s) => void (s.workspaceHidden = false));
  });
  expect(panels.counts).toMatchObject({ diff: 3, files: 1 });
  expect(screen.getByTestId('panel-diff').textContent).toBe('while hidden');
});

it('freezes resource-backed file tabs and refreshes them when shown', () => {
  const resource = {
    id: 'resource:notes' as const,
    kind: 'file' as const,
    detail: { type: 'file' as const, path: 'notes.md', line: 1, loading: false, text: 'first' },
  };
  updateSession(id, (s) => {
    s.workspaceResources = [resource];
  });
  render(<Harness />);
  expect(panels.counts).toMatchObject({ diff: 1, workspaceFile: 1 });

  act(() => {
    updateSession(id, (s) => void (s.statusText = 'streaming'));
  });
  expect(panels.counts).toMatchObject({ diff: 2, workspaceFile: 1 });
  expect(panels.latest.workspaceFile.statusText).toBe('');

  fireEvent.click(screen.getByRole('tab', { name: 'notes.md' }));
  expect(panels.counts.workspaceFile).toBe(2);
  expect(screen.getByTestId('panel-workspaceFile').textContent).toBe('streaming');
});
