import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KnowledgeBase } from '@shared/knowledge';
import {
  KB_CHUNKS_FILE,
  KB_REGISTRY_FILE,
  KB_VECTORS_FILE,
  KB_VECTOR_DIM,
  KB_MODEL_ID,
  kbDataDir,
} from './constants';

/**
 * Knowledge base storage.
 *
 * Chunks and their text live in `chunks.json`; vectors live in a packed
 * `vectors.bin` (Float32, row-major) so a few thousand chunks stay a small
 * read. No native database: everything is portable and testable.
 */

export type { KnowledgeBase } from '@shared/knowledge';

export interface StoredChunk {
  id: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  hash: string;
  content: string;
}

export interface KbData {
  version: 1;
  model: string;
  dim: number;
  chunks: StoredChunk[];
  vectors: Float32Array;
}

export function registryPath(dataDir: string): string {
  return join(dataDir, 'knowledge', KB_REGISTRY_FILE);
}

export function readRegistry(dataDir: string): KnowledgeBase[] {
  const path = registryPath(dataDir);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { bases?: KnowledgeBase[] };
    return Array.isArray(parsed.bases) ? parsed.bases : [];
  } catch {
    return [];
  }
}

export function writeRegistry(dataDir: string, bases: KnowledgeBase[]): void {
  const dir = join(dataDir, 'knowledge');
  mkdirSync(dir, { recursive: true });
  const path = registryPath(dataDir);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, bases }, null, 2));
  renameSync(tmp, path);
}

export function newKnowledgeBase(id: string, name: string, path: string): KnowledgeBase {
  const now = Date.now();
  return {
    id,
    name,
    path,
    createdAt: now,
    updatedAt: now,
    lastIndexedAt: null,
    fileCount: 0,
    chunkCount: 0,
    model: null,
    dim: null,
    error: null,
  };
}

export function kbDir(dataDir: string, id: string): string {
  return kbDataDir(dataDir, id);
}

export async function readKbData(dataDir: string, id: string): Promise<KbData | null> {
  const dir = kbDir(dataDir, id);
  const chunksPath = join(dir, KB_CHUNKS_FILE);
  const vectorsPath = join(dir, KB_VECTORS_FILE);
  if (!existsSync(chunksPath) || !existsSync(vectorsPath)) return null;
  try {
    const meta = JSON.parse(await readFile(chunksPath, 'utf8')) as Omit<KbData, 'vectors'>;
    const buffer = await readFile(vectorsPath);
    // Copy, so the Float32Array is not tied to a pooled Buffer allocation.
    const vectors = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    if (vectors.length !== meta.chunks.length * meta.dim) return null;
    return { ...meta, vectors };
  } catch {
    return null;
  }
}

export async function writeKbData(dataDir: string, id: string, data: KbData): Promise<void> {
  const dir = kbDir(dataDir, id);
  mkdirSync(dir, { recursive: true });
  const chunksPath = join(dir, KB_CHUNKS_FILE);
  const vectorsPath = join(dir, KB_VECTORS_FILE);

  const chunksTmp = `${chunksPath}.tmp`;
  await writeFile(
    chunksTmp,
    JSON.stringify({ version: 1, model: data.model, dim: data.dim, chunks: data.chunks }),
  );

  const vectorsTmp = `${vectorsPath}.tmp`;
  const bytes = Buffer.from(data.vectors.buffer, data.vectors.byteOffset, data.vectors.byteLength);
  await writeFile(vectorsTmp, bytes);

  renameSync(chunksTmp, chunksPath);
  renameSync(vectorsTmp, vectorsPath);
}

/** Bytes on disk for one knowledge base (chunks + vectors). */
export function kbDiskBytes(dataDir: string, id: string): number {
  const dir = kbDir(dataDir, id);
  return [KB_CHUNKS_FILE, KB_VECTORS_FILE].reduce((sum, file) => {
    try {
      return sum + statSync(join(dir, file)).size;
    } catch {
      return sum;
    }
  }, 0);
}

export function emptyKbData(): KbData {
  return { version: 1, model: KB_MODEL_ID, dim: KB_VECTOR_DIM, chunks: [], vectors: new Float32Array(0) };
}
