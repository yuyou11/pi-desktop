import { stat } from 'node:fs/promises';
import type { KnowledgeFileProgress } from '@shared/knowledge';
import {
  KB_EMBED_BATCH,
  KB_INDEX_VERSION,
  KB_MODEL_ID,
  KB_TRUNCATED_TEXT_ERROR,
  KB_VECTOR_DIM,
  kbRawDir,
} from './constants';
import { chunkTextAsync, collectSourceFiles, displayPath, extractFile, sha256, type RawChunk } from './chunking';
import type { DownloadProgress } from './model';
import { readKbData, writeKbData, type KbData, type KnowledgeBase, type StoredChunk, type StoredFile } from './store';

export interface IndexProgress {
  phase: 'walking' | 'reading' | 'embedding' | 'saving';
  done: number;
  total: number;
  file?: string;
  /** Files this step is touching, so the browser can show per-file progress. */
  files?: KnowledgeFileProgress[];
}

export interface IndexResult {
  files: number;
  chunks: number;
  durationMs: number;
  /** Files that could not be read or extracted, with the reason. */
  errors: { file: string; message: string }[];
  /** The per-base file cap stopped the walk. */
  truncated: boolean;
  /** Sources that no longer exist. */
  missing: string[];
}

export interface IndexOptions {
  signal?: AbortSignal;
  /** Re-read and re-embed everything, ignoring the previous index. */
  force?: boolean;
  onProgress?: (progress: IndexProgress) => void;
  onDownload?: (progress: DownloadProgress) => void;
  /** Tests inject a cheap embedder; production uses the ONNX model. */
  embed?: (
    texts: string[],
    onBatch?: (done: number, total: number) => void,
    onDownload?: (progress: DownloadProgress) => void,
  ) => Promise<Float32Array>;
}

interface ReusableFile {
  file: StoredFile;
  chunks: StoredChunk[];
  /** Row in the previous index's packed vector matrix. */
  rows: number[];
}

/** Group the previous index by source so unchanged files can be kept as-is. */
function reusableFrom(
  data: KbData | null,
  settings: KnowledgeBase['settings'],
  force: boolean,
): Map<string, ReusableFile> {
  const reusable = new Map<string, ReusableFile>();
  if (!data || force) return reusable;
  if (data.dim !== KB_VECTOR_DIM) return reusable;
  if (data.settings.chunkSize !== settings.chunkSize || data.settings.chunkOverlap !== settings.chunkOverlap) {
    return reusable;
  }

  const bySource = new Map<string, { chunks: StoredChunk[]; rows: number[] }>();
  data.chunks.forEach((chunk, row) => {
    const entry = bySource.get(chunk.source);
    if (entry) {
      entry.chunks.push(chunk);
      entry.rows.push(row);
    } else {
      bySource.set(chunk.source, { chunks: [chunk], rows: [row] });
    }
  });

  for (const file of data.files) {
    // Files that failed extraction are retried on every run; a file that was
    // indexed with a warning (for example truncated text) is still reusable.
    if (file.error && file.chunks === 0) continue;
    const entry = bySource.get(file.source);
    if (!entry || entry.chunks.length !== file.chunks) continue;
    reusable.set(file.source, { file, chunks: entry.chunks, rows: entry.rows });
  }
  return reusable;
}

/**
 * Rebuild one knowledge base from its sources. Files whose size and mtime did
 * not change are reused, so adding one file to a large folder does not re-embed
 * the whole folder; `force` re-reads everything.
 */
export async function indexKnowledgeBase(
  dataDir: string,
  kb: KnowledgeBase,
  opts: IndexOptions = {},
): Promise<IndexResult> {
  const start = Date.now();
  const { signal } = opts;

  opts.onProgress?.({ phase: 'walking', done: 0, total: 0 });
  const root = kbRawDir(dataDir, kb.id);
  const collected = await collectSourceFiles(kb.sources, kb.excluded, root);
  if (signal?.aborted) throw new Error('aborted');

  let previous: KbData | null = await readKbData(dataDir, kb.id);
  const reusable = reusableFrom(previous, kb.settings, opts.force === true);

  const files: StoredFile[] = [];
  const chunks: StoredChunk[] = [];
  /** For each output chunk: its row in the previous vectors, or -1 for a fresh chunk. */
  const oldRows: number[] = [];
  /** Output chunk rows that still need an embedding, in batch order. */
  const freshRows: number[] = [];
  /** Fresh chunks grouped by file, in fresh-row order, for batch progress. */
  const ranges: { path: string; start: number; count: number }[] = [];
  const errors: { file: string; message: string }[] = [];

  const appendReused = (old: ReusableFile, display: string) => {
    for (let i = 0; i < old.chunks.length; i += 1) {
      const chunk = old.chunks[i];
      chunks.push(chunk.path === display ? chunk : { ...chunk, path: display });
      oldRows.push(old.rows[i]);
    }
  };

  let read = 0;
  for (const path of collected.files) {
    if (signal?.aborted) throw new Error('aborted');
    read += 1;
    const display = displayPath(root, path);
    opts.onProgress?.({
      phase: 'reading',
      done: read,
      total: collected.files.length,
      file: display,
      files: [{ path: display, percent: 5 }],
    });

    let info;
    try {
      info = await stat(path);
    } catch {
      errors.push({ file: display, message: 'File disappeared while indexing' });
      continue;
    }

    const old = reusable.get(path);
    // Unchanged and already chunked with the current settings: keep it whole.
    if (old && old.file.size === info.size && old.file.mtime === info.mtimeMs) {
      files.push({ ...old.file, path: display });
      appendReused(old, display);
      continue;
    }

    let extracted;
    try {
      extracted = await extractFile(path);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ file: display, message });
      files.push({
        path: display,
        source: path,
        size: info.size,
        mtime: info.mtimeMs,
        hash: sha256(`${path}:${message}`),
        chunks: 0,
        indexedAt: Date.now(),
        error: message,
      });
      continue;
    }

    if (!extracted || !extracted.text.trim()) {
      files.push({
        path: display,
        source: path,
        size: info.size,
        mtime: info.mtimeMs,
        hash: extracted?.hash ?? sha256(`${path}:empty`),
        chunks: 0,
        indexedAt: Date.now(),
        error: extracted ? 'No text found' : 'Not a text document or too large',
      });
      continue;
    }

    // Same bytes as the last run (e.g. a touched mtime): reuse its vectors.
    if (old && old.file.hash === extracted.hash) {
      files.push({ ...old.file, path: display, size: info.size, mtime: info.mtimeMs });
      appendReused(old, display);
      continue;
    }

    const rawChunks = await chunkTextAsync(extracted.text, kb.settings, { signal });
    if (rawChunks.length === 0) continue;

    const file: StoredFile = {
      path: display,
      source: path,
      size: info.size,
      mtime: info.mtimeMs,
      hash: extracted.hash,
      chunks: rawChunks.length,
      indexedAt: Date.now(),
      ...(extracted.truncated ? { error: KB_TRUNCATED_TEXT_ERROR } : {}),
    };
    files.push(file);
    const firstFresh = freshRows.length;
    for (const raw of rawChunks) {
      const row = chunks.length;
      chunks.push(storedChunk(file, raw));
      oldRows.push(-1);
      freshRows.push(row);
    }
    ranges.push({ path: display, start: firstFresh, count: rawChunks.length });
  }

  if (signal?.aborted) throw new Error('aborted');

  const flat = new Float32Array(chunks.length * KB_VECTOR_DIM);
  if (previous) {
    const oldVectors = previous.vectors;
    for (let row = 0; row < oldRows.length; row += 1) {
      const oldRow = oldRows[row];
      if (oldRow < 0) continue;
      flat.set(oldVectors.subarray(oldRow * KB_VECTOR_DIM, (oldRow + 1) * KB_VECTOR_DIM), row * KB_VECTOR_DIM);
    }
  }
  // Reused chunks now live in the output; the old data is no longer needed.
  previous = null;
  reusable.clear();
  oldRows.length = 0;

  // New or changed files need vectors; the untouched ones were copied above.
  if (freshRows.length > 0) {
    opts.onProgress?.({ phase: 'embedding', done: 0, total: freshRows.length, files: [] });
    let previousDone = 0;
    let rangeCursor = 0;
    const report = (done: number) => {
      const files: KnowledgeFileProgress[] = [];
      while (rangeCursor < ranges.length && ranges[rangeCursor].start + ranges[rangeCursor].count <= previousDone) {
        rangeCursor += 1;
      }
      for (let i = rangeCursor; i < ranges.length; i += 1) {
        const range = ranges[i];
        if (range.start >= done) break;
        const fileDone = Math.min(range.count, done - range.start);
        files.push({ path: range.path, percent: Math.min(100, 10 + Math.round((fileDone / range.count) * 90)) });
      }
      previousDone = done;
      opts.onProgress?.({ phase: 'embedding', done, total: freshRows.length, files });
    };

    const embed = opts.embed;
    if (!embed) throw new Error('No embedding model available');
    for (let start = 0; start < freshRows.length; start += KB_EMBED_BATCH) {
      if (signal?.aborted) throw new Error('aborted');
      const end = Math.min(start + KB_EMBED_BATCH, freshRows.length);
      const rows = freshRows.slice(start, end);
      const texts = rows.map((row) => chunks[row].content);
      let reported = 0;
      const vectors = await embed(
        texts,
        (doneInBatch) => {
          const clamped = Math.max(0, Math.min(texts.length, doneInBatch));
          if (clamped <= reported) return;
          reported = clamped;
          report(start + clamped);
        },
        opts.onDownload,
      );
      if (vectors.length !== texts.length * KB_VECTOR_DIM) {
        throw new Error('Embedding returned the wrong number of vectors');
      }
      for (let i = 0; i < rows.length; i += 1) {
        flat.set(vectors.subarray(i * KB_VECTOR_DIM, (i + 1) * KB_VECTOR_DIM), rows[i] * KB_VECTOR_DIM);
      }
      if (reported < texts.length) report(end);
      if (signal?.aborted) throw new Error('aborted');
    }
  }

  if (signal?.aborted) throw new Error('aborted');
  opts.onProgress?.({ phase: 'saving', done: chunks.length, total: chunks.length, files: [] });

  await writeKbData(dataDir, kb.id, {
    version: KB_INDEX_VERSION,
    model: KB_MODEL_ID,
    dim: KB_VECTOR_DIM,
    settings: kb.settings,
    files,
    chunks,
    vectors: flat,
  });

  return {
    files: files.filter((file) => file.chunks > 0).length,
    chunks: chunks.length,
    durationMs: Date.now() - start,
    errors,
    truncated: collected.truncated,
    missing: collected.missing,
  };
}

function storedChunk(file: StoredFile, raw: RawChunk): StoredChunk {
  return {
    path: file.path,
    source: file.source,
    lineStart: raw.lineStart,
    lineEnd: raw.lineEnd,
    content: raw.content,
  };
}
