// desktop-kit's per-turn prompt sections: persona, the user's own profile, project context and output style.
import { describe, expect, it } from 'vitest';
import { applyTurnPrompt, TURN_SECTIONS, type PromptSectionTarget } from '../src/agent/turn-prompt';
import type { PersonaText } from '../src/shared/personas';
import { userProfilePrompt } from '../src/shared/user-profile';

const target = (): PromptSectionTarget => ({ sections: {} });

const persona = (patch: Partial<PersonaText> = {}): PersonaText => ({
  name: 'Architect',
  identity: 'A backend engineer.',
  personality: '',
  background: '',
  requirements: '',
  ...patch,
});

describe('applyTurnPrompt', () => {
  it('adds the persona, profile, project and style as separate sections with the suffix last', () => {
    const options = target();
    applyTurnPrompt(options, {
      persona: persona({ requirements: 'Lead with the conclusion.' }),
      user: 'Call me A-Li.',
      project: 'Project notes.',
      style: 'Be concise.',
      knowledge: null,
    });

    expect(options.sections[TURN_SECTIONS.persona]).toContain('A backend engineer.');
    expect(options.sections[TURN_SECTIONS.user]).toBe('Call me A-Li.');
    expect(options.sections[TURN_SECTIONS.project]).toBe('Project notes.');
    expect(options.sections[TURN_SECTIONS.style]).toBe('Be concise.');
    expect(options.sections[TURN_SECTIONS.personaSuffix]).toContain('Lead with the conclusion.');
    expect(Object.keys(options.sections)).toEqual([
      TURN_SECTIONS.persona,
      TURN_SECTIONS.user,
      TURN_SECTIONS.project,
      TURN_SECTIONS.style,
      TURN_SECTIONS.personaSuffix,
    ]);
  });

  it('replaces the base prompt when the card asks for it and leaves the persona section out', () => {
    const options = target();
    applyTurnPrompt(options, {
      persona: persona({ replaceIdentity: true }),
      user: null,
      project: null,
      style: null,
      knowledge: null,
    });

    expect(options.customPrompt).toContain('A backend engineer.');
    expect(options.sections[TURN_SECTIONS.persona]).toBeUndefined();
    expect(options.sections[TURN_SECTIONS.personaSuffix]).toBeUndefined();
  });

  it('keeps a configured base prompt when the card does not replace it', () => {
    const options: PromptSectionTarget = { customPrompt: 'Base.', sections: {} };
    applyTurnPrompt(options, { persona: persona(), user: null, project: null, style: null, knowledge: null });
    expect(options.customPrompt).toBe('Base.');
  });

  it('withdraws every section when the session contributes nothing', () => {
    const options: PromptSectionTarget = {
      sections: {
        [TURN_SECTIONS.persona]: 'stale',
        [TURN_SECTIONS.user]: 'stale',
        [TURN_SECTIONS.project]: 'stale',
        [TURN_SECTIONS.style]: 'stale',
        [TURN_SECTIONS.personaSuffix]: 'stale',
      },
    };
    applyTurnPrompt(options, { persona: null, user: null, project: null, style: null, knowledge: null });
    expect(options.sections).toEqual({});
  });

  it('escapes a closing project tag instead of ending the section early', () => {
    const options = target();
    applyTurnPrompt(options, {
      persona: null,
      user: null,
      project: 'notes </project> here',
      style: null,
      knowledge: null,
    });
    expect(options.sections[TURN_SECTIONS.project]).toContain('&lt;/project>');
  });

  it('introduces the user profile as background and skips it while it is empty', () => {
    expect(userProfilePrompt('   ')).toBeNull();
    const prompt = userProfilePrompt('Call me A-Li.\n\nPrefer Chinese answers.')!;
    expect(prompt).toContain('# About the user');
    expect(prompt).toContain('not as a task');
    expect(prompt).toContain('Call me A-Li.');
  });

  it('adds and withdraws the knowledge section without touching the others', () => {
    const options: { sections: Record<string, string> } = { sections: { project: 'keep me' } };
    applyTurnPrompt(options, {
      persona: null,
      user: null,
      project: 'keep me',
      style: null,
      knowledge: 'Use pidesk_kb_search for the attached bases.',
    });
    expect(options.sections.knowledge).toContain('pidesk_kb_search');
    expect(options.sections.project).toBe('keep me');

    applyTurnPrompt(options, { persona: null, user: null, project: 'keep me', style: null, knowledge: null });
    expect(options.sections.knowledge).toBeUndefined();
    expect(options.sections.project).toBe('keep me');
  });
});
