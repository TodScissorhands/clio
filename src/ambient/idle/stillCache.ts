/**
 * Motion v1 idle screen: cache of finished still pictures, so a still shows within moments on
 * later starts. Keyed by style, theme, scene size, resolution, seed and an algorithm version.
 * Two levels: memory for the page session (shared by every mount), and IndexedDB as PNG for
 * later sessions. Stored data is read as unknown and validated; when IndexedDB is unavailable
 * or fails, the cache works from memory only and a miss simply means building again.
 */

/** Bump when the still algorithm or its parameters change: old pictures are then never used. */
export const STILL_VERSION = 1;
const DB_NAME = "clio-idle-stills";
const STORE = "stills";
/** Pictures kept (memory and disk), most recently used first. */
export const STILL_CACHE_ENTRIES = 8;
/** Larger blobs are not cached (or trusted when read). */
const MAX_BYTES = 64 * 1024 * 1024;

export interface StillKeyParts {
  style: string;
  theme: string;
  width: number;
  height: number;
  pixelsPerCss: number;
  seed: number;
}

export function stillKey(p: StillKeyParts): string {
  return `v${STILL_VERSION}:${p.style}:${p.theme}:${Math.round(p.width)}x${Math.round(p.height)}@${Math.round(p.pixelsPerCss * 1000) / 1000}:${p.seed >>> 0}`;
}

/** A stored record is valid only with the expected key and a non-empty PNG of sane size. */
export function validStoredStill(value: unknown, key: string): Blob | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const blob = record.blob;
  if (record.key !== key || typeof Blob === "undefined" || !(blob instanceof Blob)) return null;
  if (blob.type !== "image/png" || blob.size <= 0 || blob.size > MAX_BYTES) return null;
  return blob;
}

const memory = new Map<string, Blob>();

function remember(key: string, blob: Blob) {
  memory.delete(key);
  memory.set(key, blob);
  while (memory.size > STILL_CACHE_ENTRIES) memory.delete(memory.keys().next().value as string);
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const request = body(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** The cached picture for `key`, from memory or disk; null on a miss or any storage failure. */
export async function loadStill(key: string): Promise<{ blob: Blob; from: "memory" | "disk" } | null> {
  const hit = memory.get(key);
  if (hit) {
    remember(key, hit);
    return { blob: hit, from: "memory" };
  }
  const db = await openDb();
  if (!db) return null;
  const blob = validStoredStill(await run(db, "readonly", (s) => s.get(key)), key);
  if (!blob) return null;
  remember(key, blob);
  void run(db, "readwrite", (s) => s.put({ key, blob, at: Date.now() })); // most recently used
  return { blob, from: "disk" };
}

/** Stores a finished picture (memory at once, disk best effort), keeping the newest entries. */
export async function saveStill(key: string, blob: Blob): Promise<void> {
  if (blob.type !== "image/png" || blob.size <= 0 || blob.size > MAX_BYTES) return;
  remember(key, blob);
  const db = await openDb();
  if (!db) return;
  await run(db, "readwrite", (s) => s.put({ key, blob, at: Date.now() }));
  const all = await run(db, "readonly", (s) => s.getAll());
  if (!Array.isArray(all)) return;
  const stamped = all
    .map((r: unknown) => (typeof r === "object" && r !== null ? (r as Record<string, unknown>) : null))
    .filter((r): r is Record<string, unknown> => r !== null && typeof r.key === "string")
    .sort((a, b) => (typeof b.at === "number" ? b.at : 0) - (typeof a.at === "number" ? a.at : 0));
  for (const old of stamped.slice(STILL_CACHE_ENTRIES)) void run(db, "readwrite", (s) => s.delete(old.key as string));
}

/** Decodes a cached picture for drawing. */
export async function decodeStill(blob: Blob): Promise<CanvasImageSource | null> {
  try {
    if (typeof createImageBitmap === "function") return await createImageBitmap(blob);
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** Test hook: forget the in-memory pictures (disk is untouched). */
export function clearStillMemory() {
  memory.clear();
}
