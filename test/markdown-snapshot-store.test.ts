import { describe, expect, it } from 'vitest';

interface StoredRow {
  key: string;
  html: string;
  at: number;
}

/** Only the slice of IndexedDB the snapshot store uses; transactions report completion asynchronously. */
function installFakeIndexedDB() {
  const rows = new Map<string, StoredRow>();
  const transactions: IDBTransactionMode[] = [];

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {
      return { createIndex() {} };
    },
    transaction(_name: string, mode: IDBTransactionMode) {
      transactions.push(mode);
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore() {
          return {
            put(row: StoredRow) {
              rows.set(row.key, row);
            },
            get(key: string) {
              const request = { result: undefined as StoredRow | undefined, onsuccess: null as (() => void) | null };
              setTimeout(() => {
                request.result = rows.get(key);
                request.onsuccess?.();
              }, 0);
              return request;
            },
            count() {
              const request = { result: 0, onsuccess: null as (() => void) | null };
              setTimeout(() => {
                request.result = rows.size;
                request.onsuccess?.();
              }, 0);
              return request;
            },
            index() {
              return {
                openCursor() {
                  const request = { result: null, onsuccess: null as (() => void) | null };
                  setTimeout(() => request.onsuccess?.(), 0);
                  return request;
                },
              };
            },
          };
        },
      };
      // Complete after the store has installed its handlers and created its requests.
      queueMicrotask(() => setTimeout(() => tx.oncomplete?.(), 0));
      return tx;
    },
  };

  globalThis.indexedDB = {
    open() {
      const request = {} as { result?: unknown; onsuccess?: () => void };
      setTimeout(() => {
        request.result = db;
        request.onsuccess?.();
      }, 0);
      return request;
    },
  } as unknown as IDBFactory;

  return { rows, transactions };
}

const fake = installFakeIndexedDB();
const { flushMarkdownSnapshots, readMarkdownSnapshots, writeMarkdownSnapshots } =
  await import('../src/renderer/src/lib/markdown-snapshot-store');

describe('markdown snapshot store', () => {
  it('writes queued snapshots in one transaction and keeps the newest row per key', async () => {
    writeMarkdownSnapshots([{ key: 'a', html: 'A' }]);
    writeMarkdownSnapshots([{ key: 'b', html: 'B' }]);
    writeMarkdownSnapshots([{ key: 'a', html: 'A2' }]);
    const before = fake.transactions.length;

    await flushMarkdownSnapshots();
    expect(fake.transactions.slice(before)).toEqual(['readwrite']);
    expect(fake.rows.get('a')?.html).toBe('A2');
    expect(fake.rows.get('b')?.html).toBe('B');
  });

  it('flushes queued snapshots on its own after a short delay', async () => {
    const before = fake.transactions.length;
    writeMarkdownSnapshots([{ key: 'c', html: 'C' }]);
    writeMarkdownSnapshots([{ key: 'd', html: 'D' }]);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.transactions.slice(before)).toEqual(['readwrite']);
    expect(fake.rows.get('c')?.html).toBe('C');
    expect(fake.rows.get('d')?.html).toBe('D');
  });

  it('reads saved snapshots back and ignores unknown keys', async () => {
    const found = await readMarkdownSnapshots(['a', 'missing']);
    expect(found.get('a')).toBe('A2');
    expect(found.has('missing')).toBe(false);
  });
});
