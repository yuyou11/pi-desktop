import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeProgress } from '@shared/knowledge';
import { KB_EMBED_BATCH, KB_VECTOR_DIM, kbModelDir } from '../src/agent/knowledge/constants';
import { indexKnowledgeBase } from '../src/agent/knowledge/indexer';
import { KnowledgeManager } from '../src/agent/knowledge/manager';
import { searchKnowledge } from '../src/agent/knowledge/search';
import { readKbData, readRegistry } from '../src/agent/knowledge/store';

/** Deterministic stand-in for the ONNX model: bag-of-words into a fixed vector. */
function fakeEmbedder(texts: string[]): Promise<Float32Array> {
  const out = new Float32Array(texts.length * KB_VECTOR_DIM);
  texts.forEach((text, index) => {
    const vector = new Float32Array(KB_VECTOR_DIM);
    for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
      let hash = 0;
      for (let i = 0; i < word.length; i += 1) hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
      vector[hash % KB_VECTOR_DIM] += 1;
    }
    const norm = Math.hypot(...vector) || 1;
    for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
    out.set(vector, index * KB_VECTOR_DIM);
  });
  return Promise.resolve(out);
}

/** One base at a time: what was embedded, so incremental runs can be asserted. */
function tracker() {
  const embedded: string[] = [];
  return {
    embedded,
    embed: (texts: string[]) => {
      embedded.push(...texts);
      return fakeEmbedder(texts);
    },
  };
}

let root: string;
let dataDir: string;
let docsDir: string;

const AUTH =
  '# Authentication\n\nAccess tokens expire after fifteen minutes. Exchange the refresh token for a new pair at POST /oauth/token. A replayed refresh token revokes the whole session.\n';
const DEPLOY =
  '# Deployment\n\nA release rolls out to ten percent of traffic first, waits five minutes, then continues or aborts. Rollback redeploys the previous tag.\n';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-kb-'));
  dataDir = join(root, 'data');
  docsDir = join(root, 'docs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(join(docsDir, 'auth.md'), AUTH);
  writeFileSync(join(docsDir, 'deploy.md'), DEPLOY);
  writeFileSync(join(docsDir, 'notes.txt'), 'Groceries: pickled cucumbers, dill, garlic.\n');
  writeFileSync(join(docsDir, 'ignored.bin'), 'binary');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function manager() {
  return new KnowledgeManager(dataDir, {
    progress: () => undefined,
    changed: () => undefined,
  });
}

async function createBase(kb: KnowledgeManager, imports = [{ path: docsDir, kind: 'folder' as const }]) {
  return kb.create({ name: 'Docs', imports });
}

describe('knowledge manager', () => {
  it('creates, lists, renames and removes bases, persisting the registry', async () => {
    const kb = manager();
    const base = await createBase(kb);
    expect(base.name).toBe('Docs');
    expect(base.sources[0].path).toBe('docs');
    expect(base.sources[0].origin).toBe(docsDir);
    expect(kb.list()).toHaveLength(1);
    expect(readRegistry(dataDir).map((b) => b.id)).toEqual([base.id]);

    await kb.update(base.id, { name: 'Handbook' });
    expect(kb.get(base.id)?.name).toBe('Handbook');

    kb.remove(base.id);
    expect(kb.list()).toHaveLength(0);
    expect(readRegistry(dataDir)).toHaveLength(0);
  });

  it('rejects missing paths, duplicate base sources and unsupported files', async () => {
    const kb = manager();
    await expect(kb.create({ name: 'Nope', imports: [{ path: join(root, 'nope'), kind: 'folder' }] })).rejects.toThrow(
      /Not found/,
    );
    const base = await createBase(kb);
    await expect(kb.addSources(base.id, [{ path: join(docsDir, 'ignored.bin'), kind: 'file' }])).rejects.toThrow(
      /Unsupported file type/,
    );
    await kb.addSources(base.id, [{ path: join(docsDir, 'auth.md'), kind: 'file' }]);
    await kb.addSources(base.id, [{ path: join(docsDir, 'auth.md'), kind: 'file' }]);
    expect(kb.get(base.id)?.sources).toHaveLength(2);
  });

  it('indexes a folder and records stats on the base', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const result = await kb.index(base.id, { embed: tracker().embed });
    // ignored.bin is not an indexable extension.
    expect(result.files).toBe(3);
    expect(result.chunks).toBeGreaterThan(0);

    const fresh = kb.get(base.id)!;
    expect(fresh.fileCount).toBe(3);
    expect(fresh.chunkCount).toBe(result.chunks);
    expect(fresh.lastIndexedAt).not.toBeNull();
    expect(fresh.dim).toBe(KB_VECTOR_DIM);
    expect(fresh.indexing).toBe(false);
    expect(fresh.error).toBeNull();
  });

  it('keeps unchanged files instead of embedding them again', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const first = tracker();
    await kb.index(base.id, { embed: first.embed });
    expect(first.embedded.length).toBe(kb.get(base.id)!.chunkCount);

    const extra = join(root, 'extra.md');
    writeFileSync(extra, '# New\n\nA brand new note about rotating certificates and their renewal window.\n');
    await kb.addSources(base.id, [{ path: extra, kind: 'file' }]);
    const second = tracker();
    await kb.index(base.id, { embed: second.embed });
    // Only the new file's chunk was embedded; the other three were reused.
    expect(second.embedded).toHaveLength(1);
    expect(second.embedded[0]).toContain('rotating certificates');
    expect(kb.get(base.id)?.fileCount).toBe(4);
  });

  it('re-embeds everything when the chunking settings change or the run is forced', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const first = tracker();
    await kb.index(base.id, { embed: first.embed });

    await kb.update(base.id, { settings: { chunkSize: 300 } });
    const second = tracker();
    await kb.index(base.id, { embed: second.embed });
    expect(second.embedded.length).toBe(kb.get(base.id)?.chunkCount);
    expect(second.embedded.length).toBeGreaterThan(0);

    const third = tracker();
    await kb.index(base.id, { force: true, embed: third.embed });
    expect(third.embedded.length).toBe(kb.get(base.id)?.chunkCount);
  });

  it('drops files whose source was removed', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    const before = kb.get(base.id)!.chunkCount;

    await kb.removeFile(base.id, join(dataDir, 'knowledge', base.id, 'raw', 'docs', 'auth.md'));
    // The stored index is pruned at once, before any rebuild.
    expect(kb.get(base.id)!.chunkCount).toBeLessThan(before);
    expect((await kb.detail(base.id)).files.some((file) => file.path === 'docs/auth.md')).toBe(false);
    const result = await kb.index(base.id, { embed: tracker().embed });
    expect(result.files).toBe(2);
    expect(kb.get(base.id)!.chunkCount).toBeLessThan(before);
    expect((await kb.detail(base.id)).files.some((file) => file.path === 'docs/auth.md')).toBe(false);
  });

  it('records per-file failures without failing the whole run', async () => {
    const kb = manager();
    writeFileSync(join(docsDir, 'broken.pdf'), 'not a pdf at all');
    const base = await createBase(kb);
    const result = await kb.index(base.id, { embed: tracker().embed });
    expect(result.errors.some((error) => error.file === 'docs/broken.pdf')).toBe(true);
    expect(result.files).toBe(3);
    expect(kb.get(base.id)!.error).toContain('broken.pdf');
  });
});

describe('managed copies', () => {
  it('imports files into the base raw folder and leaves the originals alone', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const raw = join(dataDir, 'knowledge', base.id, 'raw');
    expect(base.sources[0]).toMatchObject({ path: 'docs', kind: 'folder', origin: docsDir });
    for (const name of ['auth.md', 'deploy.md', 'notes.txt']) {
      expect(existsSync(join(raw, 'docs', name))).toBe(true);
      expect(existsSync(join(docsDir, name))).toBe(true);
    }
    expect(existsSync(join(raw, 'docs', 'ignored.bin'))).toBe(false);
  });

  it('re-importing the same external path refreshes its copy instead of duplicating it', async () => {
    const kb = manager();
    const base = await createBase(kb);
    writeFileSync(join(docsDir, 'added-later.md'), '# Later\n\nA file added after the first import.\n');
    await kb.addSources(base.id, [{ path: docsDir, kind: 'folder' }]);
    expect(kb.get(base.id)!.sources).toHaveLength(1);
    expect(existsSync(join(dataDir, 'knowledge', base.id, 'raw', 'docs', 'added-later.md'))).toBe(true);
  });

  it('removing a source deletes only the copy', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const raw = join(dataDir, 'knowledge', base.id, 'raw');
    await kb.removeSource(base.id, 'docs');
    expect(existsSync(join(raw, 'docs'))).toBe(false);
    expect(existsSync(join(docsDir, 'auth.md'))).toBe(true);
    expect(kb.get(base.id)!.sources).toHaveLength(0);
  });

  it('removing the base deletes its copies', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const dir = join(dataDir, 'knowledge', base.id);
    expect(existsSync(join(dir, 'raw', 'docs', 'auth.md'))).toBe(true);
    kb.remove(base.id);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(docsDir, 'auth.md'))).toBe(true);
  });

  it('browses imported folders one level at a time', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const root = await kb.browse(base.id, '');
    expect(root.parent).toBeNull();
    expect(root.entries).toEqual([{ name: 'docs', path: 'docs', kind: 'folder' }]);

    const sub = await kb.browse(base.id, 'docs');
    expect(sub.parent).toBe('');
    expect(sub.entries.map((entry) => entry.path).sort()).toEqual(['docs/auth.md', 'docs/deploy.md', 'docs/notes.txt']);
    expect(sub.entries.find((entry) => entry.name === 'auth.md')?.chunks).toBe(0);
  });

  it('reports per-file percentages while embedding', async () => {
    const kb = manager();
    const base = await createBase(kb);
    const progress: { files?: { path: string; percent: number }[] }[] = [];
    await indexKnowledgeBase(dataDir, kb.get(base.id)!, {
      onProgress: (update) => progress.push(update),
      embed: async (texts, onBatch) => {
        onBatch?.(texts.length, texts.length);
        return fakeEmbedder(texts);
      },
    });
    const perFile = progress.flatMap((update) => update.files ?? []).filter((file) => file.percent > 0);
    expect(perFile.length).toBeGreaterThan(0);
    expect(perFile.every((file) => file.percent <= 100)).toBe(true);
    expect(perFile.some((file) => file.percent === 100)).toBe(true);
  });

  it('migrates a version-1 base that pointed at an external folder', async () => {
    mkdirSync(join(dataDir, 'knowledge'), { recursive: true });
    writeFileSync(
      join(dataDir, 'knowledge', 'index.json'),
      JSON.stringify({
        version: 1,
        bases: [
          {
            id: 'kb_old',
            name: 'Old',
            path: docsDir,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            lastIndexedAt: Date.now(),
            fileCount: 3,
            chunkCount: 9,
            model: null,
            dim: null,
            error: 'Embedding worker exited (SIGTRAP)',
          },
        ],
      }),
    );
    const kb = manager();
    await kb.init();
    const base = kb.get('kb_old')!;
    expect(base.sources[0]).toMatchObject({ path: 'docs', origin: docsDir });
    expect(existsSync(join(dataDir, 'knowledge', 'kb_old', 'raw', 'docs', 'auth.md'))).toBe(true);
    expect(base.lastIndexedAt).toBeNull();
    expect(base.error).toContain('rebuild');
    expect(kb.list()).toHaveLength(1);
  });
});

describe('knowledge indexing and search', () => {
  async function indexedBase() {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    return { kb, base: kb.get(base.id)! };
  }

  it('stores text and a packed vector matrix of the right shape', async () => {
    const { base } = await indexedBase();
    const data = await readKbData(dataDir, base.id);
    expect(data).not.toBeNull();
    expect(data!.dim).toBe(KB_VECTOR_DIM);
    expect(data!.vectors.length).toBe(data!.chunks.length * KB_VECTOR_DIM);
    expect(data!.chunks.some((chunk) => chunk.path === 'docs/auth.md')).toBe(true);
    expect(data!.files.some((file) => file.path === 'docs/auth.md' && file.chunks === 1)).toBe(true);
  });

  it('lists files and folders from metadata without reading the vectors', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    rmSync(join(dataDir, 'knowledge', base.id, 'vectors.bin'));

    const detail = await kb.detail(base.id);
    expect(detail.files.some((file) => file.path === 'docs/auth.md')).toBe(true);
    const dir = await kb.browse(base.id, 'docs');
    expect(dir.entries.map((entry) => entry.name)).toContain('auth.md');
  });

  it('still reads a version-2 chunks.json until the base is written again', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    const data = await readKbData(dataDir, base.id);
    expect(data).not.toBeNull();
    const dir = join(dataDir, 'knowledge', base.id);
    rmSync(join(dir, 'meta.json'));
    writeFileSync(
      join(dir, 'chunks.json'),
      JSON.stringify({
        version: 2,
        model: data!.model,
        dim: data!.dim,
        settings: data!.settings,
        files: data!.files,
        chunks: data!.chunks,
      }),
    );

    expect((await kb.detail(base.id)).files.some((file) => file.path === 'docs/auth.md')).toBe(true);
    expect((await kb.browse(base.id, '')).entries[0]?.kind).toBe('folder');
  });

  it('submits changed chunks to the embedder in batches', async () => {
    const kb = manager();
    const big = Array.from({ length: 60 }, (_, i) => `# Section ${i}\n\n${'alpha beta gamma delta '.repeat(30)}`).join(
      '\n\n',
    );
    writeFileSync(join(docsDir, 'big.md'), big);
    const base = await createBase(kb);
    const sizes: number[] = [];
    await kb.index(base.id, {
      embed: async (texts, onBatch) => {
        sizes.push(texts.length);
        const vectors = await fakeEmbedder(texts);
        onBatch?.(texts.length, texts.length);
        return vectors;
      },
    });
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(KB_EMBED_BATCH);
    const data = await readKbData(dataDir, base.id);
    expect(data!.vectors.length).toBe(data!.chunks.length * KB_VECTOR_DIM);
  });

  it('finds the right file by keywords without the model (BM25 fallback)', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'refresh token expires', {
      topK: 3,
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits[0]?.file).toBe('docs/auth.md');
    expect(hits[0]?.score).toBeGreaterThan(0);
  });

  it('blends vector similarity when an embedder is available', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'rollback previous release', {
      topK: 3,
      alpha: 0.4,
      embed: async (query) => fakeEmbedder([query]),
    });
    expect(hits[0]?.file).toBe('docs/deploy.md');
    expect(hits[0]?.vector).toBeGreaterThan(0);
  });

  it('honours topK and the minimum score', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'token release notes', {
      topK: 2,
      minScore: 0.99,
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits.length).toBeLessThanOrEqual(2);
    for (const hit of hits) expect(hit.score).toBeGreaterThanOrEqual(0.99);
  });

  it('answers keyword-only when the embedding model is not downloaded', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    // No opts.embed: the manager must not start a 614 MB download for a query.
    const hits = await kb.search([base.id], 'refresh token expires');
    expect(hits[0]?.file).toBe('docs/auth.md');
    expect(hits[0]?.vector).toBe(0);
  });

  it('returns nothing for a query with no matching content', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'zzzqqq', {
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits).toHaveLength(0);
  });

  it('deletes the downloaded embedding model so it can be downloaded again', () => {
    let changed = 0;
    const kb = new KnowledgeManager(dataDir, { progress: () => undefined, changed: () => (changed += 1) });
    const dir = kbModelDir(dataDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), '{}');
    kb.deleteModel();
    expect(existsSync(dir)).toBe(false);
    expect(changed).toBe(1);
    expect(kb.modelStatus().ready).toBe(false);
    kb.dispose();
  });

  it('retrieves Chinese text with bigram tokens', async () => {
    const kb = manager();
    const chinese = join(root, 'zh');
    mkdirSync(chinese, { recursive: true });
    writeFileSync(
      join(chinese, 'guide.md'),
      '退款政策：购买后七天内可以申请全额退款，超过七天只能按比例退款。退款会在三个工作日内到账。\n',
    );
    const base = await kb.create({ name: '中文', imports: [{ path: chinese, kind: 'folder' }] });
    await kb.index(base.id, { embed: tracker().embed });
    const hits = await searchKnowledge(dataDir, [kb.get(base.id)!], '七天退款', {
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits[0]?.file).toBe('zh/guide.md');
  });
});

describe('knowledge progress throttling', () => {
  it('coalesces intermediate updates and flushes the latest, completion immediately', () => {
    vi.useFakeTimers();
    try {
      const events: KnowledgeProgress[] = [];
      const kb = new KnowledgeManager(dataDir, {
        progress: (update) => events.push(update),
        changed: () => undefined,
      });
      const emit = (kb as unknown as { emitProgress(update: KnowledgeProgress): void }).emitProgress.bind(kb);
      const base: KnowledgeProgress = { kbId: 'kb', kind: 'index', phase: 'reading', done: 0, total: 3 };
      emit(base);
      expect(events).toEqual([base]);

      const second = { ...base, done: 1 };
      const third = { ...base, done: 2 };
      emit(second);
      emit(third);
      expect(events).toHaveLength(1);
      vi.advanceTimersByTime(149);
      expect(events).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(events).toHaveLength(2);
      expect(events[1]).toBe(third);

      const complete = { ...base, done: 3 };
      emit(complete);
      expect(events.at(-1)).toBe(complete);
      kb.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('collectSourceFiles', async () => {
  const { collectSourceFiles } = await import('../src/agent/knowledge/chunking');
  it('skips node_modules, hidden folders and unknown extensions', async () => {
    mkdirSync(join(docsDir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(docsDir, 'node_modules', 'pkg', 'index.js'), 'bad');
    mkdirSync(join(docsDir, '.hidden'), { recursive: true });
    writeFileSync(join(docsDir, '.hidden', 'secret.md'), 'bad');
    mkdirSync(join(docsDir, 'src'), { recursive: true });
    writeFileSync(join(docsDir, 'src', 'app.ts'), 'export const x = 1;');
    const files = await collectSourceFiles([{ path: docsDir, kind: 'folder', addedAt: 0 }]);
    expect(files.files.some((file) => file.includes('node_modules'))).toBe(false);
    expect(files.files.some((file) => file.includes('.hidden'))).toBe(false);
    expect(files.files.some((file) => file.endsWith('app.ts'))).toBe(true);
  });

  it('accepts one file source as well as a folder', async () => {
    const files = await collectSourceFiles([{ path: join(docsDir, 'auth.md'), kind: 'file', addedAt: 0 }]);
    expect(files.files).toEqual([join(docsDir, 'auth.md')]);
  });
});

describe('agent control', () => {
  it('defaults to read-only and persists the write switch', async () => {
    const kb = manager();
    const base = await createBase(kb);
    expect(base.agentAccess).toBe('read');
    await expect(kb.writeAgentFile(base.id, 'notes.md', '# Note\n')).rejects.toThrow(/Agent control is off/);

    await kb.update(base.id, { agentAccess: 'write' });
    expect(kb.get(base.id)?.agentAccess).toBe('write');
    expect(readRegistry(dataDir).find((item) => item.id === base.id)?.agentAccess).toBe('write');
  });

  it('adds and replaces files inside raw/ and records new file sources', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.update(base.id, { agentAccess: 'write' });
    const raw = join(dataDir, 'knowledge', base.id, 'raw');

    const first = await kb.writeAgentFile(base.id, 'docs/new.md', '# New\n\nAlpha knowledge.\n');
    expect(first).toMatchObject({ path: 'docs/new.md', created: true, indexed: false });
    expect(readFileSync(join(raw, 'docs/new.md'), 'utf8')).toContain('Alpha knowledge');
    expect(kb.get(base.id)!.sources).toHaveLength(1);

    const root = await kb.writeAgentFile(base.id, 'root-note.md', 'Root note content.');
    expect(root.created).toBe(true);
    expect(kb.get(base.id)!.sources.some((source) => source.kind === 'file' && source.path === 'root-note.md')).toBe(
      true,
    );

    const replaced = await kb.writeAgentFile(base.id, 'root-note.md', 'Replaced root content.');
    expect(replaced.created).toBe(false);
    expect(readFileSync(join(raw, 'root-note.md'), 'utf8')).toBe('Replaced root content.');

    await expect(kb.writeAgentFile(base.id, '../escape.md', 'x')).rejects.toThrow(/inside|relative/);
    await expect(kb.writeAgentFile(base.id, 'evil.exe', 'x')).rejects.toThrow(/Unsupported file type/);
  });

  it('drops stale chunks after an edit and indexes the new text on the next run', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.update(base.id, { agentAccess: 'write' });
    await kb.index(base.id, { embed: tracker().embed });
    const before = kb.get(base.id)!.chunkCount;

    await kb.writeAgentFile(base.id, 'docs/auth.md', '# Auth\n\nNew secret rotation policy.\n');
    expect(kb.get(base.id)!.chunkCount).toBeLessThan(before);
    expect(kb.get(base.id)!.error).toMatch(/rebuild/);

    await kb.index(base.id, { embed: tracker().embed });
    const data = await readKbData(dataDir, base.id);
    expect(data!.chunks.some((chunk) => chunk.content.includes('New secret rotation policy'))).toBe(true);
  });

  it('reindexes automatically when the embedding model is already available', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.update(base.id, { agentAccess: 'write' });
    vi.spyOn(kb, 'modelStatus').mockReturnValue({
      ready: true,
      downloading: false,
      bytes: 1,
      dir: '',
      missing: [],
    });
    const index = vi.spyOn(kb, 'index').mockResolvedValue({
      files: 1,
      chunks: 1,
      durationMs: 0,
      errors: [],
      truncated: false,
      missing: [],
    });

    const result = await kb.writeAgentFile(base.id, 'docs/auto.md', '# Auto\n');
    expect(index).toHaveBeenCalledWith(base.id);
    expect(result.indexed).toBe(true);
  });

  it('deletes files only with the write switch and clears a removed path when rewritten', async () => {
    const kb = manager();
    const base = await createBase(kb);
    await kb.index(base.id, { embed: tracker().embed });
    await expect(kb.removeAgentFile(base.id, 'docs/auth.md')).rejects.toThrow(/Agent control is off/);

    await kb.update(base.id, { agentAccess: 'write' });
    await kb.removeAgentFile(base.id, 'docs/auth.md');
    const raw = join(dataDir, 'knowledge', base.id, 'raw');
    expect(existsSync(join(raw, 'docs/auth.md'))).toBe(false);
    expect(existsSync(join(docsDir, 'auth.md'))).toBe(true);
    expect((await kb.detail(base.id)).files.some((file) => file.path === 'docs/auth.md')).toBe(false);
    await expect(kb.removeAgentFile(base.id, 'docs')).rejects.toThrow(/Only files/);

    await kb.writeAgentFile(base.id, 'docs/auth.md', '# Auth\n\nBack again.\n');
    expect(kb.get(base.id)!.excluded).not.toContain(join(raw, 'docs/auth.md'));
  });
});
