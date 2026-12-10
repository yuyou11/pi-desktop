import { KB_DEFAULT_ALPHA, KB_VECTOR_DIM } from './constants';
import { embedQuery } from './embed';
import { readKbData, type KbData, type KnowledgeBase, type StoredChunk } from './store';

export interface KnowledgeHit {
  kbId: string;
  kbName: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  score: number;
  bm25: number;
  vector: number;
}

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
  /** term -> chunk indexes, built once per loaded KB. */
  postings: Map<string, number[]>;
  lengths: number[];
  avgLength: number;
  loadedAt: number;
}

const cache = new Map<string, KbIndex>();

export function invalidateKbCache(id?: string): void {
  if (id) cache.delete(id);
  else cache.clear();
}

async function loadIndex(dataDir: string, kb: KnowledgeBase): Promise<KbIndex | null> {
  const cached = cache.get(kb.id);
  // Reload when the base was re-indexed after the cache was built.
  if (cached && cached.loadedAt >= (kb.lastIndexedAt ?? 0)) return cached;
  const data = await readKbData(dataDir, kb.id);
  if (!data) return null;

  const postings = new Map<string, number[]>();
  const lengths: number[] = Array.from({ length: data.chunks.length }, () => 0);
  data.chunks.forEach((chunk, index) => {
    const terms = tokenize(chunk.content);
    lengths[index] = terms.length;
    for (const term of new Set(terms)) {
      const list = postings.get(term);
      if (list) list.push(index);
      else postings.set(term, [index]);
    }
  });
  const avgLength = lengths.length ? lengths.reduce((sum, n) => sum + n, 0) / lengths.length : 0;
  const index: KbIndex = { data, postings, lengths, avgLength, loadedAt: Date.now() };
  cache.set(kb.id, index);
  return index;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function bm25Scores(index: KbIndex, terms: string[]): Map<number, number> {
  const scores = new Map<number, number>();
  const total = index.data.chunks.length || 1;
  for (const term of new Set(terms)) {
    const list = index.postings.get(term);
    if (!list) continue;
    const idf = Math.log(1 + (total - list.length + 0.5) / (list.length + 0.5));
    for (const doc of list) {
      const length = index.lengths[doc] || 1;
      const tf = 1; // postings store presence; a crude but stable term frequency
      const value = (idf * (tf * (BM25_K1 + 1))) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * length) / index.avgLength));
      scores.set(doc, (scores.get(doc) ?? 0) + value);
    }
  }
  return scores;
}

function normalize(values: number[]): number[] {
  if (values.length === 0) return [];
  const max = Math.max(...values);
  const min = Math.min(...values);
  if (max === min) return values.map(() => 1);
  return values.map((v) => (v - min) / (max - min));
}

export interface SearchOptions {
  topK?: number;
  alpha?: number;
  signal?: AbortSignal;
  /** Tests inject a vector; production embeds with the model. */
  embed?: (query: string) => Promise<number[]>;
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
  const topK = opts.topK ?? 6;
  const alpha = opts.alpha ?? KB_DEFAULT_ALPHA;
  const terms = tokenize(query);
  if (terms.length === 0 || bases.length === 0) return [];

  let queryVector: number[] | null = null;
  try {
    queryVector = opts.embed
      ? await opts.embed(query)
      : await embedQuery(dataDir, query, { signal: opts.signal });
  } catch {
    queryVector = null;
  }

  const perBase: Array<{ kb: KnowledgeBase; index: KbIndex; hits: Map<number, { bm25: number; vector: number }> }> = [];

  for (const kb of bases) {
    const index = await loadIndex(dataDir, kb);
    if (!index) continue;
    const hits = new Map<number, { bm25: number; vector: number }>();

    const bm25 = bm25Scores(index, terms);
    const vector = new Map<number, number>();
    if (queryVector && index.data.dim === KB_VECTOR_DIM) {
      const { vectors, chunks } = index.data;
      for (let i = 0; i < chunks.length; i += 1) {
        const offset = i * KB_VECTOR_DIM;
        let dot = 0;
        for (let d = 0; d < KB_VECTOR_DIM; d += 1) dot += vectors[offset + d] * queryVector[d];
        vector.set(i, dot);
      }
    }

    const bm25Values = [...bm25.values()];
    const vectorValues = [...vector.values()];
    const bm25Norm = new Map<number, number>();
    const vectorNorm = new Map<number, number>();
    if (bm25Values.length) {
      const normalized = normalize([...bm25.keys()].map((k) => bm25.get(k)!));
      [...bm25.keys()].forEach((key, i) => bm25Norm.set(key, normalized[i]));
    }
    if (vectorValues.length) {
      const normalized = normalize([...vector.keys()].map((k) => vector.get(k)!));
      [...vector.keys()].forEach((key, i) => vectorNorm.set(key, normalized[i]));
    }

    for (const key of new Set([...bm25.keys(), ...vector.keys()])) {
      hits.set(key, { bm25: bm25Norm.get(key) ?? 0, vector: vectorNorm.get(key) ?? 0 });
    }
    perBase.push({ kb, index, hits });
  }

  const all: KnowledgeHit[] = [];
  for (const { kb, index, hits } of perBase) {
    for (const [i, score] of hits) {
      const chunk: StoredChunk = index.data.chunks[i];
      const hybrid = queryVector ? alpha * score.bm25 + (1 - alpha) * score.vector : score.bm25;
      if (hybrid <= 0) continue;
      all.push({
        kbId: kb.id,
        kbName: kb.name,
        file: chunk.file,
        lineStart: chunk.lineStart,
        lineEnd: chunk.lineEnd,
        content: chunk.content,
        score: hybrid,
        bm25: score.bm25,
        vector: score.vector,
      });
    }
  }

  return all.sort((a, b) => b.score - a.score).slice(0, topK);
}
