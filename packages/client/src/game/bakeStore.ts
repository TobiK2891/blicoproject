/**
 * Bakes cached in this browser, keyed by content hash.
 *
 * IndexedDB rather than `localStorage`: a bake is 130 KB to 2 MB of binary, and `localStorage` holds
 * strings with a ~5 MB total quota — base64 would inflate it by a third and one large map would fill
 * it.
 *
 * ## Content addressing makes the cache trivially correct
 *
 * The key IS the hash of the value, so an entry can never be stale — bytes under a given key either
 * hash to that key or are corrupt. There is no invalidation, no version field and no eviction policy
 * beyond a size cap: a rematch on the same map reads from here and transfers nothing.
 */

const DB_NAME = "blico-bakes";
const DB_VERSION = 1;
const STORE = "bakes";

/**
 * Soft cap on total cached bytes. Chosen as roughly ten large maps — enough that a group replaying a
 * pool of maps never re-downloads, small enough not to be rude about a user's disk.
 */
const MAX_CACHE_BYTES = 24 * 1024 * 1024;

interface Entry {
  hash: string;
  bytes: ArrayBuffer;
  /** Wall clock of the last read, for least-recently-used eviction. */
  usedAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "hash" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB: open failed"));
  });
}

function run<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB: request failed"));
  });
}

/**
 * Read a cached bake, or null.
 *
 * Every failure path returns null rather than throwing: a browser in private mode with IndexedDB
 * blocked must still be able to play, it just downloads the map every time.
 */
export async function getBake(hash: string): Promise<ArrayBuffer | null> {
  try {
    const db = await open();
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const entry = await run<Entry | undefined>(store.get(hash) as IDBRequest<Entry | undefined>);
      if (!entry) return null;
      // Touch for LRU. In the same transaction, so a concurrent eviction cannot drop it in between.
      store.put({ ...entry, usedAt: Date.now() });
      return entry.bytes;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function putBake(hash: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const db = await open();
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ hash, bytes, usedAt: Date.now() } satisfies Entry);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("indexedDB: write failed"));
      });
    } finally {
      db.close();
    }
    await evict();
  } catch {
    // Quota exceeded or storage blocked. The map is already in memory for this session.
  }
}

/** Drop least-recently-used entries until the cache is under the cap. */
async function evict(): Promise<void> {
  try {
    const db = await open();
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const all = await run<Entry[]>(store.getAll() as IDBRequest<Entry[]>);
      let total = all.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
      if (total <= MAX_CACHE_BYTES) return;
      all.sort((a, b) => a.usedAt - b.usedAt);
      for (const entry of all) {
        if (total <= MAX_CACHE_BYTES) break;
        store.delete(entry.hash);
        total -= entry.bytes.byteLength;
      }
    } finally {
      db.close();
    }
  } catch {
    // Nothing to do; the cap is a courtesy, not a correctness requirement.
  }
}

export async function hasBake(hash: string): Promise<boolean> {
  return (await getBake(hash)) !== null;
}
