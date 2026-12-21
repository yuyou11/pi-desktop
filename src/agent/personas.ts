// Persona cards live beside the sessions (`personas.json`) with their covers in `personas/`.
// The agent host owns them, so a remote session's persona travels with the host that runs it.
import fs from 'node:fs';
import path from 'node:path';
import { tr } from '@shared/i18n/runtime';
import {
  PERSONA_ID_PATTERN,
  PERSONA_LIMITS,
  PERSONA_TEAM_LIMITS,
  isSystemPersona,
  systemPersona,
  type PersonaCard,
  type PersonaDraft,
  type PersonaTeam,
  type PersonaTeamDraft,
} from '@shared/personas';
import type { Store } from './store';

const KEY = 'personas';
const TEAMS_KEY = 'personaTeams';
const PNG_DATA_URL = /^data:image\/png;base64,([a-zA-Z0-9+/=]+)$/;

/** Trim what does not matter, keep the line breaks the user wrote. */
const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/[ \t]+$/gm, '').trim() : '');

const isCard = (value: unknown): value is PersonaCard => {
  const card = value as PersonaCard;
  return !!card && typeof card.id === 'string' && typeof card.name === 'string';
};

/** Cards saved before the description or identity-replacement options existed get safe defaults. */
const normalize = (card: PersonaCard): PersonaCard => ({
  ...card,
  description: typeof card.description === 'string' ? card.description : '',
  replaceIdentity: card.replaceIdentity === true,
});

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

  teams(): PersonaTeam[] {
    const raw = this.store.get<PersonaTeam[]>(TEAMS_KEY, []);
    const known = new Set(this.list().map((card) => card.id));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((team) => team && typeof team.id === 'string' && typeof team.name === 'string')
      .map((team) => {
        const memberIds = [
          ...new Set(
            Array.isArray(team.memberIds) ? team.memberIds.filter((id) => typeof id === 'string' && known.has(id)) : [],
          ),
        ];
        const leadId = typeof team.leadId === 'string' && known.has(team.leadId) ? team.leadId : null;
        if (leadId && !memberIds.includes(leadId)) memberIds.unshift(leadId);
        return {
          id: team.id,
          name: team.name,
          leadId,
          memberIds,
          createdAt: typeof team.createdAt === 'number' ? team.createdAt : 0,
          updatedAt: typeof team.updatedAt === 'number' ? team.updatedAt : 0,
        };
      });
  }

  saveTeam(draft: PersonaTeamDraft): PersonaTeam {
    if (!PERSONA_ID_PATTERN.test(draft.id)) throw new Error('Invalid persona team id.');
    const name = clean(draft.name);
    if (!name) throw new Error(tr('personas.teamNameRequired'));
    if (name.length > PERSONA_TEAM_LIMITS.name)
      throw new Error(`The team name is longer than ${PERSONA_TEAM_LIMITS.name} characters.`);
    const cards = this.list();
    const known = new Set(cards.map((card) => card.id));
    const memberIds = [...new Set((draft.memberIds ?? []).filter((id) => known.has(id)))];
    let leadId = draft.leadId && known.has(draft.leadId) ? draft.leadId : null;
    if (memberIds.length > PERSONA_TEAM_LIMITS.members)
      throw new Error(`A team can hold at most ${PERSONA_TEAM_LIMITS.members} personas.`);
    if (leadId && !memberIds.includes(leadId)) memberIds.unshift(leadId);
    const teams = this.teams();
    const existing = teams.find((team) => team.id === draft.id);
    const now = Date.now();
    const team: PersonaTeam = {
      id: draft.id,
      name,
      leadId,
      memberIds,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.set(TEAMS_KEY, existing ? teams.map((item) => (item.id === team.id ? team : item)) : [...teams, team]);
    return team;
  }

  removeTeam(id: string) {
    const teams = this.teams();
    if (!teams.some((team) => team.id === id)) return;
    this.store.set(
      TEAMS_KEY,
      teams.filter((team) => team.id !== id),
    );
  }

  /** Teams whose lead is this persona, with the other members resolved to cards. */
  teamsLedBy(personaId: string | null | undefined): { team: PersonaTeam; members: PersonaCard[] }[] {
    if (!personaId) return [];
    const cards = new Map(this.list().map((card) => [card.id, card]));
    return this.teams()
      .filter((team) => team.leadId === personaId)
      .map((team) => ({
        team,
        members: team.memberIds
          .filter((id) => id !== personaId)
          .map((id) => cards.get(id))
          .filter((card): card is PersonaCard => !!card),
      }))
      .filter((item) => item.members.length > 0);
  }

  list(): PersonaCard[] {
    const raw = this.store.get<PersonaCard[]>(KEY, []);
    const cards = Array.isArray(raw)
      ? raw
          .filter(isCard)
          .filter((card) => !isSystemPersona(card.id))
          .map(normalize)
      : [];
    return [systemPersona(), ...cards];
  }

  get(id: string | null | undefined): PersonaCard | undefined {
    return id ? this.list().find((card) => card.id === id) : undefined;
  }

  /** Validates the draft, writes the cover (when one was picked) and returns the stored card. */
  save(draft: PersonaDraft): PersonaCard {
    if (!PERSONA_ID_PATTERN.test(draft.id)) throw new Error('Invalid persona id.');
    if (isSystemPersona(draft.id)) throw new Error(tr('personas.builtinReadOnly'));
    const name = clean(draft.name);
    const description = clean(draft.description);
    const fields = {
      name,
      identity: clean(draft.identity),
      personality: clean(draft.personality),
      background: clean(draft.background),
      requirements: clean(draft.requirements),
    };
    if (name.length > PERSONA_LIMITS.name)
      throw new Error(`The name is longer than ${PERSONA_LIMITS.name} characters.`);
    if (description.length > PERSONA_LIMITS.description)
      throw new Error(`The description is longer than ${PERSONA_LIMITS.description} characters.`);
    // The description is for people to read, so it does not count toward the prompt budget.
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
      description,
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
    if (isSystemPersona(id)) throw new Error(tr('personas.builtinReadOnly'));
    const cards = this.list();
    if (!cards.some((card) => card.id === id)) return;
    fs.rmSync(this.coverFile(id), { force: true });
    this.store.set(
      KEY,
      cards.filter((card) => card.id !== id),
    );
    const teams = this.teams();
    if (teams.some((team) => team.memberIds.includes(id) || team.leadId === id)) {
      const now = Date.now();
      this.store.set(
        TEAMS_KEY,
        teams.map((team) => {
          if (!team.memberIds.includes(id) && team.leadId !== id) return team;
          return {
            ...team,
            memberIds: team.memberIds.filter((member) => member !== id),
            leadId: team.leadId === id ? null : team.leadId,
            updatedAt: now,
          };
        }),
      );
    }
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
