// Persist rendered-HTML snapshots across restarts.
//
// Reads happen while a session opens, before its rows mount, so a conversation opened in a later
// run can paint from HTML instead of parsing every finished reply again. Writes are fire-and-forget
// from the capture effect; the store is pruned to a bounded number of entries, oldest first.

const DB_NAME = 'pi-desktop-markdown';
const DB_VERSION = 1;
const STORE = 'snapshots';
const MAX_ENTRIES = 1200;
/** The count check is cheap but not free: run it once every N writes. */
const PRUNE_EVERY = 40;

interface Row {
  key: string;
  html: string;
  at: number;
}

let opening: Promise<IDBDatabase | null> | null = null;
let writes = 0;

function database(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(STORE)) return;
      const store = db.createObjectStore(STORE, { keyPath: 'key' });
      store.createIndex('at', 'at');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return opening;
}

/** The snapshots of these keys that a previous run saved; keys it does not know are simply absent. */
export async function readMarkdownSnapshots(keys: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!keys.length) return found;
  const db = await database();
  if (!db) return found;
  await new Promise<void>((resolve) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE, 'readonly');
    } catch {
      resolve();
      return;
    }
    const store = tx.objectStore(STORE);
    for (const key of keys) {
      const request = store.get(key);
      request.onsuccess = () => {
        const row = request.result as Row | undefined;
        if (row?.html) found.set(key, row.html);
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  return found;
}

export function writeMarkdownSnapshots(rows: { key: string; html: string }[]) {
  if (!rows.length) return;
  void database()
    .then((db) => {
      if (!db) return;
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const row of rows) store.put({ key: row.key, html: row.html, at: Date.now() } satisfies Row);
      tx.oncomplete = () => prune(db);
    })
    .catch(() => {
      // A full or unavailable profile only costs the next parse.
    });
}

function prune(db: IDBDatabase) {
  writes += 1;
  if (writes % PRUNE_EVERY !== 0) return;
  let tx: IDBTransaction;
  try {
    tx = db.transaction(STORE, 'readwrite');
  } catch {
    return;
  }
  const store = tx.objectStore(STORE);
  const count = store.count();
  count.onsuccess = () => {
    let excess = count.result - MAX_ENTRIES;
    if (excess <= 0) return;
    const cursor = store.index('at').openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current || excess <= 0) return;
      current.delete();
      excess -= 1;
      current.continue();
    };
  };
}
