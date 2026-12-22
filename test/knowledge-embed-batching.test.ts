import { describe, expect, it } from 'vitest';
import { KB_EMBED_BATCH, KB_EMBED_TOKEN_BUDGET, KB_MAX_TOKENS } from '../src/agent/knowledge/constants';
import { planEmbedBatches } from '../src/agent/knowledge/embed-batching';

describe('embedding batch planning', () => {
  it('runs four full-length chunks per batch', () => {
    expect(planEmbedBatches(Array(10).fill(KB_MAX_TOKENS))).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 8 },
      { start: 8, end: 10 },
    ]);
  });

  it('packs short chunks up to the item cap', () => {
    const ranges = planEmbedBatches(Array(KB_EMBED_BATCH + 3).fill(128));
    expect(ranges.map((range) => range.end - range.start)).toEqual([KB_EMBED_BATCH, 3]);
  });

  it('uses the token budget for medium chunks instead of a fixed count', () => {
    const ranges = planEmbedBatches(Array(16).fill(300));
    expect(ranges.map((range) => range.end - range.start)).toEqual([13, 3]);
  });

  it('accounts for padding when chunk lengths differ', () => {
    const counts = [KB_MAX_TOKENS, 100, 100, 100, 100, 100];
    const ranges = planEmbedBatches(counts);
    expect(ranges).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 6 },
    ]);
    for (const { start, end } of ranges) {
      const max = Math.max(...counts.slice(start, end).map((count) => Math.min(count, KB_MAX_TOKENS)));
      expect((end - start) * max).toBeLessThanOrEqual(KB_EMBED_TOKEN_BUDGET);
    }
  });

  it('clamps oversized counts and covers every item once', () => {
    const ranges = planEmbedBatches([5000, 0, KB_MAX_TOKENS, KB_MAX_TOKENS, KB_MAX_TOKENS]);
    expect(ranges).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 5 },
    ]);
    expect(ranges.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => start + i))).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(planEmbedBatches([])).toEqual([]);
  });
});
