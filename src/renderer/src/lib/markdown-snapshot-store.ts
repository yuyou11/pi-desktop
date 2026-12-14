// Persist rendered-HTML snapshots across restarts.
//
// Reads happen while a session opens, before its rows mount, so a conversation opened in a later
// run can paint from HTML instead of parsing every finished reply again. Writes are fire-and-forget
// from the capture effect; a burst of captures is queued and flushed in one transaction, and the
// store is pruned to a bounded number of entries, oldest first.

const DB_NAME = 'pi-desktop-markdown';
const DB_VERSION = 1;
const STORE = 'snapshots';
const MAX_ENTRIES = 1200;
/** The count check is cheap but not free: run it once every N written rows. */
const PRUNE_EVERY = 40;
/** A capture effect runs once per message; collecting them briefly turns a burst into one transaction. */
const FLUSH_DELAY_MS = 200;
/** Keep one transaction from growing without bound when captures keep coming. */
const MAX_BATCH = 100;

interface Row {
  key: string;
  html: string;
  at: number;
}

interface SnapshotInput {
  key: string;
  html: string;
}

let opening: Promise<IDBDatabase | null> | null = null;
let writes = 0;

const pending = new Map<string, string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | null = null;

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

export function writeMarkdownSnapshots(rows: SnapshotInput[]) {
  if (!rows.length) return;
  for (const row of rows) pending.set(row.key, row.html);
  if (pending.size >= MAX_BATCH) {
    void flushMarkdownSnapshots();
    return;
  }
  scheduleFlush();
}

/** Write everything queued so far in one transaction. */
export function flushMarkdownSnapshots(): Promise<void> {
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  if (flushing) return flushing;
  flushing = flushPending()
    .catch(() => {
      // A full or unavailable profile only costs the next parse.
    })
    .finally(() => {
      flushing = null;
      if (pending.size) scheduleFlush();
    });
  return flushing;
}

function scheduleFlush() {
  if (flushTimer !== undefined || flushing) return;
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    void flushMarkdownSnapshots();
  }, FLUSH_DELAY_MS);
}

async function flushPending() {
  if (!pending.size) return;
  const db = await database();
  if (!db) {
    pending.clear();
    return;
  }
  while (pending.size) {
    const batch: SnapshotInput[] = [];
    for (const [key, html] of pending) {
      batch.push({ key, html });
      if (batch.length >= MAX_BATCH) break;
    }
    for (const row of batch) pending.delete(row.key);
    if (!(await writeBatch(db, batch))) return;
  }
}

function writeBatch(db: IDBDatabase, rows: SnapshotInput[]): Promise<boolean> {
  return new Promise((resolve) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE, 'readwrite');
    } catch {
      resolve(false);
      return;
    }
    const store = tx.objectStore(STORE);
    const at = Date.now();
    for (const row of rows) store.put({ key: row.key, html: row.html, at } satisfies Row);
    tx.oncomplete = () => {
      prune(db, rows.length);
      resolve(true);
    };
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function prune(db: IDBDatabase, rows: number) {
  writes += rows;
  if (writes < PRUNE_EVERY) return;
  writes %= PRUNE_EVERY;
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
