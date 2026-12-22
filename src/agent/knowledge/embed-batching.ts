import { KB_EMBED_BATCH, KB_EMBED_TOKEN_BUDGET, KB_MAX_TOKENS } from './constants';

export interface EmbedBatchRange {
  /** First text in this forward pass. */
  start: number;
  /** One past the last text in this forward pass. */
  end: number;
}

const clampTokens = (count: number) =>
  Math.max(1, Math.min(Number.isFinite(count) ? Math.floor(count) : KB_MAX_TOKENS, KB_MAX_TOKENS));

/**
 * Group texts into forward passes whose padded size (batch length × longest
 * sequence) fits the token budget. Full-length chunks therefore run four at a
 * time, while short chunks share a pass up to KB_EMBED_BATCH.
 */
export function planEmbedBatches(tokenCounts: number[]): EmbedBatchRange[] {
  const batches: EmbedBatchRange[] = [];
  let start = 0;
  while (start < tokenCounts.length) {
    let maxTokens = clampTokens(tokenCounts[start]);
    let end = start + 1;
    while (end < tokenCounts.length && end - start < KB_EMBED_BATCH) {
      const nextMax = Math.max(maxTokens, clampTokens(tokenCounts[end]));
      if ((end - start + 1) * nextMax > KB_EMBED_TOKEN_BUDGET) break;
      maxTokens = nextMax;
      end += 1;
    }
    batches.push({ start, end });
    start = end;
  }
  return batches;
}
