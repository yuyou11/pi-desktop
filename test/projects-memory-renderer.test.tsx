// @vitest-environment jsdom
import { deferred, invoke } from './renderer-dom';
import { toast } from 'sonner';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { WorkProject } from '../src/shared/protocol';

const { ProjectsPage } = await import('../src/renderer/src/projects/ProjectsPage');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { setApp } = await import('../src/renderer/src/store/app');

const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
const discardButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Discard changes' });
const chatMemory = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Chat memory' });
const editChatMemory = (value: string) => fireEvent.change(chatMemory(), { target: { value } });

function openProject(project: WorkProject) {
  setApp((state) => {
    state.workFolders = [project];
    state.openProject = project.path;
  });
  render(<ProjectsPage />, { wrapper: TooltipProvider });
}

it('keeps the archive read-only and saves only the edited memory while host notes refresh', async () => {
  const project: WorkProject = {
    path: '/reports',
    name: 'Reports',
    addedAt: 0,
    memory: 'Old shared note',
    chatMemory: 'Prefer tables',
    codeMemory: 'Use named constants',
  };
  openProject(project);
  expect(screen.getByLabelText<HTMLTextAreaElement>('Archived memory').readOnly).toBe(true);
  editChatMemory('Prefer bullet points');

  const refreshed = { ...project, codeMemory: 'Prefer early returns' };
  act(() => setApp((state) => void (state.workFolders = [refreshed])));
  const codeTab = screen.getByRole('tab', { name: 'Code memory' });
  fireEvent.mouseDown(codeTab, { button: 0, ctrlKey: false });
  expect((screen.getByRole('textbox', { name: 'Code memory' }) as HTMLTextAreaElement).value).toBe(
    'Prefer early returns',
  );

  invoke.mockResolvedValue([{ ...refreshed, chatMemory: 'Prefer bullet points' }]);
  fireEvent.click(saveButton());
  expect(invoke).toHaveBeenCalledExactlyOnceWith('work:update', project.path, { chatMemory: 'Prefer bullet points' });
  await waitFor(() => expect(saveButton().disabled).toBe(true));
  expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
});

it.each([
  { name: 'Chat notes', chatMemory: 'Use tables' },
  { name: 'Code notes', codeMemory: 'Use early returns' },
  { name: 'Archive only', memory: 'Old shared note' },
])('shows the memory badge only for active notes: $name', (fields) => {
  const project = { path: '/reports', addedAt: 0, ...fields };
  setApp((state) => {
    state.workFolders = [project];
    state.openProject = null;
  });
  render(<ProjectsPage />, { wrapper: TooltipProvider });
  expect(Boolean(screen.queryByText('Has memory'))).toBe(Boolean(project.chatMemory || project.codeMemory));
});

it('stops shadowing host notes when the draft is restored to the saved value', () => {
  const project = { path: '/reports', name: 'Reports', addedAt: 0, chatMemory: 'Use tables' };
  openProject(project);
  expect(screen.queryByText('Archived memory')).toBeNull();
  editChatMemory('Use bullet points');
  editChatMemory(project.chatMemory);
  expect(saveButton().disabled).toBe(true);

  act(() => setApp((state) => void (state.workFolders = [{ ...project, chatMemory: 'Use UTC dates' }])));
  expect(chatMemory().value).toBe('Use UTC dates');
});

it('keeps the draft after a failed save so the user can retry or discard it', async () => {
  const project = { path: '/reports', name: 'Reports', addedAt: 0, chatMemory: 'Use tables' };
  const error = vi.spyOn(toast, 'error');
  openProject(project);
  editChatMemory('Use bullet points');
  invoke.mockRejectedValueOnce(new Error('Could not save memory'));
  fireEvent.click(saveButton());

  await waitFor(() => expect(saveButton().disabled).toBe(false));
  expect(chatMemory().value).toBe('Use bullet points');
  expect(error).toHaveBeenCalledWith('Could not save memory');
  fireEvent.click(discardButton());
  expect(chatMemory().value).toBe(project.chatMemory);
  expect(saveButton().disabled).toBe(true);
});

it('keeps a newer edit even when it restores the empty text during a pending save', async () => {
  const project = { path: '/reports', name: 'Reports', addedAt: 0 };
  const pending = deferred<WorkProject[]>();
  invoke.mockReturnValueOnce(pending.promise);
  openProject(project);
  editChatMemory('Use bullet points');
  fireEvent.click(saveButton());
  expect(discardButton().disabled).toBe(true);

  editChatMemory('');
  await act(async () => pending.resolve([{ ...project, chatMemory: 'Use bullet points' }]));
  expect(chatMemory().value).toBe('');
  expect(saveButton().disabled).toBe(false);
});
