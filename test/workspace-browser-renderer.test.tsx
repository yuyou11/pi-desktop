// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { BrowserTaskView } from '@shared/browser-task';
import type { SessionMeta } from '@shared/protocol';
import { BrowserTaskDock, BrowserTaskPane, useBrowserTaskApproval } from '@/components/workspace/BrowserTaskPane';
import { WorkspaceArtifact } from '@/components/workspace/WorkspaceArtifact';
import { WorkspaceBrowser } from '@/components/workspace/WorkspaceBrowser';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getApp, setApp } from '@/store/app';
import { notifyResource } from '@/store/resources';
import { emptySession } from '@/store/transcript';

const sid = 'browser-session';
const url = 'http://localhost:4188/';

it('keeps the browser controls in sync with real guest events', () => {
  const result = render(<WorkspaceBrowser id="resource:web" url={url} />, { wrapper: TooltipProvider });
  const guest = result.container.querySelector('webview')!;
  const back = vi.fn<() => void>();
  const forward = vi.fn<() => void>();
  const reload = vi.fn<() => void>();
  const loadURL = vi.fn<(url: string) => Promise<void>>().mockRejectedValue(new Error('Navigation failed'));
  Object.assign(guest, {
    canGoBack: () => true,
    canGoForward: () => true,
    goBack: back,
    goForward: forward,
    reload,
    loadURL,
  });
  invoke.mockResolvedValue(undefined);
  const address = screen.getByRole('textbox', { name: 'Web address' });
  const dispatch = (name: string, details = {}) => fireEvent(guest, Object.assign(new Event(name), details));
  expect(guest.getAttribute('src')).toBe(url);
  dispatch('did-navigate-in-page', { url: `${url}nested`, isMainFrame: false });
  dispatch('did-navigate', { url: 'file:///tmp/item' });
  expect(address).toHaveProperty('value', url);
  dispatch('did-start-loading');
  expect(guest.parentElement?.getAttribute('aria-busy')).toBe('true');
  dispatch('did-finish-load');
  dispatch('did-stop-loading');
  expect(guest.parentElement?.getAttribute('aria-busy')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(back).toHaveBeenCalledOnce();
  expect(forward).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  fireEvent.change(address, { target: { value: 'file:///tmp/item' } });
  fireEvent.submit(address.closest('form')!);
  expect(screen.getByRole('alert').textContent).toMatch(/valid HTTP/);
  fireEvent.change(address, { target: { value: `${url}next` } });
  fireEvent.submit(address.closest('form')!);
  expect(loadURL).toHaveBeenCalledWith(`${url}next`);
  dispatch('did-navigate', { url: `${url}next` });
  fireEvent.click(screen.getByRole('button', { name: 'Open in system browser' }));
  expect(invoke).toHaveBeenCalledWith('app:openExternal', `${url}next`);
  dispatch('did-fail-load', { errorCode: -3, isMainFrame: true });
  expect(screen.queryByRole('alert')).toBeNull();
  dispatch('did-fail-load', { errorCode: -2, isMainFrame: true });
  expect(screen.getByRole('alert').textContent).toMatch(/Could not load/);
  dispatch('did-finish-load');
  expect(screen.queryByRole('alert')).toBeNull();
  dispatch('render-process-gone');
  expect(screen.getByRole('alert').textContent).toMatch(/Could not load/);
});

it('loads the saved artifact, ignores stale results and replaces its guest only on version change', async () => {
  const first = deferred<unknown>();
  invoke.mockReturnValueOnce(first.promise);
  const result = render(<WorkspaceArtifact id="prototype" />);
  expect(screen.getByRole('status')).toBeTruthy();
  const version = (version: number) => [{ id: 'prototype', title: 'Prototype', version }];
  invoke.mockResolvedValue(version(2));
  act(() => notifyResource('artifacts'));
  await waitFor(() => expect(result.container.querySelector('webview')?.getAttribute('src')).toContain('?v=2'));
  const guest = result.container.querySelector('webview');
  await act(async () => first.resolve(version(1)));
  expect(result.container.querySelector('webview')).toBe(guest);
  invoke.mockResolvedValue(version(3));
  act(() => notifyResource('artifacts'));
  await waitFor(() => expect(result.container.querySelector('webview')?.getAttribute('src')).toContain('?v=3'));
  expect(result.container.querySelector('webview')).not.toBe(guest);
  invoke.mockRejectedValue(new Error('Deleted'));
  act(() => notifyResource('artifacts'));
  expect(await screen.findByRole('alert')).toBeTruthy();
});

it('asks before opening and preserves the task webview through a handoff', async () => {
  const task: BrowserTaskView = {
    id: 'task',
    url,
    origin: new URL(url).origin,
    phase: 'approval',
    tabs: [{ tabId: 'page-1', url, active: true, privateMode: false }],
    activeTabId: 'page-1',
  };
  let current: BrowserTaskView | null = task;
  setApp((state) => {
    state.sessions[sid] = emptySession({ id: sid, cwd: '/project', kind: 'code' } as SessionMeta);
  });
  invoke.mockImplementation(async (channel) => (channel === 'browser-task:state' ? current : undefined));
  function Approval() {
    return <BrowserTaskDock sid={sid} approval={useBrowserTaskApproval(sid)} />;
  }
  const approval = render(<Approval />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow this task' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
  expect(invoke).toHaveBeenCalledWith('browser-task:decide', sid, task.id, 'approve');
  expect(invoke).toHaveBeenCalledWith('browser-task:decide', sid, task.id, 'cancel');
  const active = { ...task, phase: 'active' } as const;
  current = active;
  await act(async () => notifyResource('browserTasks'));
  expect(getApp().sessions[sid].activeTab).toBe('resource:task');
  expect(screen.queryByRole('button', { name: 'Allow this task' })).toBeNull();
  const pane = render(<BrowserTaskPane sid={sid} task={active} visible />);
  const guest = pane.container.querySelector('webview');
  expect(invoke).toHaveBeenCalledWith('browser-task:visible', sid, task.id, true);
  const paused = { ...task, phase: 'paused', instructions: 'Confirm in the page' } as const;
  pane.rerender(<BrowserTaskPane sid={sid} task={paused} visible />);
  expect(screen.getByRole('status').textContent).toBe(paused.instructions);
  expect(pane.container.querySelector('webview')).toBe(guest);
  fireEvent.click(screen.getByRole('button', { name: 'Resume AI' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
  expect(invoke).toHaveBeenCalledWith('browser-task:decide', sid, task.id, 'resume');
  current = null;
  await act(async () => notifyResource('browserTasks'));
  expect(getApp().sessions[sid].workspaceResources).toEqual([]);
  pane.unmount();
  expect(invoke).toHaveBeenCalledWith('browser-task:visible', sid, task.id, false);
  approval.unmount();
  expect(invoke).toHaveBeenCalledWith('browser-task:select', null);
});
