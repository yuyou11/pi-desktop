import { env, AutoModel, AutoTokenizer } from '@huggingface/transformers';
import {
  KB_DTYPE,
  KB_EMBED_BATCH,
  KB_MAX_TOKENS,
  KB_MODEL_ID,
  KB_QUERY_INSTRUCTION,
  kbModelCacheRoot,
  kbModelDir,
} from './constants';
import { ensureModel, type DownloadProgress } from './model';

/**
 * Qwen3-Embedding-0.6B (q8 ONNX) through Transformers.js.
 *
 * Document chunks are embedded verbatim; queries get the model's instruction
 * prefix. Pooling is last-token + L2 normalize, which is how this model was
 * trained — mean pooling would silently produce bad vectors.
 */

let tokenizer: any = null;
let model: any = null;
let loadedFor: string | null = null;

const yieldToLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function withQueryInstruction(query: string): string {
  return `Instruct: ${KB_QUERY_INSTRUCTION}\nQuery:${query}`;
}

export interface EmbedOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

/** Load the runtime, downloading the weights first when they are missing. */
async function getEmbedder(dataDir: string, opts: EmbedOptions = {}) {
  if (model && loadedFor === dataDir) return { tokenizer, model };
  env.cacheDir = kbModelCacheRoot(dataDir);
  await ensureModel(kbModelDir(dataDir), { onProgress: opts.onProgress, signal: opts.signal });
  [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(KB_MODEL_ID),
    AutoModel.from_pretrained(KB_MODEL_ID, { dtype: KB_DTYPE }),
  ]);
  loadedFor = dataDir;
  return { tokenizer, model };
}

function poolLastToken(
  hidden: { dims: number[]; data: Float32Array },
  mask: { data: ArrayLike<bigint> },
): Float32Array {
  const [batch, seq, dim] = hidden.dims;
  const out = new Float32Array(batch * dim);
  for (let b = 0; b < batch; b += 1) {
    let last = 0;
    for (let t = 0; t < seq; t += 1) {
      if (mask.data[b * seq + t]) last = t;
    }
    let norm = 0;
    for (let d = 0; d < dim; d += 1) {
      const value = hidden.data[(b * seq + last) * dim + d];
      out[b * dim + d] = value;
      norm += value * value;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dim; d += 1) out[b * dim + d] /= norm;
  }
  return out;
}

/** Embed document chunks (no instruction). */
export async function embedDocuments(
  dataDir: string,
  texts: string[],
  opts: EmbedOptions & { onBatch?: (done: number, total: number) => void } = {},
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const runtime = await getEmbedder(dataDir, opts);
  const results: number[][] = Array.from({ length: texts.length });
  for (let start = 0; start < texts.length; start += KB_EMBED_BATCH) {
    if (opts.signal?.aborted) throw new Error('aborted');
    const batch = texts.slice(start, start + KB_EMBED_BATCH);
    const inputs = runtime.tokenizer(batch, { padding: true, truncation: true, max_length: KB_MAX_TOKENS });
    const { last_hidden_state } = await runtime.model(inputs);
    const pooled = poolLastToken(last_hidden_state, inputs.attention_mask);
    const stride = pooled.length / batch.length;
    for (let i = 0; i < batch.length; i += 1) {
      results[start + i] = Array.from(pooled.subarray(i * stride, (i + 1) * stride));
    }
    opts.onBatch?.(Math.min(start + batch.length, texts.length), texts.length);
    await yieldToLoop();
  }
  return results;
}

/** Embed a search query with the instruction prefix. */
export async function embedQuery(dataDir: string, query: string, opts: EmbedOptions = {}): Promise<number[]> {
  const [vector] = await embedDocuments(dataDir, [withQueryInstruction(query)], opts);
  return vector;
}

/** True once both tokenizer and weights are present (no download). */
export function isEmbedderLoaded(): boolean {
  return model !== null;
}
