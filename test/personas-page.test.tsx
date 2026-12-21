// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PersonasPage } from '@/personas/PersonasPage';
import { TooltipProvider } from '@/components/ui/tooltip';
import { systemPersona } from '@shared/personas';

it('shows the built-in system persona as read-only and without delete', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'personas:list') return [systemPersona()];
    return null;
  });
  render(
    <TooltipProvider>
      <PersonasPage />
    </TooltipProvider>,
  );
  const card = await screen.findByRole('button', { name: 'pi-desktop系统助手' });
  expect(card.textContent).toContain('语音识别模型');

  fireEvent.contextMenu(card);
  expect(await screen.findByRole('menuitem', { name: 'View' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });

  fireEvent.click(card);
  expect(
    await screen.findByText(
      'Provided by Pi Desktop. You can use it for a session, but it cannot be edited or deleted.',
    ),
  ).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).readOnly).toBe(true);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Description/ }).readOnly).toBe(true);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Simulated identity' }).readOnly).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull());
});

const customPersona = (id: string, name: string) => ({
  id,
  name,
  description: 'A custom helper.',
  identity: 'Helps carefully.',
  personality: '',
  background: '',
  requirements: '',
  replaceIdentity: false,
  cover: null,
  createdAt: 1,
  updatedAt: 1,
});

it('drags a persona card into a team and saves the new member list', async () => {
  const lead = customPersona('persona-lead', 'Lead');
  const member = customPersona('persona-member', 'Member');
  const team = {
    id: 'team-lab',
    name: 'Lab',
    leadId: lead.id,
    memberIds: [lead.id],
    createdAt: 1,
    updatedAt: 1,
  };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'personas:list') return [systemPersona(), lead, member];
    if (channel === 'personas:teams') return [team];
    return null;
  });
  render(
    <TooltipProvider>
      <PersonasPage />
    </TooltipProvider>,
  );
  const card = await screen.findByRole('button', { name: 'Member' });
  const region = await screen.findByRole('region', { name: 'Lab' });
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    clearData: () => data.clear(),
    setDragImage: () => {},
    types: [] as string[],
    files: [] as File[],
    items: [] as DataTransferItem[],
    effectAllowed: 'all',
    dropEffect: 'none',
  };
  fireEvent.dragStart(card, { dataTransfer });
  fireEvent.dragOver(region, { dataTransfer });
  expect(await screen.findByText('Drop here to add to the team')).toBeTruthy();
  fireEvent.drop(region, { dataTransfer });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      'personas:saveTeam',
      expect.objectContaining({ id: 'team-lab', leadId: lead.id, memberIds: [lead.id, member.id] }),
    ),
  );
});

it('creates a persona directly inside a team and adds it to the team', async () => {
  const lead = customPersona('persona-lead', 'Lead');
  const team = {
    id: 'team-lab',
    name: 'Lab',
    leadId: lead.id,
    memberIds: [lead.id],
    createdAt: 1,
    updatedAt: 1,
  };
  invoke.mockImplementation(async (channel: string, payload: any) => {
    if (channel === 'personas:list') return [systemPersona(), lead];
    if (channel === 'personas:teams') return [team];
    if (channel === 'personas:save') {
      return { ...payload, cover: null, createdAt: 2, updatedAt: 2 };
    }
    if (channel === 'personas:saveTeam') return payload;
    return null;
  });
  render(
    <TooltipProvider>
      <PersonasPage />
    </TooltipProvider>,
  );
  const region = await screen.findByRole('region', { name: 'Lab' });
  fireEvent.click(within(region).getByRole('button', { name: 'New persona here' }));
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Inside' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('personas:save', expect.objectContaining({ name: 'Inside' })),
  );
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      'personas:saveTeam',
      expect.objectContaining({ id: 'team-lab', memberIds: [lead.id, expect.any(String)] }),
    ),
  );
});
