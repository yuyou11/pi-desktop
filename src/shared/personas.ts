// Persona cards: user-written identities a session can adopt. A card renders as two named prompt
// sections — the persona itself and the user's standing instructions — rather than one appended blob,
// so pi can diff, replace and drop each section independently. The host reads the card fresh every
// turn, so an edit or a removed card reaches the model on the next request.

export interface PersonaCard {
  id: string;
  /** Shown on the card and in the session header; may be empty when the user only filled the fields. */
  name: string;
  /** Who the model speaks as. */
  identity: string;
  /** How it comes across. */
  personality: string;
  /** What it has lived through; feeds the voice and the examples it reaches for. */
  background: string;
  /** The user's standing instructions for this persona, applied after the rest of the prompt. */
  requirements: string;
  /**
   * Use the card as the assistant's base prompt instead of appending it: pi's default identity is
   * replaced, while tool rules, project instructions and the environment stay in place.
   */
  replaceIdentity: boolean;
  /** File name of the cover inside `<dataDir>/personas`, or null for the generated cover. */
  cover: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What a card says, independent of where it is stored; drafts and saved cards both fit. */
export interface PersonaText {
  name: string;
  identity: string;
  personality: string;
  background: string;
  requirements: string;
  replaceIdentity?: boolean;
}

export interface PersonaDraft extends PersonaText {
  id: string;
  /** New cover as a data URL: a string replaces it, null removes it, undefined keeps the current one. */
  coverDataUrl?: string | null;
}

export const PERSONA_LIMITS = {
  name: 60,
  /** Per field. */
  field: 4000,
  /** All four fields together; the prompt grows by this much on every request. */
  total: 8000,
  /** Decoded bytes for a cover image. */
  coverBytes: 2 * 1024 * 1024,
} as const;

export const PERSONA_ID_PATTERN = /^[a-zA-Z0-9_-]{6,64}$/;

/** The persona's own section: who the model speaks as. */
export const PERSONA_SECTION = 'persona';
/** The user's standing instructions, rendered after project and output-style guidance. */
export const PERSONA_SUFFIX_SECTION = 'persona_suffix';

/** The fields that make up the persona section, in the order they read best. */
export const PERSONA_PREFIX_FIELDS = [
  ['identity', 'Identity'],
  ['personality', 'Personality'],
  ['background', 'Background'],
] as const;

/** Keeps the model in the card's voice without letting the card grant itself capabilities. */
const PERSONA_INTRO =
  'Adopt this persona while you work. It shapes how you speak and what you notice, not what you are allowed to do. ' +
  'The user’s current request, the project’s instructions, the selected output style and the app’s safety and permission rules all take precedence over this card. ' +
  'Do not claim to be a real person, and do not invent facts about yourself beyond what the card says.';

/**
 * `</persona>` typed into a field would end the section that wraps it, so text that looks like one of
 * our section tags is escaped. The model still reads the words; the prompt structure stays intact.
 */
const SECTION_TAGS = new RegExp(`</?(?:${PERSONA_SUFFIX_SECTION}|${PERSONA_SECTION})(?=[\\s>])`, 'gi');
const escapeSectionTags = (text: string) => text.replace(SECTION_TAGS, (tag) => tag.replace('<', '&lt;'));

export interface PersonaPromptParts {
  /** The persona section body, or null when the card describes no identity. */
  prefix: string | null;
  /** The standing-instructions section body, or null when there are none. */
  suffix: string | null;
  /** The prefix replaces pi's default identity instead of becoming its own section. */
  replaceIdentity: boolean;
}

/** The two prompt sections a card contributes; null when the card says nothing. */
export function personaPromptParts(persona: PersonaText | null | undefined): PersonaPromptParts | null {
  if (!persona) return null;
  const sections = PERSONA_PREFIX_FIELDS.map(([key, title]) => [title, (persona[key] ?? '').trim()] as const).filter(
    ([, text]) => text.length > 0,
  );
  const name = persona.name.trim();
  const prefix = sections.length
    ? [
        name ? `# Persona: ${name}` : '# Persona',
        PERSONA_INTRO,
        sections.map(([title, text]) => `## ${title}\n${text}`).join('\n\n'),
      ].join('\n\n')
    : null;
  const requirements = (persona.requirements ?? '').trim();
  const suffix = requirements ? `## Working with the user\n${requirements}` : null;
  if (!prefix && !suffix) return null;
  return {
    prefix: prefix ? escapeSectionTags(prefix) : null,
    suffix: suffix ? escapeSectionTags(suffix) : null,
    // Replacing the identity needs identity text; a requirements-only card cannot do it.
    replaceIdentity: persona.replaceIdentity === true && !!prefix,
  };
}

/** The prompt text as the model receives it, used by the editor's preview. */
export function personaPreview(persona: PersonaText): string {
  const parts = personaPromptParts(persona);
  if (!parts) return '';
  const blocks: string[] = [];
  if (parts.prefix)
    blocks.push(parts.replaceIdentity ? parts.prefix : `<${PERSONA_SECTION}>\n${parts.prefix}\n</${PERSONA_SECTION}>`);
  if (parts.suffix) blocks.push(`<${PERSONA_SUFFIX_SECTION}>\n${parts.suffix}\n</${PERSONA_SUFFIX_SECTION}>`);
  return blocks.join('\n\n');
}
