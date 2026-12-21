import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import type {
  KnowledgeBase,
  KnowledgeBaseDetail,
  KnowledgeDirectory,
  KnowledgeDraft,
  KnowledgeImport,
  KnowledgeModelStatus,
  KnowledgePatch,
  KnowledgeProgress,
  KnowledgeSearchRequest,
  KnowledgeSource,
} from '@shared/knowledge';
import { KNOWLEDGE_TOP_K } from '@shared/knowledge';
import { createEmbedder, type Embedder } from './embed-client';
import {
  KB_CHUNKS_FILE,
  KB_MAX_TEXT_BYTES,
  KB_META_FILE,
  KB_MODEL_ID,
  KB_PROGRESS_INTERVAL_MS,
  KB_TEXT_EXTS,
  KB_VECTOR_DIM,
  KB_VECTORS_FILE,
  kbModelDir,
  kbRawDir,
} from './constants';
import { importInto, planImport, uniqueName } from './import';
import { indexKnowledgeBase, type IndexOptions, type IndexResult } from './indexer';
import { clearModel, ensureModel, modelStatus } from './model';
import { invalidateKbCache, searchKnowledge, type KnowledgeHit } from './search';
import {
  kbDir,
  kbFiles,
  newKnowledgeBase,
  writeKbData,
  normalizeSettings,
  readKbData,
  readKbMeta,
  readRegistry,
  writeRegistry,
  type KnowledgeBase as StoredBase,
} from './store';

export interface KnowledgeEvents {
  progress(update: KnowledgeProgress): void;
  /** The registry or one base's stats changed. */
  changed(): void;
}

/**
 * Owns the knowledge-base registry, the shared embedding process and the
 * indexing / importing jobs. Every mutation persists the registry before
 * emitting `changed`, so views that re-read on the signal always see the
 * written state.
 *
 * A base's sources are copies under its own `raw/` folder (Cherry Studio's
 * layout), not references to the user's folders: importing never moves or
 * edits the originals, and deleting a base removes only those copies.
 */
export class KnowledgeManager {
  private bases: StoredBase[];
  private jobs = new Map<string, AbortController>();
  private importing = new Set<string>();
  private searches = new Map<string, AbortController>();
  private progressSlots = new Map<
    string,
    { latest: KnowledgeProgress; timer: ReturnType<typeof setTimeout> | null; lastSentAt: number }
  >();
  private importQueue: Promise<unknown> = Promise.resolve();
  private downloading: Promise<KnowledgeModelStatus> | null = null;
  private readonly embedder: Embedder;

  constructor(
    private readonly dataDir: string,
    private readonly events: KnowledgeEvents,
  ) {
    this.bases = readRegistry(dataDir);
    this.embedder = createEmbedder(dataDir);
  }

  /**
   * Copy a registry written by the in-place version (one external folder, or
   * absolute source paths) into the managed `raw/` layout. Runs before the
   * host answers its first call, so no view ever sees the old shape.
   */
  async init(): Promise<void> {
    let changed = false;
    for (const base of this.bases) {
      const legacy = (base as { legacy?: boolean }).legacy === true;
      const absolute = base.sources.some((source) => isAbsolute(source.path));
      if (!legacy && !absolute) continue;
      changed = true;
      const sources: KnowledgeSource[] = [];
      const failed: string[] = [];
      for (const source of base.sources) {
        if (!isAbsolute(source.path)) {
          sources.push(source);
          continue;
        }
        try {
          const plan = await planImport({ path: source.path, kind: source.kind });
          const name = await uniqueName(kbRawDir(this.dataDir, base.id), plan.name);
          sources.push(await importInto(kbRawDir(this.dataDir, base.id), plan, name));
        } catch (err) {
          failed.push(`${source.path}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      base.sources = sources;
      delete (base as { legacy?: boolean }).legacy;
      delete (base as { path?: string }).path;
      base.fileCount = 0;
      base.chunkCount = 0;
      base.lastIndexedAt = null;
      base.model = null;
      base.dim = null;
      base.updatedAt = Date.now();
      base.error = failed.length
        ? `Could not import ${failed.join('; ')}. Add the sources again.`
        : sources.length > 0
          ? 'Sources moved into the knowledge base; rebuild the index.'
          : 'No sources left; add files or a folder again.';
      // Index files from the old layout point outside raw/ and must not be searched.
      rmSync(join(kbDir(this.dataDir, base.id), KB_CHUNKS_FILE), { force: true });
      rmSync(join(kbDir(this.dataDir, base.id), KB_VECTORS_FILE), { force: true });
      rmSync(join(kbDir(this.dataDir, base.id), KB_META_FILE), { force: true });
      invalidateKbCache(base.id);
    }
    if (changed) this.persist();
  }

  list(): KnowledgeBase[] {
    return this.bases.map((base) => ({
      ...base,
      sources: [...base.sources],
      indexing: this.jobs.has(base.id) || this.importing.has(base.id),
    }));
  }

  get(id: string): KnowledgeBase | undefined {
    const base = this.bases.find((b) => b.id === id);
    return base
      ? { ...base, sources: [...base.sources], indexing: this.jobs.has(base.id) || this.importing.has(base.id) }
      : undefined;
  }

  isIndexing(id: string): boolean {
    return this.jobs.has(id) || this.importing.has(id);
  }

  /** One directory of imported files, with the index stats known for files. */
  async browse(id: string, dir = ''): Promise<KnowledgeDirectory> {
    this.require(id);
    const clean = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const raw = kbRawDir(this.dataDir, id);
    const target = safeJoin(raw, clean);
    const info = await stat(target).catch(() => null);
    if (!info?.isDirectory()) throw new Error(`Unknown folder: ${clean}`);
    const meta = await readKbMeta(this.dataDir, id);
    const indexed = new Map((meta?.files ?? []).map((file) => [file.source, file]));
    const dirents = await readdir(target, { withFileTypes: true });
    const entries = await Promise.all(
      dirents
        .filter((entry) => !entry.name.startsWith('.'))
        .map(async (entry) => {
          const rel = clean ? `${clean}/${entry.name}` : entry.name;
          if (entry.isDirectory()) return { name: entry.name, path: rel, kind: 'folder' as const };
          if (!entry.isFile()) return null;
          const record = indexed.get(join(target, entry.name));
          const size =
            record?.size ??
            (await stat(join(target, entry.name))
              .then((s) => s.size)
              .catch(() => 0));
          return {
            name: entry.name,
            path: rel,
            kind: 'file' as const,
            size,
            chunks: record?.chunks ?? 0,
            error: record?.error,
          };
        }),
    );
    const parent = clean ? clean.split('/').slice(0, -1).join('/') : null;
    return {
      path: clean,
      parent,
      entries: entries
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1)),
    };
  }

  /** A base's detail: its files come from the last completed index. */
  async detail(id: string): Promise<KnowledgeBaseDetail> {
    const base = this.get(id);
    if (!base) throw new Error(`Unknown knowledge base: ${id}`);
    return { base, files: kbFiles(await readKbMeta(this.dataDir, id)) };
  }

  async create(draft: KnowledgeDraft): Promise<KnowledgeBase> {
    const name = draft.name.trim();
    if (!name) throw new Error('Name cannot be empty');
    const base = newKnowledgeBase(`kb_${randomUUID().slice(0, 8)}`, name, []);
    this.bases.push(base);
    mkdirSync(kbRawDir(this.dataDir, base.id), { recursive: true });
    this.persist();
    if (draft.imports?.length) await this.addSources(base.id, draft.imports);
    return this.get(base.id)!;
  }

  async update(id: string, patch: KnowledgePatch): Promise<KnowledgeBase> {
    const base = this.require(id);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Error('Name cannot be empty');
      base.name = name;
    }
    if (patch.settings) {
      const before = base.settings;
      base.settings = normalizeSettings({ ...base.settings, ...patch.settings });
      if (
        base.lastIndexedAt &&
        (before.chunkSize !== base.settings.chunkSize || before.chunkOverlap !== base.settings.chunkOverlap)
      ) {
        base.error = 'Chunking changed; rebuild the index.';
      }
    }
    if (patch.agentAccess !== undefined) base.agentAccess = patch.agentAccess === 'write' ? 'write' : 'read';
    base.updatedAt = Date.now();
    this.persist();
    return this.get(id)!;
  }

  /** Copy files / folders into the base; the originals are left untouched. */
  async addSources(id: string, imports: KnowledgeImport[]): Promise<KnowledgeBase> {
    this.require(id);
    if (this.jobs.has(id)) throw new Error('Indexing is running; wait for it to finish');
    const run = async () => {
      const base = this.require(id);
      const raw = kbRawDir(this.dataDir, base.id);
      for (const input of imports) {
        const origin = resolve(input.path);
        const existing = base.sources.find((source) => source.origin === origin);
        const plan = await planImport(input);
        // Picking the same external path again refreshes its copy instead of
        // creating a duplicate.
        const name = existing?.path ?? (await uniqueName(raw, plan.name));
        const source = await importInto(
          raw,
          plan,
          name,
          (progress) =>
            this.emitProgress({
              kbId: id,
              kind: 'import',
              phase: 'copying',
              done: progress.done,
              total: progress.total,
              file: progress.file,
            }),
          Boolean(existing),
        );
        if (existing) existing.addedAt = Date.now();
        else base.sources.push(source);
        base.updatedAt = Date.now();
        if (plan.truncated) base.error = 'File cap reached; only the first files were imported.';
        else if (base.lastIndexedAt) base.error = 'Sources changed; rebuild the index.';
        this.persist();
      }
      return this.get(id)!;
    };
    this.importing.add(id);
    // The list/detail views show the import as soon as it starts, not only when
    // the first copied file has finished.
    this.events.changed();
    const next = this.importQueue.then(run, run);
    this.importQueue = next.catch(() => undefined);
    try {
      return await next;
    } finally {
      this.importing.delete(id);
      this.events.changed();
    }
  }

  /** Remove one imported file or folder, its copy and its indexed chunks. */
  async removeSource(id: string, path: string): Promise<KnowledgeBase> {
    const base = this.require(id);
    if (this.jobs.has(id) || this.importing.has(id)) throw new Error('Indexing or importing is running');
    const source = base.sources.find((item) => item.path === path);
    if (!source) throw new Error('Source is not part of this knowledge base');
    const target = safeJoin(kbRawDir(this.dataDir, id), source.path);
    rmSync(target, { recursive: true, force: true });
    base.sources = base.sources.filter((item) => item !== source);
    base.excluded = base.excluded.filter((item) => !isInside(target, item));
    await this.dropIndexed(id, (chunk) => isInside(target, chunk.source));
    base.updatedAt = Date.now();
    this.persist();
    return this.get(id)!;
  }

  /** Remove one copied file without dropping the folder that contains it. */
  async removeFile(id: string, path: string): Promise<KnowledgeBase> {
    const base = this.require(id);
    if (this.jobs.has(id) || this.importing.has(id)) throw new Error('Indexing or importing is running');
    const raw = kbRawDir(this.dataDir, id);
    const target = isAbsolute(path) ? resolve(path) : safeJoin(raw, path);
    if (target === resolve(raw)) throw new Error('File is outside this knowledge base');
    if (!isInside(raw, target)) throw new Error('File is outside this knowledge base');
    rmSync(target, { force: true });
    base.sources = base.sources.filter((source) => !(source.kind === 'file' && safeJoin(raw, source.path) === target));
    if (!base.excluded.includes(target)) base.excluded.push(target);
    await this.dropIndexed(id, (chunk) => chunk.source === target);
    base.updatedAt = Date.now();
    this.persist();
    return this.get(id)!;
  }

  /**
   * Agent tool: add or replace one text file inside the base. Requires the
   * user's per-base write switch; the same path replaces the existing copy.
   */
  async writeAgentFile(
    id: string,
    path: string,
    content: string,
  ): Promise<{ path: string; created: boolean; indexed: boolean }> {
    const base = this.requireAgentWritable(id);
    if (this.jobs.has(id) || this.importing.has(id)) throw new Error('Indexing or importing is running');
    if (typeof content !== 'string') throw new Error('Content must be text');
    if (Buffer.byteLength(content, 'utf8') > KB_MAX_TEXT_BYTES) {
      throw new Error('File is larger than the knowledge-base text limit');
    }
    const rel = agentPath(path);
    const ext = extname(rel).toLowerCase();
    if (!KB_TEXT_EXTS.has(ext)) throw new Error(`Unsupported file type: ${ext || rel}`);
    const raw = kbRawDir(this.dataDir, id);
    const target = safeJoin(raw, rel);
    if (target === resolve(raw)) throw new Error('Path must name a file');
    const existing = await stat(target).catch(() => null);
    if (existing?.isDirectory()) throw new Error('A folder already exists at that path');
    const created = !existing;
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.agent-${randomUUID().slice(0, 8)}`;
    try {
      await writeFile(tmp, content, 'utf8');
      await rename(tmp, target);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    base.excluded = base.excluded.filter((item) => resolve(item) !== target);
    if (!base.sources.some((source) => sourceCovers(raw, source, target))) {
      base.sources.push({ path: rel, kind: 'file', addedAt: Date.now() });
    }
    const hadIndex = base.lastIndexedAt !== null;
    base.updatedAt = Date.now();
    // The old chunks belong to the replaced text; drop them before the next search.
    await this.dropIndexed(id, (chunk) => chunk.source === target);
    this.persist();
    let indexed = false;
    if (this.modelStatus().ready) {
      try {
        await this.index(id);
        indexed = true;
      } catch {
        // index() records the failure on the base; the file itself is saved.
      }
    } else if (hadIndex) {
      base.error = 'Content changed; rebuild the index.';
      base.updatedAt = Date.now();
      this.persist();
    }
    return { path: rel, created, indexed };
  }

  /** Agent tool: delete one file. The tool's permission gate always asks the user first. */
  async removeAgentFile(id: string, path: string): Promise<{ path: string }> {
    this.requireAgentWritable(id);
    if (this.jobs.has(id) || this.importing.has(id)) throw new Error('Indexing or importing is running');
    const rel = agentPath(path);
    const raw = kbRawDir(this.dataDir, id);
    const target = safeJoin(raw, rel);
    if (target === resolve(raw)) throw new Error('Path must name a file');
    const info = await stat(target).catch(() => null);
    if (!info) throw new Error(`File not found: ${rel}`);
    if (!info.isFile()) throw new Error('Only files can be deleted');
    await this.removeFile(id, rel);
    return { path: rel };
  }

  remove(id: string): void {
    this.require(id);
    if (this.importing.has(id)) throw new Error('Import is still running');
    this.cancel(id);
    this.bases = this.bases.filter((base) => base.id !== id);
    invalidateKbCache(id);
    rmSync(kbDir(this.dataDir, id), { recursive: true, force: true });
    this.persist();
  }

  /** Start a rebuild; resolves when the job finishes. */
  async index(id: string, opts: { force?: boolean; embed?: IndexOptions['embed'] } = {}): Promise<IndexResult> {
    if (this.jobs.has(id)) throw new Error('Indexing already running');
    // A model already downloading in this process owns the weight files; wait
    // for it instead of letting the worker download the same files too.
    if (this.downloading) await this.downloading;
    // An import that is still copying files would race the walk below.
    if (this.importing.has(id)) await this.importQueue;
    const current = this.require(id);
    const base = {
      ...current,
      sources: [...current.sources],
      excluded: [...current.excluded],
      settings: { ...current.settings },
    };
    const controller = new AbortController();
    this.jobs.set(id, controller);
    this.events.changed();

    const emit = (progress: Omit<KnowledgeProgress, 'kbId' | 'kind'>) =>
      this.emitProgress({ kbId: id, kind: 'index', ...progress });

    const embed: IndexOptions['embed'] =
      opts.embed ??
      ((texts, onBatch, onDownload) =>
        this.embedder.documents(texts, {
          signal: controller.signal,
          onBatch,
          onProgress: onDownload,
        }));

    try {
      const result = await indexKnowledgeBase(this.dataDir, base, {
        signal: controller.signal,
        force: opts.force,
        embed,
        onProgress: (progress) => emit(progress),
        onDownload: (progress) =>
          emit({
            phase: progress.phase === 'assembling' ? 'assembling' : 'downloading',
            done: progress.done,
            total: progress.total,
            file: progress.file,
            bytesPerSecond: progress.bytesPerSecond,
            connections: progress.connections,
          }),
      });
      const fresh = this.require(id);
      fresh.fileCount = result.files;
      fresh.chunkCount = result.chunks;
      fresh.lastIndexedAt = Date.now();
      fresh.updatedAt = Date.now();
      fresh.model = KB_MODEL_ID;
      fresh.dim = KB_VECTOR_DIM;
      const problems = [
        ...result.errors.map((error) => `${error.file}: ${error.message}`),
        ...(result.truncated ? ['File cap reached; only the first files were indexed'] : []),
        ...result.missing.map((path) => `Missing source: ${path}`),
      ];
      fresh.error = problems.length > 0 ? problems.slice(0, 3).join('; ') : null;
      this.persist();
      return result;
    } catch (err) {
      // A cancelled run leaves the previous index and its stats untouched.
      if (!controller.signal.aborted) {
        const fresh = this.require(id);
        fresh.error = err instanceof Error ? err.message : String(err);
        fresh.updatedAt = Date.now();
        this.persist();
      }
      throw err;
    } finally {
      this.jobs.delete(id);
      this.events.changed();
    }
  }

  cancel(id: string): void {
    // The job removes itself in its `finally`; deleting it here would let a
    // second run start before the first one finished unwinding.
    this.jobs.get(id)?.abort();
  }

  modelStatus(): KnowledgeModelStatus {
    return modelStatus(kbModelDir(this.dataDir));
  }

  /** Remove the downloaded embedding model; keyword search keeps working without it. */
  deleteModel(): void {
    if (this.jobs.size > 0 || this.importing.size > 0) {
      throw new Error('Indexing or importing is running; finish it before deleting the model');
    }
    if (this.downloading) throw new Error('Embedding model is still downloading');
    if (this.searches.size > 0) throw new Error('A knowledge search is running; try again after it finishes');
    this.embedder.dispose();
    clearModel(kbModelDir(this.dataDir));
    this.events.changed();
  }

  /** Download the shared model; progress goes to `events.progress`. */
  async downloadModel(): Promise<KnowledgeModelStatus> {
    if (this.jobs.size > 0 || this.importing.size > 0) {
      throw new Error('Indexing or importing is running; the model downloads with it');
    }
    if (this.downloading) return this.downloading;
    this.downloading = this.runDownload().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  private async runDownload(): Promise<KnowledgeModelStatus> {
    const dir = kbModelDir(this.dataDir);
    await ensureModel(dir, {
      onProgress: (progress) => this.emitProgress({ kbId: null, kind: 'download', ...progress }),
    });
    this.events.changed();
    return this.modelStatus();
  }

  async search(
    ids: string[],
    query: string,
    opts: {
      topK?: number;
      minScore?: number;
      signal?: AbortSignal;
      embed?: (query: string) => Promise<ArrayLike<number>>;
    } = {},
  ): Promise<KnowledgeHit[]> {
    const selected = ids
      .map((id) => this.bases.find((base) => base.id === id))
      .filter((base): base is StoredBase => Boolean(base));
    // A query must never start a 614 MB download behind the user's back: when
    // the weights are absent, keyword search still answers.
    const embed =
      opts.embed ??
      (this.modelStatus().ready ? (text: string) => this.embedder.query(text, { signal: opts.signal }) : undefined);
    return searchKnowledge(this.dataDir, selected, query, {
      topK: opts.topK ?? selected[0]?.settings.topK ?? KNOWLEDGE_TOP_K,
      minScore: opts.minScore ?? selected[0]?.settings.minScore ?? 0,
      signal: opts.signal,
      embed,
    });
  }

  /** Search request from the manager page: one call, the bases' own limits. */
  async searchRequest(request: KnowledgeSearchRequest): Promise<KnowledgeHit[]> {
    const searchId = request.searchId;
    if (!searchId) {
      return this.search(request.ids, request.query, {
        topK: request.topK,
        minScore: request.minScore,
      });
    }
    const controller = new AbortController();
    this.searches.get(searchId)?.abort();
    this.searches.set(searchId, controller);
    try {
      return await this.search(request.ids, request.query, {
        topK: request.topK,
        minScore: request.minScore,
        signal: controller.signal,
      });
    } finally {
      if (this.searches.get(searchId) === controller) this.searches.delete(searchId);
    }
  }

  cancelSearch(searchId: string): void {
    this.searches.get(searchId)?.abort();
  }

  /** True when a base has vectors ready to search. */
  async isReady(id: string): Promise<boolean> {
    return (await readKbData(this.dataDir, id)) !== null;
  }

  dispose(): void {
    for (const controller of this.jobs.values()) controller.abort();
    this.jobs.clear();
    for (const controller of this.searches.values()) controller.abort();
    this.searches.clear();
    for (const slot of this.progressSlots.values()) if (slot.timer) clearTimeout(slot.timer);
    this.progressSlots.clear();
    this.embedder.dispose();
    invalidateKbCache();
  }

  /** Remove a source's chunks and vectors from the stored index right away. */
  private async dropIndexed(id: string, drop: (chunk: { source: string }) => boolean): Promise<void> {
    const data = await readKbData(this.dataDir, id);
    if (!data) return;
    const kept: { chunk: (typeof data.chunks)[number]; offset: number }[] = [];
    data.chunks.forEach((chunk, index) => {
      if (!drop(chunk)) kept.push({ chunk, offset: index * data.dim });
    });
    if (kept.length === data.chunks.length) return;
    const vectors = new Float32Array(kept.length * data.dim);
    kept.forEach((item, index) => {
      vectors.set(data.vectors.subarray(item.offset, item.offset + data.dim), index * data.dim);
    });
    const sources = new Set(kept.map((item) => item.chunk.source));
    const files = data.files.filter((file) => sources.has(file.source));
    await writeKbData(this.dataDir, id, { ...data, files, chunks: kept.map((item) => item.chunk), vectors });
    const base = this.require(id);
    base.fileCount = files.filter((file) => file.chunks > 0).length;
    base.chunkCount = kept.length;
    if (kept.length === 0) base.lastIndexedAt = null;
    invalidateKbCache(id);
  }

  private require(id: string): StoredBase {
    const base = this.bases.find((b) => b.id === id);
    if (!base) throw new Error(`Unknown knowledge base: ${id}`);
    return base;
  }

  private requireAgentWritable(id: string): StoredBase {
    const base = this.require(id);
    if (base.agentAccess !== 'write') throw new Error('Agent control is off for this knowledge base');
    return base;
  }

  private persist(): void {
    writeRegistry(this.dataDir, this.bases);
    this.events.changed();
  }

  /**
   * Coalesce progress down to one push per interval while keeping the latest
   * reading; completion (done reaches total) is sent immediately.
   */
  private emitProgress(update: KnowledgeProgress): void {
    const key = `${update.kind}:${update.kbId ?? ''}`;
    if (update.total > 0 && update.done >= update.total) {
      const pending = this.progressSlots.get(key);
      if (pending?.timer) clearTimeout(pending.timer);
      this.progressSlots.delete(key);
      this.events.progress(update);
      return;
    }
    const now = Date.now();
    const slot = this.progressSlots.get(key);
    if (!slot) {
      this.events.progress(update);
      this.progressSlots.set(key, { latest: update, timer: null, lastSentAt: now });
      return;
    }
    slot.latest = update;
    if (slot.timer) return;
    const wait = Math.max(0, KB_PROGRESS_INTERVAL_MS - (now - slot.lastSentAt));
    slot.timer = setTimeout(() => {
      const current = this.progressSlots.get(key);
      if (!current) return;
      current.timer = null;
      current.lastSentAt = Date.now();
      this.events.progress(current.latest);
    }, wait);
    slot.timer.unref?.();
  }
}

/** Join a relative path under `root`, refusing anything that escapes it. */
function safeJoin(root: string, path: string): string {
  const target = resolve(root, path);
  if (!isInside(root, target)) throw new Error('Path is outside the knowledge base');
  return target;
}

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !isAbsolute(rel));
}

/** A POSIX path relative to the base's raw/ folder; traversal and absolute paths are refused. */
function agentPath(input: string): string {
  const cleaned = String(input ?? '')
    .replace(/\\/g, '/')
    .trim();
  if (!cleaned) throw new Error('Path cannot be empty');
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
    throw new Error('Path must be relative to the knowledge base');
  }
  const segments = cleaned.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    throw new Error('Path must stay inside the knowledge base');
  }
  return segments.join('/');
}

/** Whether an existing source would already include a file at `target` on the next index. */
function sourceCovers(raw: string, source: KnowledgeSource, target: string): boolean {
  const sourcePath = safeJoin(raw, source.path);
  return source.kind === 'folder' ? isInside(sourcePath, target) : sourcePath === target;
}
