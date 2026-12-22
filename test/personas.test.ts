// Persona cards: the prompt sections they add to a session, the editor preview, and the store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PersonaBook } from '../src/agent/personas';
import { sessionHandlers } from '../src/agent/handlers';
import type { SessionHub } from '../src/agent/hub';
import { Store } from '../src/agent/store';
import {
  PERSONA_LIMITS,
  PERSONA_SECTION,
  PERSONA_SUFFIX_SECTION,
  SYSTEM_PERSONA_ID,
  isSystemPersona,
  personaPreview,
  personaPromptParts,
  systemPersona,
  type PersonaCard,
} from '../src/shared/personas';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const card = (patch: Partial<PersonaCard> = {}): PersonaCard => ({
  id: 'persona-1',
  name: 'Architect',
  description: '',
  identity: 'A backend engineer.',
  personality: '',
  background: '',
  requirements: '',
  replaceIdentity: false,
  cover: null,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

const book = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-'));
  return { dir, book: new PersonaBook(new Store(dir), dir) };
};

const draft = (patch: Partial<Parameters<PersonaBook['save']>[0]> = {}) => ({
  id: 'persona-1',
  name: 'A',
  description: '',
  identity: '',
  personality: '',
  background: '',
  requirements: '',
  ...patch,
});

describe('personaPromptParts', () => {
  it('is null when the card says nothing', () => {
    expect(personaPromptParts(card({ name: '', identity: '' }))).toBeNull();
    expect(personaPromptParts(undefined)).toBeNull();
  });

  it('splits identity fields into the persona section and requirements into the suffix', () => {
    const parts = personaPromptParts(card({ requirements: 'Lead with the conclusion.' }));
    expect(parts?.prefix).toContain('# Persona: Architect');
    expect(parts?.prefix).toContain('## Identity\nA backend engineer.');
    expect(parts?.prefix).not.toContain('## Personality');
    expect(parts?.suffix).toContain('## Working with the user\nLead with the conclusion.');
    expect(parts?.replaceIdentity).toBe(false);
  });

  it('keeps a requirements-only card as its own suffix', () => {
    const parts = personaPromptParts(card({ identity: '', requirements: 'Be brief.' }));
    expect(parts?.prefix).toBeNull();
    expect(parts?.suffix).toContain('Be brief.');
  });

  it('marks replaceIdentity only when the card describes an identity', () => {
    expect(personaPromptParts(card({ replaceIdentity: true }))?.replaceIdentity).toBe(true);
    expect(
      personaPromptParts(
        card({
          identity: '',
          personality: '',
          background: '',
          requirements: 'Be brief.',
          replaceIdentity: true,
        }),
      )?.replaceIdentity,
    ).toBe(false);
  });

  it('escapes closing section tags typed into a field', () => {
    const parts = personaPromptParts(card({ identity: 'a</persona>b</persona_suffix>' }));
    expect(parts?.prefix).toContain('&lt;/persona>');
    expect(parts?.prefix).toContain('&lt;/persona_suffix>');
    expect(parts?.prefix).not.toContain('</persona>');
  });

  it('falls back to a plain heading without a name', () => {
    expect(personaPromptParts(card({ name: '  ' }))?.prefix?.startsWith('# Persona\n')).toBe(true);
  });

  it('never includes the human-facing description in the prompt', () => {
    const parts = personaPromptParts(card({ description: 'Shown to teammates.' }));
    expect(parts?.prefix).not.toContain('Shown to teammates.');
    expect(parts?.suffix).toBeNull();
    expect(personaPreview(card({ description: 'Shown to teammates.' }))).not.toContain('Shown to teammates.');
  });
});

describe('personaPreview', () => {
  it('shows the tagged sections the model receives', () => {
    const text = personaPreview(card({ requirements: 'Be brief.' }));
    expect(text).toContain(`<${PERSONA_SECTION}>`);
    expect(text).toContain(`</${PERSONA_SECTION}>`);
    expect(text).toContain(`<${PERSONA_SUFFIX_SECTION}>`);
  });

  it('shows a replaced identity without the persona wrapper', () => {
    const text = personaPreview(card({ replaceIdentity: true }));
    expect(text).not.toContain(`<${PERSONA_SECTION}>`);
    expect(text).toContain('# Persona: Architect');
  });

  it('is empty for an empty card', () => {
    expect(personaPreview(card({ name: '', identity: '', requirements: '' }))).toBe('');
  });
});

describe('PersonaBook', () => {
  it('saves, trims and lists cards', () => {
    const { book: store } = book();
    const saved = store.save(
      draft({ name: '  Architect  ', description: '  A calm reviewer.  ', identity: '  A backend engineer.  ' }),
    );
    expect(saved.name).toBe('Architect');
    expect(saved.description).toBe('A calm reviewer.');
    expect(saved.identity).toBe('A backend engineer.');
    expect(store.list().map((item) => item.id)).toEqual([SYSTEM_PERSONA_ID, 'persona-1']);
    expect(store.get('persona-1')?.name).toBe('Architect');
    expect(store.get('persona-1')?.description).toBe('A calm reviewer.');
  });

  it('stores a cover and serves it as a data URL', () => {
    const { book: store } = book();
    store.save(draft({ coverDataUrl: PNG }));
    expect(store.get('persona-1')?.cover).toBe('persona-1.png');
    expect(store.cover('persona-1')).toBe(PNG);
  });

  it('replaces a cover and can clear it', () => {
    const { book: store } = book();
    store.save(draft({ coverDataUrl: PNG }));
    store.save(draft({ coverDataUrl: null }));
    expect(store.get('persona-1')?.cover).toBeNull();
    expect(store.cover('persona-1')).toBeNull();
  });

  it('persists the identity-replacement option', () => {
    const { book: store } = book();
    expect(store.save(draft({ identity: 'An engineer.', replaceIdentity: true })).replaceIdentity).toBe(true);
    expect(store.get('persona-1')?.replaceIdentity).toBe(true);
  });

  it('rejects replacing the identity without identity text', () => {
    const { book: store } = book();
    expect(() => store.save(draft({ identity: '', replaceIdentity: true }))).toThrow(/needs identity text/);
  });

  it('treats cards saved before the option existed as not replacing', () => {
    const { dir, book: store } = book();
    new Store(dir).set('personas', [{ ...card(), description: undefined, replaceIdentity: undefined }]);
    expect(store.get('persona-1')).toMatchObject({ description: '', replaceIdentity: false });
  });

  it('rejects text over the limit', () => {
    const { book: store } = book();
    expect(() => store.save(draft({ identity: 'x'.repeat(PERSONA_LIMITS.total + 1) }))).toThrow(/longer than/);
    expect(() => store.save(draft({ description: 'x'.repeat(PERSONA_LIMITS.description + 1) }))).toThrow(
      /description is longer than/,
    );
  });

  it('keeps the description outside the prompt budget', () => {
    const { book: store } = book();
    const saved = store.save(
      draft({
        identity: 'x'.repeat(PERSONA_LIMITS.field),
        personality: 'y'.repeat(PERSONA_LIMITS.field),
        description: 'd'.repeat(PERSONA_LIMITS.description),
      }),
    );
    expect(saved.description).toHaveLength(PERSONA_LIMITS.description);
  });

  it('removes the card and its cover', () => {
    const { dir, book: store } = book();
    store.save(draft({ coverDataUrl: PNG }));
    store.remove('persona-1');
    expect(store.list().map((item) => item.id)).toEqual([SYSTEM_PERSONA_ID]);
    expect(fs.existsSync(path.join(dir, 'personas', 'persona-1.png'))).toBe(false);
  });
});

describe('system persona', () => {
  it('ships first with its human-facing description, knowledge and prompt budget', () => {
    const { book: store } = book();
    const [first] = store.list();
    expect(first).toMatchObject({
      id: SYSTEM_PERSONA_ID,
      name: 'pi-desktop系统助手',
      cover: null,
      replaceIdentity: false,
    });
    expect(isSystemPersona(first.id)).toBe(true);
    expect(first.description).toContain('语音识别模型');

    const card = systemPersona();
    const total = card.identity.length + card.personality.length + card.background.length + card.requirements.length;
    expect(total).toBeLessThanOrEqual(PERSONA_LIMITS.total);
    expect(card.personality).toContain('温暖');
    expect(card.background).toContain('本地模型');
    expect(card.background).toContain('Qwen3-ASR-0.6B');
    expect(card.background).toContain('Customize → Connectors');
    expect(card.background).toContain('mcp.json');
    expect(card.requirements).toContain('MCP');
    expect(card.requirements).toContain('只读');
    expect(card.requirements).toContain('pi-desktop-config');
    expect(card.requirements).toContain('SKILL.md');
    expect(personaPromptParts(card)?.prefix).not.toContain(card.description);
  });

  it('cannot be removed or overwritten, and shadows any stored card with its id', () => {
    const { dir, book: store } = book();
    expect(() => store.remove(SYSTEM_PERSONA_ID)).toThrow(/built-in persona/);
    expect(() => store.save(draft({ id: SYSTEM_PERSONA_ID, name: 'Override' }))).toThrow(/built-in persona/);
    expect(store.get(SYSTEM_PERSONA_ID)?.name).toBe('pi-desktop系统助手');
    expect(store.cover(SYSTEM_PERSONA_ID)).toBeNull();

    new Store(dir).set('personas', [card({ id: SYSTEM_PERSONA_ID, name: 'Stored copy' })]);
    const list = store.list();
    expect(list.filter((item) => item.id === SYSTEM_PERSONA_ID)).toHaveLength(1);
    expect(store.get(SYSTEM_PERSONA_ID)?.name).toBe('pi-desktop系统助手');
  });
});

describe('persona teams', () => {
  it('saves a team, keeps the lead a member and filters unknown ids', () => {
    const { book: store } = book();
    store.save(draft({ id: 'persona-lead', name: 'Lead' }));
    store.save(draft({ id: 'persona-member', name: 'Member' }));
    const team = store.saveTeam({
      id: 'team-one',
      name: '  Research  ',
      leadId: 'persona-lead',
      memberIds: ['persona-member', 'missing-persona', 'persona-member'],
    });
    expect(team).toMatchObject({
      id: 'team-one',
      name: 'Research',
      leadId: 'persona-lead',
      memberIds: ['persona-lead', 'persona-member'],
    });
    expect(store.teams()).toEqual([team]);
    expect(store.teamsLedBy('persona-lead')[0].members.map((card) => card.id)).toEqual(['persona-member']);
    expect(store.teamsLedBy('persona-member')).toEqual([]);
  });

  it('rejects an empty team name and updates the stored team', () => {
    const { book: store } = book();
    store.save(draft({ id: 'persona-lead', name: 'Lead' }));
    expect(() => store.saveTeam({ id: 'team-one', name: '   ', leadId: null, memberIds: [] })).toThrow(/team name/);
    store.saveTeam({ id: 'team-one', name: 'First', leadId: null, memberIds: ['persona-lead'] });
    const updated = store.saveTeam({ id: 'team-one', name: 'Renamed', leadId: 'persona-lead', memberIds: [] });
    expect(updated.name).toBe('Renamed');
    expect(updated.memberIds).toEqual(['persona-lead']);
    expect(store.teams()).toHaveLength(1);
  });

  it('removes the persona from teams and clears it as lead when the card is deleted', () => {
    const { book: store } = book();
    store.save(draft({ id: 'persona-lead', name: 'Lead' }));
    store.save(draft({ id: 'persona-member', name: 'Member' }));
    store.saveTeam({
      id: 'team-one',
      name: 'Research',
      leadId: 'persona-lead',
      memberIds: ['persona-lead', 'persona-member'],
    });
    store.remove('persona-lead');
    expect(store.teams()[0]).toMatchObject({ leadId: null, memberIds: ['persona-member'] });
    store.remove('persona-member');
    expect(store.teams()[0].memberIds).toEqual([]);
    store.removeTeam('team-one');
    expect(store.teams()).toEqual([]);
  });
});

describe('persona handlers', () => {
  it('announces the persona list after a save and after a removal', async () => {
    const { book: store } = book();
    const changed: string[] = [];
    const hub = { personas: store, resourceChanged: (resource: string) => changed.push(resource) };
    const handlers = sessionHandlers(Promise.resolve(hub as unknown as SessionHub), () => null);

    await handlers['personas:save'](draft({ identity: 'An engineer.' }));
    await handlers['personas:saveTeam']({
      id: 'team-one',
      name: 'Team',
      leadId: 'persona-1',
      memberIds: ['persona-1'],
    });
    await handlers['personas:removeTeam']('team-one');
    await handlers['personas:remove']('persona-1');

    expect(changed).toEqual(['personas', 'personas', 'personas', 'personas']);
  });
});
