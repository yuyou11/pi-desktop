import { KNOWLEDGE_TOP_K, type KnowledgeBase, type KnowledgeHit } from '@shared/knowledge';
import { KB_SEARCH_CACHE_BASES, KB_VECTOR_DIM } from './constants';
import { readKbData, type KbData, type StoredChunk } from './store';

export type { KnowledgeHit } from '@shared/knowledge';

/** How much BM25 contributes to the blended score; vectors carry the rest. */
const KB_DEFAULT_ALPHA = 0.35;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
/** How often a long vector scan checks the caller's abort signal. */
const SEARCH_ABORT_CHECK_ROWS = 1024;

/** Tokenize for BM25: words for latin text, character bigrams for CJK runs. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const word of words) {
    if (/[\u3400-\u9fff\u3040-\u30ff]/.test(word)) {
      // Chinese/Japanese has no spaces: overlapping bigrams retrieve well enough.
      if (word.length === 1) tokens.push(word);
      for (let i = 0; i + 1 < word.length; i += 1) tokens.push(word.slice(i, i + 2));
    } else if (word.length > 1) {
      tokens.push(word);
    }
  }
  return tokens;
}

interface KbIndex {
  data: KbData;
  /** term -> chunk index -> term frequency. */
  postings: Map<string, Map<number, number>>;
  lengths: number[];
  avgLength: number;
  loadedAt: number;
}

const cache = new Map<string, KbIndex>();

export function invalidateKbCache(id?: string): void {
  if (id) cache.delete(id);
  else cache.clear();
}

/** Keep only the most recently used base indexes; each one can hold a large vector matrix. */
function rememberIndex(id: string, index: KbIndex): void {
  cache.delete(id);
  cache.set(id, index);
  while (cache.size > KB_SEARCH_CACHE_BASES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function loadIndex(dataDir: string, kb: KnowledgeBase): Promise<KbIndex | null> {
  const cached = cache.get(kb.id);
  // Reload when the base was re-indexed after the cache was built.
  if (cached && cached.loadedAt >= (kb.lastIndexedAt ?? 0)) {
    rememberIndex(kb.id, cached);
    return cached;
  }
  const data = await readKbData(dataDir, kb.id);
  if (!data) return null;

  const postings = new Map<string, Map<number, number>>();
  const lengths: number[] = Array.from({ length: data.chunks.length }, () => 0);
  data.chunks.forEach((chunk, index) => {
    const terms = tokenize(chunk.content);
    lengths[index] = terms.length;
    const counts = new Map<string, number>();
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const [term, count] of counts) {
      const list = postings.get(term);
      if (list) list.set(index, count);
      else postings.set(term, new Map([[index, count]]));
    }
  });
  const avgLength = lengths.length ? lengths.reduce((sum, n) => sum + n, 0) / lengths.length : 0;
  const index: KbIndex = { data, postings, lengths, avgLength, loadedAt: Date.now() };
  rememberIndex(kb.id, index);
  return index;
}

function bm25Scores(index: KbIndex, terms: string[]): Map<number, number> {
  const scores = new Map<number, number>();
  const total = index.data.chunks.length || 1;
  for (const term of new Set(terms)) {
    const list = index.postings.get(term);
    if (!list) continue;
    const idf = Math.log(1 + (total - list.size + 0.5) / (list.size + 0.5));
    for (const [doc, tf] of list) {
      const length = index.lengths[doc] || 1;
      const value =
        (idf * (tf * (BM25_K1 + 1))) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * length) / (index.avgLength || 1)));
      scores.set(doc, (scores.get(doc) ?? 0) + value);
    }
  }
  return scores;
}

/** Normalize a score map in place to 0..1. A flat map becomes all ones, as before. */
function normalize(scores: Map<number, number>): void {
  if (scores.size === 0) return;
  let max = -Infinity;
  let min = Infinity;
  for (const value of scores.values()) {
    if (value > max) max = value;
    if (value < min) min = value;
  }
  if (max === min) {
    for (const key of scores.keys()) scores.set(key, 1);
    return;
  }
  for (const [key, value] of scores) scores.set(key, (value - min) / (max - min));
}

/** Bounded min-heap: keeps the highest-scoring `limit` items in memory. */
class TopScores<T> {
  private readonly items: T[] = [];

  constructor(
    private readonly limit: number,
    private readonly score: (item: T) => number,
  ) {}

  push(item: T): void {
    if (this.limit <= 0) return;
    if (this.items.length < this.limit) {
      this.items.push(item);
      this.up(this.items.length - 1);
    } else if (this.score(item) > this.score(this.items[0])) {
      this.items[0] = item;
      this.down(0);
    }
  }

  values(): T[] {
    return this.items;
  }

  private up(index: number): void {
    let current = index;
    while (current > 0) {
      const parent = (current - 1) >> 1;
      if (this.score(this.items[parent]) <= this.score(this.items[current])) break;
      [this.items[parent], this.items[current]] = [this.items[current], this.items[parent]];
      current = parent;
    }
  }

  private down(index: number): void {
    let current = index;
    const length = this.items.length;
    for (;;) {
      const left = current * 2 + 1;
      const right = left + 1;
      let smallest = current;
      if (left < length && this.score(this.items[left]) < this.score(this.items[smallest])) smallest = left;
      if (right < length && this.score(this.items[right]) < this.score(this.items[smallest])) smallest = right;
      if (smallest === current) return;
      [this.items[current], this.items[smallest]] = [this.items[smallest], this.items[current]];
      current = smallest;
    }
  }
}

export interface SearchOptions {
  topK?: number;
  minScore?: number;
  alpha?: number;
  signal?: AbortSignal;
  /** Tests inject a vector; production embeds with the model. */
  embed?: (query: string) => Promise<ArrayLike<number>>;
}

/**
 * Hybrid search across the given bases. Vector scoring needs the model; when it
 * is unavailable (not downloaded yet, offline) the query still returns BM25 hits.
 */
export async function searchKnowledge(
  dataDir: string,
  bases: KnowledgeBase[],
  query: string,
  opts: SearchOptions = {},
): Promise<KnowledgeHit[]> {
  const topK = Math.max(1, opts.topK ?? KNOWLEDGE_TOP_K);
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? KB_DEFAULT_ALPHA));
  const terms = tokenize(query);
  if (terms.length === 0 || bases.length === 0) return [];

  let queryVector: ArrayLike<number> | null = null;
  try {
    queryVector = opts.embed ? await opts.embed(query) : null;
  } catch {
    queryVector = null;
  }
  if (opts.signal?.aborted) throw new Error('aborted');

  const minScore = Math.max(0, opts.minScore ?? 0);
  const candidates: KnowledgeHit[] = [];

  for (const kb of bases) {
    if (opts.signal?.aborted) throw new Error('aborted');
    const index = await loadIndex(dataDir, kb);
    if (!index) continue;
    if (opts.signal?.aborted) throw new Error('aborted');

    const bm25 = bm25Scores(index, terms);
    normalize(bm25);

    const vector = new Map<number, number>();
    if (queryVector && queryVector.length === index.data.dim && index.data.dim === KB_VECTOR_DIM) {
      const { vectors, chunks, dim } = index.data;
      const vectorTop = new TopScores<{ row: number; dot: number }>(topK, (item) => item.dot);
      const bm25Rows = new Map<number, number>();
      let max = -Infinity;
      let min = Infinity;
      for (let i = 0; i < chunks.length; i += 1) {
        if (i % SEARCH_ABORT_CHECK_ROWS === 0 && opts.signal?.aborted) throw new Error('aborted');
        const offset = i * dim;
        let dot = 0;
        for (let d = 0; d < dim; d += 1) dot += vectors[offset + d] * queryVector[d];
        if (dot > max) max = dot;
        if (dot < min) min = dot;
        if (dot > 0) vectorTop.push({ row: i, dot });
        if (bm25.has(i)) bm25Rows.set(i, dot);
      }
      // Only BM25 hits and the best vector rows can reach the final top-K;
      // zero/negative similarities are not candidates on their own.
      const raw = new Map<number, number>();
      for (const item of vectorTop.values()) raw.set(item.row, item.dot);
      for (const [row, dot] of bm25Rows) if (!raw.has(row)) raw.set(row, dot);
      if (raw.size > 0) {
        const span = max - min;
        if (span === 0) {
          for (const row of raw.keys()) vector.set(row, 1);
        } else {
          for (const [row, dot] of raw) vector.set(row, (dot - min) / span);
        }
      }
    }

    const rows = new Set<number>(bm25.keys());
    for (const row of vector.keys()) rows.add(row);
    const best = new TopScores<KnowledgeHit>(topK, (hit) => hit.score);
    for (const row of rows) {
      const chunk: StoredChunk = index.data.chunks[row];
      const vectorScore = vector.get(row) ?? 0;
      const hybrid = queryVector ? alpha * (bm25.get(row) ?? 0) + (1 - alpha) * vectorScore : (bm25.get(row) ?? 0);
      if (hybrid <= 0 || hybrid < minScore) continue;
      best.push({
        kbId: kb.id,
        kbName: kb.name,
        file: chunk.path,
        lineStart: chunk.lineStart,
        lineEnd: chunk.lineEnd,
        content: chunk.content,
        score: hybrid,
        bm25: bm25.get(row) ?? 0,
        vector: vectorScore,
      });
    }
    candidates.push(...best.values());
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, topK);
}
