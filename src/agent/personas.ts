// Persona cards live beside the sessions (`personas.json`) with their covers in `personas/`.
// The agent host owns them, so a remote session's persona travels with the host that runs it.
import fs from 'node:fs';
import path from 'node:path';
import { PERSONA_ID_PATTERN, PERSONA_LIMITS, type PersonaCard, type PersonaDraft } from '@shared/personas';
import type { Store } from './store';

const KEY = 'personas';
const PNG_DATA_URL = /^data:image\/png;base64,([a-zA-Z0-9+/=]+)$/;

/** Trim what does not matter, keep the line breaks the user wrote. */
const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/[ \t]+$/gm, '').trim() : '');

const isCard = (value: unknown): value is PersonaCard => {
  const card = value as PersonaCard;
  return !!card && typeof card.id === 'string' && typeof card.name === 'string';
};

/** Cards saved before the identity-replacement option existed simply do not replace anything. */
const normalize = (card: PersonaCard): PersonaCard => ({ ...card, replaceIdentity: card.replaceIdentity === true });

export class PersonaBook {
  constructor(
    private readonly store: Store,
    private readonly dataDir: string,
  ) {}

  private dir() {
    return path.join(this.dataDir, 'personas');
  }

  private coverFile(id: string) {
    return path.join(this.dir(), `${id}.png`);
  }

  list(): PersonaCard[] {
    const raw = this.store.get<PersonaCard[]>(KEY, []);
    return Array.isArray(raw) ? raw.filter(isCard).map(normalize) : [];
  }

  get(id: string | null | undefined): PersonaCard | undefined {
    return id ? this.list().find((card) => card.id === id) : undefined;
  }

  /** Validates the draft, writes the cover (when one was picked) and returns the stored card. */
  save(draft: PersonaDraft): PersonaCard {
    if (!PERSONA_ID_PATTERN.test(draft.id)) throw new Error('Invalid persona id.');
    const name = clean(draft.name);
    const fields = {
      name,
      identity: clean(draft.identity),
      personality: clean(draft.personality),
      background: clean(draft.background),
      requirements: clean(draft.requirements),
    };
    if (name.length > PERSONA_LIMITS.name)
      throw new Error(`The name is longer than ${PERSONA_LIMITS.name} characters.`);
    const total =
      fields.identity.length + fields.personality.length + fields.background.length + fields.requirements.length;
    if (total > PERSONA_LIMITS.total)
      throw new Error(`The persona is longer than ${PERSONA_LIMITS.total} characters (${total}).`);
    for (const [key, value] of Object.entries(fields)) {
      if (value.length > PERSONA_LIMITS.field)
        throw new Error(`The ${key} text is longer than ${PERSONA_LIMITS.field} characters.`);
    }
    const replaceIdentity = draft.replaceIdentity === true;
    if (replaceIdentity && !fields.identity && !fields.personality && !fields.background)
      throw new Error('A persona that replaces the identity needs identity text.');

    const cards = this.list();
    const existing = cards.find((card) => card.id === draft.id);
    let cover = existing?.cover ?? null;
    if (draft.coverDataUrl === null) {
      fs.rmSync(this.coverFile(draft.id), { force: true });
      cover = null;
    } else if (draft.coverDataUrl !== undefined) {
      const bytes = this.decodeCover(draft.coverDataUrl);
      fs.mkdirSync(this.dir(), { recursive: true });
      fs.writeFileSync(this.coverFile(draft.id), bytes);
      cover = `${draft.id}.png`;
    }

    const now = Date.now();
    const card: PersonaCard = {
      ...fields,
      id: draft.id,
      replaceIdentity,
      cover,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.set(KEY, existing ? cards.map((item) => (item.id === card.id ? card : item)) : [...cards, card]);
    return card;
  }

  remove(id: string) {
    const cards = this.list();
    if (!cards.some((card) => card.id === id)) return;
    fs.rmSync(this.coverFile(id), { force: true });
    this.store.set(
      KEY,
      cards.filter((card) => card.id !== id),
    );
  }

  /** The cover as a PNG data URL; null when the card has none or the file is gone. */
  cover(id: string): string | null {
    const card = this.get(id);
    if (!card?.cover) return null;
    try {
      return `data:image/png;base64,${fs.readFileSync(this.coverFile(id)).toString('base64')}`;
    } catch {
      return null;
    }
  }

  private decodeCover(dataUrl: string): Buffer {
    const match = PNG_DATA_URL.exec(dataUrl);
    if (!match) throw new Error('The cover must be a PNG image.');
    const bytes = Buffer.from(match[1], 'base64');
    if (!bytes.length) throw new Error('The cover image is empty.');
    if (bytes.length > PERSONA_LIMITS.coverBytes)
      throw new Error(`The cover is larger than ${Math.round(PERSONA_LIMITS.coverBytes / 1024)} kB.`);
    return bytes;
  }
}
