import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { PersonaBook } from '../src/agent/personas';
import { registerPersonaTool, type PersonaManageHost } from '../src/agent/persona-tools';
import { Store } from '../src/agent/store';
import {
  PERSONA_MANAGE_TOOL,
  SYSTEM_PERSONA_ID,
  type PersonaDraft,
  type PersonaTeamDraft,
} from '../src/shared/personas';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-tool-'));
  const book = new PersonaBook(new Store(dir), dir);
  const host: PersonaManageHost = {
    list: () => book.list(),
    save: (draft: PersonaDraft) => book.save(draft),
    remove: (id: string) => book.remove(id),
    teams: () => book.teams(),
    saveTeam: (draft: PersonaTeamDraft) => book.saveTeam(draft),
    removeTeam: (id: string) => book.removeTeam(id),
  };
  const tools = new Map<string, any>();
  registerPersonaTool({ registerTool: (tool: any) => tools.set(tool.name, tool) } as unknown as ExtensionAPI, host);
  return { dir, book, tools, tool: tools.get(PERSONA_MANAGE_TOOL) };
}

describe('pidesk_persona_manage', () => {
  it('lists, creates, updates and removes personas and teams', async () => {
    const { dir, book, tool } = setup();
    const created = await tool.execute('c1', {
      action: 'save_persona',
      name: 'Researcher',
      description: 'Finds sources.',
      identity: 'A careful researcher.',
    });
    const id = created.details.persona.id as string;
    expect(book.get(id)).toMatchObject({ name: 'Researcher', identity: 'A careful researcher.' });

    await tool.execute('c2', { action: 'save_persona', id, requirements: 'Cite sources.' });
    expect(book.get(id)).toMatchObject({
      name: 'Researcher',
      identity: 'A careful researcher.',
      requirements: 'Cite sources.',
    });

    const listed = await tool.execute('c3', { action: 'list' });
    expect(listed.content[0].text).toContain(`${id} · Researcher`);
    expect(listed.details.personas.map((card: any) => card.id)).toContain(SYSTEM_PERSONA_ID);

    const team = await tool.execute('c4', {
      action: 'save_team',
      name: 'Research team',
      lead_id: SYSTEM_PERSONA_ID,
      member_ids: [SYSTEM_PERSONA_ID, id],
    });
    const teamId = team.details.team.id as string;
    expect(book.teamsLedBy(SYSTEM_PERSONA_ID)[0].members.map((card) => card.id)).toEqual([id]);

    const inTeam = await tool.execute('c5', {
      action: 'save_persona',
      name: 'Reviewer',
      identity: 'Reviews carefully.',
      team_id: teamId,
    });
    expect(book.teams().find((item) => item.id === teamId)?.memberIds).toContain(inTeam.details.persona.id);

    await tool.execute('c6', { action: 'remove_team', id: teamId });
    expect(book.teams()).toEqual([]);
    await tool.execute('c7', { action: 'remove_persona', id });
    expect(book.get(id)).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to change or remove the built-in system persona and names missing ids', async () => {
    const { dir, tool } = setup();
    await expect(
      tool.execute('c1', { action: 'save_persona', id: SYSTEM_PERSONA_ID, name: 'Changed' }),
    ).rejects.toThrow(/built-in|pi-desktop系统助手/i);
    await expect(tool.execute('c2', { action: 'remove_persona', id: SYSTEM_PERSONA_ID })).rejects.toThrow(
      /built-in|pi-desktop系统助手/i,
    );
    await expect(tool.execute('c3', { action: 'save_persona', id: 'missing-id', name: 'X' })).rejects.toThrow(
      /No persona/,
    );
    await expect(tool.execute('c4', { action: 'save_team', name: '' })).rejects.toThrow(/team name/);
    await expect(tool.execute('c5', { action: 'remove_team', id: 'missing-id' })).rejects.toThrow(/No persona team/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
