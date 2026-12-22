import {
  KB_DTYPE,
  KB_MAX_TOKENS,
  KB_MODEL_ID,
  KB_QUERY_INSTRUCTION,
  KB_VECTOR_DIM,
  kbModelCacheRoot,
  kbModelDir,
} from './constants';
import { planEmbedBatches } from './embed-batching';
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
  onBatch?: (done: number, total: number) => void;
}

/** Load the runtime, downloading the weights first when they are missing. */
async function getEmbedder(dataDir: string, opts: EmbedOptions = {}) {
  if (model && loadedFor === dataDir) return { tokenizer, model };
  // Lazy: the remote plugin must load on hosts that never installed the model
  // runtime, and only a knowledge lookup should pay for importing onnxruntime.
  const { env, AutoModel, AutoTokenizer } = await import('@huggingface/transformers');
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

/** Embed document chunks (no instruction), flattened row-major. */
export async function embedDocuments(dataDir: string, texts: string[], opts: EmbedOptions = {}): Promise<Float32Array> {
  if (texts.length === 0) return new Float32Array(0);
  const runtime = await getEmbedder(dataDir, opts);
  const results = new Float32Array(texts.length * KB_VECTOR_DIM);
  // The tokenizer is only loaded here, so plan the batches by token count:
  // long chunks run fewer per pass while short ones can share one.
  const tokenCounts = texts.map((text) => runtime.tokenizer.encode(text).length);
  for (const { start, end } of planEmbedBatches(tokenCounts)) {
    if (opts.signal?.aborted) throw new Error('aborted');
    const batch = texts.slice(start, end);
    const inputs = runtime.tokenizer(batch, { padding: true, truncation: true, max_length: KB_MAX_TOKENS });
    const { last_hidden_state } = await runtime.model(inputs);
    const pooled = poolLastToken(last_hidden_state, inputs.attention_mask);
    const stride = pooled.length / batch.length;
    if (stride !== KB_VECTOR_DIM) throw new Error(`Embedding has ${stride} dimensions, expected ${KB_VECTOR_DIM}`);
    results.set(pooled, start * KB_VECTOR_DIM);
    opts.onBatch?.(end, texts.length);
    await yieldToLoop();
  }
  return results;
}

/** Embed a search query with the instruction prefix. */
export async function embedQuery(dataDir: string, query: string, opts: EmbedOptions = {}): Promise<Float32Array> {
  return embedDocuments(dataDir, [withQueryInstruction(query)], opts);
}

/** True once both tokenizer and weights are loaded (no download). */
export function isEmbedderLoaded(): boolean {
  return model !== null;
}
