import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KB_VECTOR_DIM } from '../src/agent/knowledge/constants';
import { KnowledgeManager } from '../src/agent/knowledge/manager';
import { searchKnowledge } from '../src/agent/knowledge/search';
import { readKbData, readRegistry } from '../src/agent/knowledge/store';

/** Deterministic stand-in for the ONNX model: bag-of-words into a fixed vector. */
function fakeEmbedder(texts: string[]): Promise<number[][]> {
  return Promise.resolve(
    texts.map((text) => {
      const vector = new Float32Array(KB_VECTOR_DIM);
      for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
        let hash = 0;
        for (let i = 0; i < word.length; i += 1) hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
        vector[hash % KB_VECTOR_DIM] += 1;
      }
      const norm = Math.hypot(...vector) || 1;
      for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
      return Array.from(vector);
    }),
  );
}

let root: string;
let dataDir: string;
let docsDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-kb-'));
  dataDir = join(root, 'data');
  docsDir = join(root, 'docs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(
    join(docsDir, 'auth.md'),
    '# Authentication\n\nAccess tokens expire after fifteen minutes. Exchange the refresh token for a new pair at POST /oauth/token. A replayed refresh token revokes the whole session.\n',
  );
  writeFileSync(
    join(docsDir, 'deploy.md'),
    '# Deployment\n\nA release rolls out to ten percent of traffic first, waits five minutes, then continues or aborts. Rollback redeploys the previous tag.\n',
  );
  writeFileSync(join(docsDir, 'notes.txt'), 'Groceries: pickled cucumbers, dill, garlic.\n');
  writeFileSync(join(docsDir, 'ignored.bin'), 'binary');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function manager() {
  return new KnowledgeManager(dataDir, { progress: () => undefined, changed: () => undefined });
}

describe('knowledge manager', () => {
  it('creates, lists and removes bases, persisting the registry', () => {
    const kb = manager();
    const base = kb.create(docsDir, 'Docs');
    expect(base.name).toBe('Docs');
    expect(base.path).toBe(docsDir);
    expect(kb.list()).toHaveLength(1);
    expect(readRegistry(dataDir).map((b) => b.id)).toEqual([base.id]);

    kb.update(base.id, { name: 'Handbook' });
    expect(kb.get(base.id)?.name).toBe('Handbook');

    kb.remove(base.id);
    expect(kb.list()).toHaveLength(0);
    expect(readRegistry(dataDir)).toHaveLength(0);
  });

  it('rejects folders that do not exist and duplicate paths', () => {
    const kb = manager();
    expect(() => kb.create(join(root, 'nope'))).toThrow(/Not a folder/);
    kb.create(docsDir);
    expect(() => kb.create(docsDir)).toThrow(/Already a knowledge base/);
  });

  it('indexes a folder and records stats on the base', async () => {
    const kb = manager();
    const base = kb.create(docsDir);
    const result = await kb.index(base.id, { embed: fakeEmbedder });
    // ignored.bin is not an indexable extension.
    expect(result.files).toBe(3);
    expect(result.chunks).toBeGreaterThan(0);

    const fresh = kb.get(base.id)!;
    expect(fresh.fileCount).toBe(3);
    expect(fresh.chunkCount).toBe(result.chunks);
    expect(fresh.lastIndexedAt).not.toBeNull();
    expect(fresh.dim).toBe(KB_VECTOR_DIM);
    expect(fresh.indexing).toBe(false);
  });
});

describe('knowledge indexing and search', () => {
  async function indexedBase() {
    const kb = manager();
    const base = kb.create(docsDir);
    // Use the injected embedder so the test never touches the model download.
    const data = await import('../src/agent/knowledge/indexer');
    await data.indexKnowledgeBase(dataDir, base, { embed: fakeEmbedder });
    const fresh = kb.get(base.id)!;
    return { kb, base: fresh };
  }

  it('stores text and a packed vector matrix of the right shape', async () => {
    const { base } = await indexedBase();
    const data = await readKbData(dataDir, base.id);
    expect(data).not.toBeNull();
    expect(data!.dim).toBe(KB_VECTOR_DIM);
    expect(data!.vectors.length).toBe(data!.chunks.length * KB_VECTOR_DIM);
    expect(data!.chunks.some((c) => c.file === 'auth.md')).toBe(true);
  });

  it('finds the right file by keywords without the model (BM25 fallback)', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'refresh token expires', {
      topK: 3,
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits[0]?.file).toBe('auth.md');
    expect(hits[0]?.score).toBeGreaterThan(0);
  });

  it('blends vector similarity when an embedder is available', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'rollback previous release', {
      topK: 3,
      alpha: 0.4,
      embed: async (query) => (await fakeEmbedder([query]))[0],
    });
    expect(hits[0]?.file).toBe('deploy.md');
    expect(hits[0]?.vector).toBeGreaterThan(0);
  });

  it('returns nothing for a query with no matching content', async () => {
    const { base } = await indexedBase();
    const hits = await searchKnowledge(dataDir, [base], 'zzzqqq', {
      embed: () => Promise.reject(new Error('no model')),
    });
    expect(hits).toHaveLength(0);
  });
});

/** Smoke test that indexing picks up nested folders and skips build output. */
describe('collectIndexableFiles', async () => {
  const { collectIndexableFiles } = await import('../src/agent/knowledge/chunking');
  it('skips node_modules and unknown extensions', async () => {
    mkdirSync(join(docsDir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(docsDir, 'node_modules', 'pkg', 'index.js'), 'bad');
    mkdirSync(join(docsDir, 'src'), { recursive: true });
    writeFileSync(join(docsDir, 'src', 'app.ts'), 'export const x = 1;');
    const files = await collectIndexableFiles(docsDir);
    expect(files.some((f) => f.includes('node_modules'))).toBe(false);
    expect(files.some((f) => f.endsWith('app.ts'))).toBe(true);
  });
});
