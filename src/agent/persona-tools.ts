// The persona-management tool the built-in system persona uses to edit persona cards and teams.
// It is registered with the desktop kit but only added to a turn's tool list while the session
// speaks as `pi-desktop系统助手`; all other personas get the redirect note in the prompt instead.
import crypto from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  PERSONA_MANAGE_TOOL,
  PERSONA_TEAM_LIMITS,
  isSystemPersona,
  type PersonaCard,
  type PersonaDraft,
  type PersonaTeam,
  type PersonaTeamDraft,
} from '@shared/personas';
import { StringEnum } from './tool-schema';

export interface PersonaManageHost {
  list(): PersonaCard[];
  save(draft: PersonaDraft): PersonaCard;
  remove(id: string): void;
  teams(): PersonaTeam[];
  saveTeam(draft: PersonaTeamDraft): PersonaTeam;
  removeTeam(id: string): void;
}

const text = (t: string, details: unknown = {}) => ({ content: [{ type: 'text' as const, text: t }], details });

function describePersona(card: PersonaCard, teams: PersonaTeam[]): string {
  const memberships = teams
    .filter((team) => team.memberIds.includes(card.id))
    .map((team) => `${team.name}${team.leadId === card.id ? ' (lead)' : ''}`);
  return [
    `- ${card.id} · ${card.name || '(untitled)'}${isSystemPersona(card.id) ? ' · built-in' : ''}`,
    `  description: ${card.description || '—'}`,
    `  identity: ${card.identity || '—'}`,
    `  personality: ${card.personality || '—'}`,
    `  background: ${card.background || '—'}`,
    `  requirements: ${card.requirements || '—'}`,
    `  replace_identity: ${card.replaceIdentity ? 'true' : 'false'}`,
    ...(memberships.length ? [`  teams: ${memberships.join(', ')}`] : []),
  ].join('\n');
}

function describeTeam(team: PersonaTeam, personas: PersonaCard[]): string {
  const name = (id: string | null) => {
    if (!id) return '(none)';
    const card = personas.find((item) => item.id === id);
    return card ? `${card.name || '(untitled)'} (${id})` : id;
  };
  return `- ${team.id} · ${team.name}\n  lead: ${name(team.leadId)}\n  members: ${
    team.memberIds.length ? team.memberIds.map((id) => `${name(id)}`).join(', ') : '(none)'
  }`;
}

export function registerPersonaTool(pi: ExtensionAPI, host: PersonaManageHost): void {
  pi.registerTool({
    name: PERSONA_MANAGE_TOOL,
    label: 'Personas',
    exposure: 'model-only',
    defaultActive: false,
    description:
      'List, create, edit and delete persona cards and persona teams. Use `list` first to see ids and current fields. ' +
      'A team has a name, an optional lead persona and member personas; the lead persona can hand its team members to subagents in conversation. ' +
      'Only available in a session using the pi-desktop系统助手 system persona.',
    promptSnippet: 'Manage persona cards and persona teams',
    promptGuidelines: [
      'When the user asks to inspect or change personas or persona teams in this system-persona session, call pidesk_persona_manage: use list first, then save_persona / remove_persona / save_team / remove_team as needed.',
      'Do not edit the built-in pi-desktop系统助手 persona; it is read-only.',
    ],
    parameters: Type.Object({
      action: StringEnum(['list', 'save_persona', 'remove_persona', 'save_team', 'remove_team'] as const),
      id: Type.Optional(
        Type.String({ description: 'Persona or team id (existing id for updates; omit to create a new persona/team)' }),
      ),
      name: Type.Optional(Type.String({ description: 'Persona name or team name' })),
      description: Type.Optional(
        Type.String({ description: 'Persona: summary shown to people, not sent to the model' }),
      ),
      identity: Type.Optional(Type.String({ description: 'Persona: simulated identity' })),
      personality: Type.Optional(Type.String({ description: 'Persona: personality' })),
      background: Type.Optional(Type.String({ description: 'Persona: background knowledge and experience' })),
      requirements: Type.Optional(Type.String({ description: 'Persona: standing instructions for the model' })),
      replace_identity: Type.Optional(Type.Boolean({ description: 'Persona: replace the default assistant identity' })),
      team_id: Type.Optional(Type.String({ description: 'save_persona: also add the saved persona to this team' })),
      lead_id: Type.Optional(
        Type.String({ description: 'save_team: persona id of the lead, or an empty string to clear the lead' }),
      ),
      member_ids: Type.Optional(
        Type.Array(Type.String(), { description: 'save_team: complete ordered list of member persona ids' }),
      ),
    }),
    annotations: { destructiveHint: true },
    async execute(_id, p) {
      const requireId = (what: string) => {
        if (!p.id) throw new Error(`${p.action} needs the ${what} id`);
        return p.id;
      };
      switch (p.action) {
        case 'list': {
          const personas = host.list();
          const teams = host.teams();
          const body = [
            'Personas:',
            personas.map((card) => describePersona(card, teams)).join('\n') || '  (none)',
            '',
            'Teams:',
            teams.map((team) => describeTeam(team, personas)).join('\n') || '  (none)',
          ].join('\n');
          return text(body, { personas, teams });
        }
        case 'save_persona': {
          const id = p.id;
          const existing = id ? host.list().find((card) => card.id === id) : undefined;
          if (id && !existing) throw new Error(`No persona with id ${id}. Omit id to create a new persona.`);
          if (existing && isSystemPersona(existing.id))
            throw new Error('The built-in pi-desktop系统助手 persona cannot be changed or deleted.');
          const team = p.team_id ? host.teams().find((item) => item.id === p.team_id) : undefined;
          if (p.team_id && !team) throw new Error(`No persona team with id ${p.team_id}`);
          const pick = (value: string | undefined, fallback: string) => (value === undefined ? fallback : value);
          const draft: PersonaDraft = {
            id: id ?? crypto.randomUUID(),
            name: pick(p.name, existing?.name ?? ''),
            description: pick(p.description, existing?.description ?? ''),
            identity: pick(p.identity, existing?.identity ?? ''),
            personality: pick(p.personality, existing?.personality ?? ''),
            background: pick(p.background, existing?.background ?? ''),
            requirements: pick(p.requirements, existing?.requirements ?? ''),
            replaceIdentity:
              p.replace_identity === undefined ? (existing?.replaceIdentity ?? false) : p.replace_identity,
          };
          const saved = host.save(draft);
          if (team && !team.memberIds.includes(saved.id)) {
            host.saveTeam({ ...team, memberIds: [...team.memberIds, saved.id] });
          }
          return text(
            `Saved persona ${saved.id} (${saved.name || 'untitled'})${team ? ` in team ${team.name}` : ''}.`,
            { persona: saved, teamId: team?.id },
          );
        }
        case 'remove_persona': {
          const id = requireId('persona');
          if (isSystemPersona(id))
            throw new Error('The built-in pi-desktop系统助手 persona cannot be changed or deleted.');
          if (!host.list().some((card) => card.id === id)) throw new Error(`No persona with id ${id}.`);
          host.remove(id);
          return text(`Removed persona ${id}.`, { id });
        }
        case 'save_team': {
          const id = p.id;
          const existing = id ? host.teams().find((team) => team.id === id) : undefined;
          if (id && !existing) throw new Error(`No persona team with id ${id}. Omit id to create a new team.`);
          if (!existing && !p.name?.trim()) throw new Error('save_team needs a team name when creating a team');
          if (p.member_ids && p.member_ids.length > PERSONA_TEAM_LIMITS.members)
            throw new Error(`A team can hold at most ${PERSONA_TEAM_LIMITS.members} personas.`);
          const leadId =
            p.lead_id === undefined ? (existing?.leadId ?? null) : p.lead_id.trim() ? p.lead_id.trim() : null;
          const memberIds = p.member_ids === undefined ? (existing?.memberIds ?? []) : p.member_ids;
          const saved = host.saveTeam({
            id: id ?? crypto.randomUUID(),
            name: p.name === undefined ? (existing?.name ?? '') : p.name,
            leadId,
            memberIds,
          });
          return text(`Saved persona team ${saved.id} (${saved.name}).`, { team: saved });
        }
        case 'remove_team': {
          const id = requireId('team');
          if (!host.teams().some((team) => team.id === id)) throw new Error(`No persona team with id ${id}.`);
          host.removeTeam(id);
          return text(`Removed persona team ${id}.`, { id });
        }
      }
    },
  });
}
