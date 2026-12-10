import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { KnowledgeModelStatus, KnowledgeProgress } from '@shared/knowledge';
import { KB_MODEL_ID, KB_VECTOR_DIM, kbModelDir } from './constants';
import { indexKnowledgeBase, type IndexResult } from './indexer';
import { ensureModel, modelStatus } from './model';
import { searchKnowledge, type KnowledgeHit, invalidateKbCache } from './search';
import {
  newKnowledgeBase,
  readKbData,
  readRegistry,
  writeRegistry,
  type KnowledgeBase,
} from './store';

export interface KnowledgeEvents {
  progress(update: KnowledgeProgress): void;
  /** The registry or one base's stats changed. */
  changed(): void;
}

/**
 * Owns the knowledge-base registry and the (single at a time) indexing job.
 * Every mutation persists the registry before emitting `changed`, so views that
 * re-read on the signal always see the written state.
 */
export class KnowledgeManager {
  private bases: KnowledgeBase[];
  private jobs = new Map<string, AbortController>();

  constructor(
    private readonly dataDir: string,
    private readonly events: KnowledgeEvents,
  ) {
    this.bases = readRegistry(dataDir);
  }

  list(): KnowledgeBase[] {
    return this.bases.map((base) => ({ ...base, indexing: this.jobs.has(base.id) }));
  }

  get(id: string): KnowledgeBase | undefined {
    const base = this.bases.find((b) => b.id === id);
    return base ? { ...base, indexing: this.jobs.has(base.id) } : undefined;
  }

  isIndexing(id: string): boolean {
    return this.jobs.has(id);
  }

  create(path: string, name?: string): KnowledgeBase {
    const target = resolve(path);
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw new Error(`Not a folder: ${target}`);
    }
    if (this.bases.some((b) => b.path === target)) {
      throw new Error(`Already a knowledge base: ${target}`);
    }
    const base = newKnowledgeBase(`kb_${randomUUID().slice(0, 8)}`, (name?.trim() || basename(target)), target);
    this.bases.push(base);
    this.persist();
    return { ...base };
  }

  update(id: string, patch: { name?: string }): KnowledgeBase {
    const base = this.require(id);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Error('Name cannot be empty');
      base.name = name;
    }
    base.updatedAt = Date.now();
    this.persist();
    return { ...base };
  }

  remove(id: string): void {
    this.require(id);
    this.cancel(id);
    this.bases = this.bases.filter((b) => b.id !== id);
    invalidateKbCache(id);
    this.persist();
  }

  /** Start a full rebuild; resolves when the job finishes (the IPC handler does not wait). */
  async index(id: string, opts: { embed?: (texts: string[]) => Promise<number[][]> } = {}): Promise<IndexResult> {
    const base = this.require(id);
    if (this.jobs.has(id)) throw new Error('Indexing already running');
    const controller = new AbortController();
    this.jobs.set(id, controller);
    const emit = (progress: Omit<KnowledgeProgress, 'kbId' | 'kind'>) =>
      this.events.progress({ kbId: id, kind: 'index', ...progress });

    try {
      const result = await indexKnowledgeBase(this.dataDir, base, {
        signal: controller.signal,
        embed: opts.embed,
        onProgress: (p) => emit({ phase: p.phase, done: p.done, total: p.total, file: p.file }),
        onDownload: (p) =>
          emit({
            phase: p.phase,
            done: p.done,
            total: p.total,
            file: p.file,
            bytesPerSecond: p.bytesPerSecond,
            connections: p.connections,
          }),
      });
      const fresh = this.require(id);
      fresh.fileCount = result.files;
      fresh.chunkCount = result.chunks;
      fresh.lastIndexedAt = Date.now();
      fresh.updatedAt = Date.now();
      fresh.model = KB_MODEL_ID;
      fresh.dim = KB_VECTOR_DIM;
      fresh.error = null;
      this.persist();
      return result;
    } catch (err) {
      const fresh = this.require(id);
      fresh.error = err instanceof Error ? err.message : String(err);
      fresh.updatedAt = Date.now();
      this.persist();
      throw err;
    } finally {
      this.jobs.delete(id);
      this.events.changed();
    }
  }

  cancel(id: string): void {
    this.jobs.get(id)?.abort();
    this.jobs.delete(id);
  }

  modelStatus(): KnowledgeModelStatus {
    return modelStatus(kbModelDir(this.dataDir));
  }

  /** Download the shared model; progress goes to `onProgress`. */
  async downloadModel(): Promise<KnowledgeModelStatus> {
    const dir = kbModelDir(this.dataDir);
    await ensureModel(dir, {
      onProgress: (p) =>
        this.events.progress({
          kbId: null,
          kind: 'download',
          phase: p.phase,
          done: p.done,
          total: p.total,
          file: p.file,
          bytesPerSecond: p.bytesPerSecond,
          connections: p.connections,
        }),
    });
    this.events.changed();
    return this.modelStatus();
  }

  async search(
    ids: string[],
    query: string,
    opts: { topK?: number; signal?: AbortSignal; embed?: (query: string) => Promise<number[]> } = {},
  ): Promise<KnowledgeHit[]> {
    const selected = ids
      .map((id) => this.bases.find((b) => b.id === id))
      .filter((b): b is KnowledgeBase => Boolean(b));
    return searchKnowledge(this.dataDir, selected, query, opts);
  }

  /** True when a base has vectors ready to search. */
  async isReady(id: string): Promise<boolean> {
    return (await readKbData(this.dataDir, id)) !== null;
  }

  private require(id: string): KnowledgeBase {
    const base = this.bases.find((b) => b.id === id);
    if (!base) throw new Error(`Unknown knowledge base: ${id}`);
    return base;
  }

  private persist(): void {
    writeRegistry(this.dataDir, this.bases);
    this.events.changed();
  }
}
