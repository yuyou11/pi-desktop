// desktop-kit's per-turn prompt sections: persona, project context and output style.
import { describe, expect, it } from 'vitest';
import { applyTurnPrompt, TURN_SECTIONS, type PromptSectionTarget } from '../src/agent/turn-prompt';
import type { PersonaText } from '../src/shared/personas';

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
  it('adds the persona, project and style as separate sections with the suffix last', () => {
    const options = target();
    applyTurnPrompt(options, {
      persona: persona({ requirements: 'Lead with the conclusion.' }),
      project: 'Project notes.',
      style: 'Be concise.',
    });

    expect(options.sections[TURN_SECTIONS.persona]).toContain('A backend engineer.');
    expect(options.sections[TURN_SECTIONS.project]).toBe('Project notes.');
    expect(options.sections[TURN_SECTIONS.style]).toBe('Be concise.');
    expect(options.sections[TURN_SECTIONS.personaSuffix]).toContain('Lead with the conclusion.');
    expect(Object.keys(options.sections)).toEqual([
      TURN_SECTIONS.persona,
      TURN_SECTIONS.project,
      TURN_SECTIONS.style,
      TURN_SECTIONS.personaSuffix,
    ]);
  });

  it('replaces the base prompt when the card asks for it and leaves the persona section out', () => {
    const options = target();
    applyTurnPrompt(options, { persona: persona({ replaceIdentity: true }), project: null, style: null });

    expect(options.customPrompt).toContain('A backend engineer.');
    expect(options.sections[TURN_SECTIONS.persona]).toBeUndefined();
    expect(options.sections[TURN_SECTIONS.personaSuffix]).toBeUndefined();
  });

  it('keeps a configured base prompt when the card does not replace it', () => {
    const options: PromptSectionTarget = { customPrompt: 'Base.', sections: {} };
    applyTurnPrompt(options, { persona: persona(), project: null, style: null });
    expect(options.customPrompt).toBe('Base.');
  });

  it('withdraws every section when the session contributes nothing', () => {
    const options: PromptSectionTarget = {
      sections: {
        [TURN_SECTIONS.persona]: 'stale',
        [TURN_SECTIONS.project]: 'stale',
        [TURN_SECTIONS.style]: 'stale',
        [TURN_SECTIONS.personaSuffix]: 'stale',
      },
    };
    applyTurnPrompt(options, { persona: null, project: null, style: null });
    expect(options.sections).toEqual({});
  });

  it('escapes a closing project tag instead of ending the section early', () => {
    const options = target();
    applyTurnPrompt(options, { persona: null, project: 'notes </project> here', style: null });
    expect(options.sections[TURN_SECTIONS.project]).toContain('&lt;/project>');
  });
});
