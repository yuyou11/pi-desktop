import { KB_MODEL_ID, KB_VECTOR_DIM } from './constants';
import { chunkText, collectIndexableFiles, extractText, relativePath, sha256 } from './chunking';
import { embedDocuments } from './embed';
import type { DownloadProgress } from './model';
import { writeKbData, type KnowledgeBase, type StoredChunk } from './store';

export interface IndexProgress {
  phase: 'walking' | 'reading' | 'embedding' | 'saving';
  done: number;
  total: number;
  file?: string;
}

export interface IndexResult {
  files: number;
  chunks: number;
  durationMs: number;
}

export interface IndexOptions {
  signal?: AbortSignal;
  onProgress?: (progress: IndexProgress) => void;
  onDownload?: (progress: DownloadProgress) => void;
  /** Tests inject a cheap embedder; production uses the ONNX model. */
  embed?: (texts: string[], onBatch?: (done: number, total: number) => void) => Promise<number[][]>;
}

/**
 * Rebuild one knowledge base from its folder. Full rebuild (no incremental
 * skip yet): simple, and re-indexing a few thousand files is a background job.
 */
export async function indexKnowledgeBase(
  dataDir: string,
  kb: KnowledgeBase,
  opts: IndexOptions = {},
): Promise<IndexResult> {
  const start = Date.now();
  const { signal } = opts;

  opts.onProgress?.({ phase: 'walking', done: 0, total: 0 });
  const files = await collectIndexableFiles(kb.path);
  if (signal?.aborted) throw new Error('aborted');

  const stored: StoredChunk[] = [];
  let read = 0;
  for (const file of files) {
    if (signal?.aborted) throw new Error('aborted');
    const text = await extractText(file);
    read += 1;
    opts.onProgress?.({ phase: 'reading', done: read, total: files.length, file: relativePath(kb.path, file) });
    if (!text) continue;
    for (const chunk of chunkText(text)) {
      stored.push({
        id: `${sha256(file)}-${chunk.lineStart}`,
        file: relativePath(kb.path, file),
        lineStart: chunk.lineStart,
        lineEnd: chunk.lineEnd,
        hash: sha256(chunk.content),
        content: chunk.content,
      });
    }
  }

  if (signal?.aborted) throw new Error('aborted');

  // The first index downloads the weights; surface that as its own phase
  // instead of appearing to hang at "embedding 0%".
  const vectors = new Float32Array(stored.length * KB_VECTOR_DIM);
  const texts = stored.map((chunk) => chunk.content);
  const onBatch = (done: number, total: number) => opts.onProgress?.({ phase: 'embedding', done, total });
  const embedded = opts.embed
    ? await opts.embed(texts, onBatch)
    : await embedDocuments(dataDir, texts, { signal, onProgress: opts.onDownload, onBatch });
  for (let i = 0; i < embedded.length; i += 1) {
    vectors.set(embedded[i], i * KB_VECTOR_DIM);
  }

  opts.onProgress?.({ phase: 'saving', done: stored.length, total: stored.length });
  await writeKbData(dataDir, kb.id, {
    version: 1,
    model: KB_MODEL_ID,
    dim: KB_VECTOR_DIM,
    chunks: stored,
    vectors,
  });

  return { files: files.length, chunks: stored.length, durationMs: Date.now() - start };
}
