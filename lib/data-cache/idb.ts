/** Device-local persistence for cached reads. Every call fails soft: no IndexedDB means memory only. */

export type StoredEntry = {
  k: string;
  body: string;
  ct: string;
  /** Data version the read was taken at; null when it was taken mid-write. */
  v: string | null;
  /** Local calendar day the read was taken on. */
  day: string;
  at: number;
  size: number;
};

type IndexRow = Pick<StoredEntry, "k" | "size" | "at">;

const DB_NAME = "fintrk-data-cache";
const ENTRIES = "e";
const INDEX = "ix";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ENTRIES)) db.createObjectStore(ENTRIES, { keyPath: "k" });
        if (!db.objectStoreNames.contains(INDEX)) db.createObjectStore(INDEX, { keyPath: "k" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

export async function idbGet(key: string): Promise<StoredEntry | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).get(key);
      req.onsuccess = () => resolve((req.result as StoredEntry | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbPutMany(entries: StoredEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction([ENTRIES, INDEX], "readwrite");
    const e = tx.objectStore(ENTRIES);
    const ix = tx.objectStore(INDEX);
    for (const entry of entries) {
      e.put(entry);
      ix.put({ k: entry.k, size: entry.size, at: entry.at } satisfies IndexRow);
    }
    await done(tx);
  } catch {
    /* quota or a closed database: the memory copy still serves */
  }
}

export async function idbIndex(): Promise<IndexRow[]> {
  const db = await open();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const req = db.transaction(INDEX, "readonly").objectStore(INDEX).getAll();
      req.onsuccess = () => resolve((req.result as IndexRow[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function idbDelete(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction([ENTRIES, INDEX], "readwrite");
    for (const k of keys) {
      tx.objectStore(ENTRIES).delete(k);
      tx.objectStore(INDEX).delete(k);
    }
    await done(tx);
  } catch {
    /* ignore */
  }
}

export async function idbClear(): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction([ENTRIES, INDEX], "readwrite");
    tx.objectStore(ENTRIES).clear();
    tx.objectStore(INDEX).clear();
    await done(tx);
  } catch {
    /* ignore */
  }
}
