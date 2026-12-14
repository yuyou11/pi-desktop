import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KnowledgeBase, KnowledgeFile, KnowledgeSettings, KnowledgeSource } from '@shared/knowledge';
import { defaultKnowledgeSettings, KNOWLEDGE_SETTINGS_LIMITS, KB_MODEL_ID, KB_VECTOR_DIM } from '@shared/knowledge';
import {
  KB_CHUNKS_FILE,
  KB_INDEX_VERSION,
  KB_META_FILE,
  KB_REGISTRY_FILE,
  KB_VECTORS_FILE,
  kbDataDir,
} from './constants';

/**
 * Knowledge base storage.
 *
 * File metadata lives in a small `meta.json`, chunk text in `chunks.json` and
 * vectors in a packed `vectors.bin` (Float32, row-major). Views that list a
 * base's files read only the metadata; search and indexing read the rest.
 * No native database: everything is portable and testable.
 */

export type { KnowledgeBase } from '@shared/knowledge';

export interface StoredChunk {
  /** Display path inside the base. */
  path: string;
  /** Absolute source file. */
  source: string;
  lineStart: number;
  lineEnd: number;
  content: string;
}

export interface StoredFile {
  path: string;
  source: string;
  size: number;
  mtime: number;
  hash: string;
  /** Chunks this file produced. */
  chunks: number;
  indexedAt: number;
  error?: string;
}

export interface KbMeta {
  version: number;
  model: string;
  dim: number;
  settings: KnowledgeSettings;
  files: StoredFile[];
}

export interface KbData extends KbMeta {
  chunks: StoredChunk[];
  vectors: Float32Array;
}

export function registryPath(dataDir: string): string {
  return join(dataDir, 'knowledge', KB_REGISTRY_FILE);
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

/** Keep a registry's settings inside the supported range, whatever the file held. */
export function normalizeSettings(settings: Partial<KnowledgeSettings> | undefined): KnowledgeSettings {
  const defaults = defaultKnowledgeSettings();
  const chunkSize = clamp(
    settings?.chunkSize,
    KNOWLEDGE_SETTINGS_LIMITS.chunkSize.min,
    KNOWLEDGE_SETTINGS_LIMITS.chunkSize.max,
    defaults.chunkSize,
  );
  return {
    chunkSize,
    chunkOverlap: clamp(
      settings?.chunkOverlap,
      KNOWLEDGE_SETTINGS_LIMITS.chunkOverlap.min,
      Math.max(0, chunkSize - 1),
      defaults.chunkOverlap,
    ),
    topK: clamp(settings?.topK, KNOWLEDGE_SETTINGS_LIMITS.topK.min, KNOWLEDGE_SETTINGS_LIMITS.topK.max, defaults.topK),
    minScore: Math.min(
      1,
      Math.max(0, typeof settings?.minScore === 'number' && Number.isFinite(settings.minScore) ? settings.minScore : 0),
    ),
  };
}

function normalizeBase(base: KnowledgeBase): KnowledgeBase | null {
  if (!base || typeof base.id !== 'string' || typeof base.name !== 'string') return null;
  let sources = base.sources;
  let legacy = false;
  // Version 1 stored one external folder in `path`; init() copies it into raw/.
  if (!Array.isArray(sources) && typeof (base as { path?: unknown }).path === 'string') {
    sources = [
      {
        path: String((base as { path?: unknown }).path),
        kind: 'folder',
        addedAt: base.createdAt ?? Date.now(),
      },
    ];
    legacy = true;
  }
  if (!Array.isArray(sources)) return null;
  return {
    ...base,
    sources,
    excluded: Array.isArray(base.excluded) ? base.excluded : [],
    model: base.model ?? null,
    dim: base.dim ?? null,
    lastIndexedAt: base.lastIndexedAt ?? null,
    fileCount: base.fileCount ?? 0,
    chunkCount: base.chunkCount ?? 0,
    error: base.error ?? null,
    settings: normalizeSettings(base.settings),
    agentAccess: base.agentAccess === 'write' ? 'write' : 'read',
    ...(legacy ? { legacy: true } : {}),
  };
}

export function readRegistry(dataDir: string): KnowledgeBase[] {
  const path = registryPath(dataDir);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: number; bases?: unknown[] };
    if (!Array.isArray(parsed.bases)) return [];
    return parsed.bases
      .map((base) => normalizeBase(base as KnowledgeBase))
      .filter((base): base is KnowledgeBase => base !== null);
  } catch {
    return [];
  }
}

export function writeRegistry(dataDir: string, bases: KnowledgeBase[]): void {
  const dir = join(dataDir, 'knowledge');
  mkdirSync(dir, { recursive: true });
  const path = registryPath(dataDir);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 3, bases }, null, 2));
  renameSync(tmp, path);
}

export function newKnowledgeBase(
  id: string,
  name: string,
  sources: KnowledgeSource[],
  settings: KnowledgeSettings = defaultKnowledgeSettings(),
): KnowledgeBase {
  const now = Date.now();
  return {
    id,
    name,
    sources,
    excluded: [],
    createdAt: now,
    updatedAt: now,
    lastIndexedAt: null,
    fileCount: 0,
    chunkCount: 0,
    model: null,
    dim: null,
    settings,
    agentAccess: 'read',
    error: null,
  };
}

export function kbDir(dataDir: string, id: string): string {
  return kbDataDir(dataDir, id);
}

/**
 * What the detail view, the browser and `isReady` need, without parsing the
 * chunks or reading the vectors. Version 2 kept everything in `chunks.json`;
 * reading that shape still works until the base is next written.
 */
export async function readKbMeta(dataDir: string, id: string): Promise<KbMeta | null> {
  const dir = kbDir(dataDir, id);
  const metaPath = join(dir, KB_META_FILE);
  if (existsSync(metaPath)) {
    try {
      return parseKbMeta(JSON.parse(await readFile(metaPath, 'utf8')));
    } catch {
      return null;
    }
  }
  const legacyPath = join(dir, KB_CHUNKS_FILE);
  if (!existsSync(legacyPath)) return null;
  try {
    return parseKbMeta(JSON.parse(await readFile(legacyPath, 'utf8')));
  } catch {
    return null;
  }
}

function parseKbMeta(parsed: unknown): KbMeta | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const meta = parsed as Partial<KbMeta>;
  if (!Array.isArray(meta.files) || typeof meta.dim !== 'number' || meta.dim <= 0) return null;
  if (typeof meta.model !== 'string' || !meta.model) return null;
  return {
    version: meta.version ?? 2,
    model: meta.model,
    dim: meta.dim,
    settings: normalizeSettings(meta.settings),
    files: meta.files,
  };
}

export async function readKbData(dataDir: string, id: string): Promise<KbData | null> {
  const dir = kbDir(dataDir, id);
  const chunksPath = join(dir, KB_CHUNKS_FILE);
  const vectorsPath = join(dir, KB_VECTORS_FILE);
  if (!existsSync(chunksPath) || !existsSync(vectorsPath)) return null;
  try {
    const parsed = JSON.parse(await readFile(chunksPath, 'utf8')) as
      | (Omit<KbData, 'vectors'> & { chunks?: StoredChunk[] })
      | { version: number; chunks: StoredChunk[] };
    if (!Array.isArray(parsed.chunks)) return null;
    // New chunks files carry no metadata; version 2 files are still self-contained.
    const meta = 'files' in parsed ? parseKbMeta(parsed) : await readKbMeta(dataDir, id);
    if (!meta) return null;
    const buffer = await readFile(vectorsPath);
    // Copy, so the Float32Array is not tied to a pooled Buffer allocation.
    const vectors = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    if (vectors.length !== parsed.chunks.length * meta.dim) return null;
    return { ...meta, chunks: parsed.chunks, vectors };
  } catch {
    return null;
  }
}

export async function writeKbData(dataDir: string, id: string, data: KbData): Promise<void> {
  const dir = kbDir(dataDir, id);
  mkdirSync(dir, { recursive: true });
  const metaPath = join(dir, KB_META_FILE);
  const chunksPath = join(dir, KB_CHUNKS_FILE);
  const vectorsPath = join(dir, KB_VECTORS_FILE);

  const metaTmp = `${metaPath}.tmp`;
  await writeFile(
    metaTmp,
    JSON.stringify({
      version: KB_INDEX_VERSION,
      model: data.model,
      dim: data.dim,
      settings: data.settings,
      files: data.files,
    }),
  );

  const chunksTmp = `${chunksPath}.tmp`;
  await writeFile(chunksTmp, JSON.stringify({ version: KB_INDEX_VERSION, chunks: data.chunks }));

  const vectorsTmp = `${vectorsPath}.tmp`;
  const bytes = Buffer.from(data.vectors.buffer, data.vectors.byteOffset, data.vectors.byteLength);
  await writeFile(vectorsTmp, bytes);

  renameSync(chunksTmp, chunksPath);
  renameSync(vectorsTmp, vectorsPath);
  // Last, so metadata and index files always belong to the same write.
  renameSync(metaTmp, metaPath);
}

/** What the detail view lists: one row per indexed file. */
export function kbFiles(data: Pick<KbMeta, 'files'> | null): KnowledgeFile[] {
  if (!data) return [];
  return data.files
    .map((file) => ({
      path: file.path,
      source: file.source,
      size: file.size,
      chunks: file.chunks,
      indexedAt: file.indexedAt,
      error: file.error,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Bytes on disk for one knowledge base (chunks + vectors). */
export function kbDiskBytes(dataDir: string, id: string): number {
  const dir = kbDir(dataDir, id);
  return [KB_META_FILE, KB_CHUNKS_FILE, KB_VECTORS_FILE].reduce((sum, file) => {
    try {
      return sum + statSync(join(dir, file)).size;
    } catch {
      return sum;
    }
  }, 0);
}

export function emptyKbData(settings: KnowledgeSettings): KbData {
  return {
    version: KB_INDEX_VERSION,
    model: KB_MODEL_ID,
    dim: KB_VECTOR_DIM,
    settings,
    files: [],
    chunks: [],
    vectors: new Float32Array(0),
  };
}
