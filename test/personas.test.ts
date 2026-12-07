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
  personaPreview,
  personaPromptParts,
  type PersonaCard,
} from '../src/shared/personas';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const card = (patch: Partial<PersonaCard> = {}): PersonaCard => ({
  id: 'persona-1',
  name: 'Architect',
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
    const saved = store.save(draft({ name: '  Architect  ', identity: '  A backend engineer.  ' }));
    expect(saved.name).toBe('Architect');
    expect(saved.identity).toBe('A backend engineer.');
    expect(store.list()).toHaveLength(1);
    expect(store.get('persona-1')?.name).toBe('Architect');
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
    new Store(dir).set('personas', [{ ...card(), replaceIdentity: undefined }]);
    expect(store.list()[0].replaceIdentity).toBe(false);
  });

  it('rejects text over the limit', () => {
    const { book: store } = book();
    expect(() => store.save(draft({ identity: 'x'.repeat(PERSONA_LIMITS.total + 1) }))).toThrow(/longer than/);
  });

  it('removes the card and its cover', () => {
    const { dir, book: store } = book();
    store.save(draft({ coverDataUrl: PNG }));
    store.remove('persona-1');
    expect(store.list()).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, 'personas', 'persona-1.png'))).toBe(false);
  });
});

describe('persona handlers', () => {
  it('announces the persona list after a save and after a removal', async () => {
    const { book: store } = book();
    const changed: string[] = [];
    const hub = { personas: store, resourceChanged: (resource: string) => changed.push(resource) };
    const handlers = sessionHandlers(Promise.resolve(hub as unknown as SessionHub), () => null);

    await handlers['personas:save'](draft({ identity: 'An engineer.' }));
    await handlers['personas:remove']('persona-1');

    expect(changed).toEqual(['personas', 'personas']);
  });
});
