// The model-switcher visibility preference: what a picker shows, and how one provider's choice lands
// in the shared list without touching other providers.
import { describe, expect, it } from 'vitest';
import { hiddenAfterPick, modelRef, normalizeHiddenModels, shownModels } from '../src/shared/model-visibility';

const model = (provider: string, id: string) => ({ provider, id });

describe('shownModels', () => {
  const models = [model('a', 'one'), model('a', 'two'), model('b', 'one')];

  it('leaves hidden models out of the picker', () => {
    expect(shownModels(models, ['a/two']).map(modelRef)).toEqual(['a/one', 'b/one']);
  });

  it('always keeps the model currently in use', () => {
    expect(shownModels(models, ['a/two'], 'a/two').map(modelRef)).toEqual(['a/one', 'a/two', 'b/one']);
  });

  it('returns every model when nothing is hidden', () => {
    expect(shownModels(models, []).map(modelRef)).toEqual(['a/one', 'a/two', 'b/one']);
  });
});

describe('hiddenAfterPick', () => {
  it('rewrites only the saved provider and leaves other providers alone', () => {
    expect(hiddenAfterPick(['b/nine'], 'a', ['one', 'two', 'three'], new Set(['one', 'three']))).toEqual([
      'b/nine',
      'a/two',
    ]);
  });

  it('unhides listed models while keeping hidden ids whose model is not listed', () => {
    expect(hiddenAfterPick(['a/one', 'a/offline'], 'a', ['one', 'two'], new Set(['one', 'two']))).toEqual([
      'a/offline',
    ]);
  });

  it('supports ids containing slashes', () => {
    expect(modelRef(model('openrouter', 'deepseek/deepseek-v4'))).toBe('openrouter/deepseek/deepseek-v4');
    expect(hiddenAfterPick([], 'openrouter', ['deepseek/deepseek-v4'], new Set())).toEqual([
      'openrouter/deepseek/deepseek-v4',
    ]);
  });
});

describe('normalizeHiddenModels', () => {
  it('keeps only provider/model strings, without duplicates', () => {
    expect(normalizeHiddenModels(undefined)).toEqual([]);
    expect(normalizeHiddenModels(['a/one', 'a/one', 42, 'no-slash', 'b/two'])).toEqual(['a/one', 'b/two']);
  });
});
