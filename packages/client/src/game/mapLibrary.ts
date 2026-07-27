/**
 * The maps this browser can host: hash, name and raster size.
 *
 * A thin index over `bakeStore`, which is keyed by hash and knows nothing about names. Kept separate
 * because the two answer different questions — "do I have these bytes" is content-addressed and never
 * stale, while "what did the author call this map" is metadata that has no business being part of the
 * identity. Putting the name inside the bake would change its hash, so two identical maps under two
 * names would transfer twice.
 *
 * Entries here can outlive their bytes: the bake cache evicts least-recently-used, and an entry whose
 * bytes are gone simply cannot be hosted until it is baked again. `listHostableMaps` checks.
 */

import { hasBake } from "./bakeStore";

const KEY = "blico-map-library";
const MAX_ENTRIES = 64;

export interface LibraryMap {
  bakeHash: string;
  name: string;
  /** Heightfield vertices per axis, so a `MapRef` can be built without decoding. */
  size: number;
  bytes: number;
  savedAt: number;
}

function isLibraryMap(value: unknown): value is LibraryMap {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<LibraryMap>;
  return (
    typeof entry.bakeHash === "string" &&
    /^[0-9a-f]{64}$/.test(entry.bakeHash) &&
    typeof entry.name === "string" &&
    typeof entry.size === "number" &&
    typeof entry.bytes === "number" &&
    typeof entry.savedAt === "number"
  );
}

export function listMaps(): LibraryMap[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isLibraryMap).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

/** Only the maps whose bytes are actually still cached. */
export async function listHostableMaps(): Promise<LibraryMap[]> {
  const all = listMaps();
  const present = await Promise.all(all.map((entry) => hasBake(entry.bakeHash)));
  return all.filter((_, index) => present[index]!);
}

export function rememberMap(entry: Omit<LibraryMap, "savedAt">): void {
  try {
    const existing = listMaps().filter((map) => map.bakeHash !== entry.bakeHash);
    const next = [{ ...entry, savedAt: Date.now() }, ...existing].slice(0, MAX_ENTRIES);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked. The map is still playable this session; it just will not be listed later.
  }
}
