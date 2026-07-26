/**
 * Sparse hand-painted overrides on top of the derived terrain.
 *
 * The rule for the whole project is "derived by default, delta where painted"
 * (ADR 0006). The generator produces elevation, biomes and densities from the
 * recipe; wherever the author has used a brush, a delta wins. Only TOUCHED
 * chunks are stored, so a map with three sculpted hills costs a few kilobytes,
 * not a full raster.
 *
 * Chunking here is a STORAGE concern and is independent of the renderer's mesh
 * chunks: override chunks are non-overlapping blocks of `OVERRIDE_CHUNK`
 * vertices, so a vertex belongs to exactly one chunk (render chunks deliberately
 * share edge vertices, which would make ownership ambiguous).
 */

import type { BiomeId } from "./biome";
import type { BiomeField } from "./biome";
import type { Heightfield } from "./field";

/** Vertices per axis in one override chunk. */
export const OVERRIDE_CHUNK = 32;

/** Metres per quantization step of a stored height delta. */
export const HEIGHT_DELTA_STEP = 0.25;

/** Largest delta representable in int16 at the step above, in metres. */
export const MAX_HEIGHT_DELTA = 32767 * HEIGHT_DELTA_STEP;

export interface OverrideChunk {
  cx: number;
  cy: number;
  /** Quantized height delta in `HEIGHT_DELTA_STEP` units. 0 = unchanged. */
  height: Int16Array | null;
  /** 0 = derived, otherwise `biomeId + 1`. */
  biome: Uint8Array | null;
  /** 0 = derived, otherwise `density + 1` (density is 0..255, hence Uint16). */
  treeDensity: Uint16Array | null;
  rockDensity: Uint16Array | null;
  grassDensity: Uint16Array | null;
}

export interface Overrides {
  /** Heightfield vertex count per axis this override set was built for. */
  size: number;
  chunksPerAxis: number;
  chunks: Map<number, OverrideChunk>;
}

export function overrideChunksPerAxis(size: number): number {
  return Math.ceil(size / OVERRIDE_CHUNK);
}

export function createOverrides(size: number): Overrides {
  return { size, chunksPerAxis: overrideChunksPerAxis(size), chunks: new Map() };
}

export function isOverridesEmpty(o: Overrides): boolean {
  return o.chunks.size === 0;
}

const CELLS = OVERRIDE_CHUNK * OVERRIDE_CHUNK;

function chunkKey(o: Overrides, cx: number, cy: number): number {
  return cy * o.chunksPerAxis + cx;
}

function ensureChunk(o: Overrides, cx: number, cy: number): OverrideChunk {
  const key = chunkKey(o, cx, cy);
  let c = o.chunks.get(key);
  if (!c) {
    c = {
      cx,
      cy,
      height: null,
      biome: null,
      treeDensity: null,
      rockDensity: null,
      grassDensity: null,
    };
    o.chunks.set(key, c);
  }
  return c;
}

function chunkAt(o: Overrides, i: number, j: number): OverrideChunk | undefined {
  const cx = (i / OVERRIDE_CHUNK) | 0;
  const cy = (j / OVERRIDE_CHUNK) | 0;
  return o.chunks.get(chunkKey(o, cx, cy));
}

function localIndex(i: number, j: number): number {
  return (j % OVERRIDE_CHUNK) * OVERRIDE_CHUNK + (i % OVERRIDE_CHUNK);
}

/* ------------------------------------------------------------------- accessors */

/** Height delta in METRES at a vertex, 0 where nothing is painted. */
export function getHeightDelta(o: Overrides, i: number, j: number): number {
  const c = chunkAt(o, i, j);
  if (!c || !c.height) return 0;
  return c.height[localIndex(i, j)]! * HEIGHT_DELTA_STEP;
}

/**
 * Add `delta` metres at a vertex, accumulating with whatever is already there.
 * Quantization happens on the STORED total, not on each increment, so repeated
 * brush passes cannot drift.
 */
export function addHeightDelta(o: Overrides, i: number, j: number, delta: number): void {
  if (delta === 0) return;
  if (i < 0 || j < 0 || i >= o.size || j >= o.size) return;
  const c = ensureChunk(o, (i / OVERRIDE_CHUNK) | 0, (j / OVERRIDE_CHUNK) | 0);
  if (!c.height) c.height = new Int16Array(CELLS);
  const li = localIndex(i, j);
  const current = c.height[li]! * HEIGHT_DELTA_STEP;
  const next = current + delta;
  const clamped = next < -MAX_HEIGHT_DELTA ? -MAX_HEIGHT_DELTA : next > MAX_HEIGHT_DELTA ? MAX_HEIGHT_DELTA : next;
  c.height[li] = Math.round(clamped / HEIGHT_DELTA_STEP);
}

/** Set the absolute height delta at a vertex (used by smooth/flatten brushes). */
export function setHeightDelta(o: Overrides, i: number, j: number, delta: number): void {
  if (i < 0 || j < 0 || i >= o.size || j >= o.size) return;
  const c = ensureChunk(o, (i / OVERRIDE_CHUNK) | 0, (j / OVERRIDE_CHUNK) | 0);
  if (!c.height) c.height = new Int16Array(CELLS);
  const clamped =
    delta < -MAX_HEIGHT_DELTA ? -MAX_HEIGHT_DELTA : delta > MAX_HEIGHT_DELTA ? MAX_HEIGHT_DELTA : delta;
  c.height[localIndex(i, j)] = Math.round(clamped / HEIGHT_DELTA_STEP);
}

/** Painted biome at a vertex, or -1 when the derived value should win. */
export function getBiomeOverride(o: Overrides, i: number, j: number): number {
  const c = chunkAt(o, i, j);
  if (!c || !c.biome) return -1;
  const v = c.biome[localIndex(i, j)]!;
  return v === 0 ? -1 : v - 1;
}

export function setBiomeOverride(o: Overrides, i: number, j: number, biome: BiomeId | null): void {
  if (i < 0 || j < 0 || i >= o.size || j >= o.size) return;
  const c = ensureChunk(o, (i / OVERRIDE_CHUNK) | 0, (j / OVERRIDE_CHUNK) | 0);
  if (!c.biome) {
    if (biome === null) return; // clearing an unpainted cell is a no-op
    c.biome = new Uint8Array(CELLS);
  }
  c.biome[localIndex(i, j)] = biome === null ? 0 : biome + 1;
}

export type DensityKind = "treeDensity" | "rockDensity" | "grassDensity";

/** Painted density (0..255) at a vertex, or -1 when the derived value wins. */
export function getDensityOverride(
  o: Overrides,
  kind: DensityKind,
  i: number,
  j: number,
): number {
  const c = chunkAt(o, i, j);
  if (!c) return -1;
  const arr = c[kind];
  if (!arr) return -1;
  const v = arr[localIndex(i, j)]!;
  return v === 0 ? -1 : v - 1;
}

export function setDensityOverride(
  o: Overrides,
  kind: DensityKind,
  i: number,
  j: number,
  density: number | null,
): void {
  if (i < 0 || j < 0 || i >= o.size || j >= o.size) return;
  const c = ensureChunk(o, (i / OVERRIDE_CHUNK) | 0, (j / OVERRIDE_CHUNK) | 0);
  if (!c[kind]) {
    if (density === null) return;
    c[kind] = new Uint16Array(CELLS);
  }
  const arr = c[kind]!;
  if (density === null) {
    arr[localIndex(i, j)] = 0;
    return;
  }
  const d = density < 0 ? 0 : density > 255 ? 255 : Math.round(density);
  arr[localIndex(i, j)] = d + 1;
}

/* ---------------------------------------------------------------------- apply */

/**
 * Add every stored height delta into the field, in place. Called once after
 * generation and again after any sculpting stroke, BEFORE hydrology — so a
 * sculpted valley actually reroutes the rivers.
 */
export function applyHeightOverrides(field: Heightfield, o: Overrides): void {
  const { size, data } = field;
  for (const c of o.chunks.values()) {
    if (!c.height) continue;
    const baseI = c.cx * OVERRIDE_CHUNK;
    const baseJ = c.cy * OVERRIDE_CHUNK;
    for (let lj = 0; lj < OVERRIDE_CHUNK; lj++) {
      const j = baseJ + lj;
      if (j >= size) break;
      for (let li = 0; li < OVERRIDE_CHUNK; li++) {
        const q = c.height[lj * OVERRIDE_CHUNK + li]!;
        if (q === 0) continue;
        const i = baseI + li;
        if (i >= size) continue;
        data[j * size + i]! += q * HEIGHT_DELTA_STEP;
      }
    }
  }
}

/**
 * Patch biome and density overrides into a freshly derived biome field, in place.
 * Water is never overwritten by a painted biome — the sea level decides what is
 * water, and letting a brush paint forest onto a lake would desync the biome map
 * from the water map.
 */
export function applyBiomeOverrides(bf: BiomeField, o: Overrides, size: number): void {
  for (const c of o.chunks.values()) {
    const baseI = c.cx * OVERRIDE_CHUNK;
    const baseJ = c.cy * OVERRIDE_CHUNK;
    for (let lj = 0; lj < OVERRIDE_CHUNK; lj++) {
      const j = baseJ + lj;
      if (j >= size) break;
      for (let li = 0; li < OVERRIDE_CHUNK; li++) {
        const i = baseI + li;
        if (i >= size) continue;
        const li2 = lj * OVERRIDE_CHUNK + li;
        const k = j * size + i;
        if (bf.biome[k] === 0) continue; // water stays water

        if (c.biome) {
          const b = c.biome[li2]!;
          if (b !== 0) bf.biome[k] = b - 1;
        }
        if (c.treeDensity) {
          const v = c.treeDensity[li2]!;
          if (v !== 0) bf.treeDensity[k] = v - 1;
        }
        if (c.rockDensity) {
          const v = c.rockDensity[li2]!;
          if (v !== 0) bf.rockDensity[k] = v - 1;
        }
        if (c.grassDensity) {
          const v = c.grassDensity[li2]!;
          if (v !== 0) bf.grassDensity[k] = v - 1;
        }
      }
    }
  }
}

/* ------------------------------------------------------------- stroke recording */

type ChunkSnapshot = { key: number; chunk: OverrideChunk | null };

/**
 * Copy-on-first-write recorder for one brush stroke.
 *
 * The editor wraps a drag in a recorder; the recorder snapshots each chunk the
 * moment the stroke is about to touch it. Undo therefore costs the size of the
 * chunks actually painted, not the size of the whole override set — which is
 * what makes undo affordable on a 1025² map.
 */
export class StrokeRecorder {
  private before = new Map<number, OverrideChunk | null>();

  constructor(private readonly o: Overrides) {}

  /** Call before modifying the chunk that contains vertex (i, j). */
  touch(i: number, j: number): void {
    const cx = (i / OVERRIDE_CHUNK) | 0;
    const cy = (j / OVERRIDE_CHUNK) | 0;
    const key = cy * this.o.chunksPerAxis + cx;
    if (this.before.has(key)) return;
    const existing = this.o.chunks.get(key);
    this.before.set(key, existing ? cloneChunk(existing) : null);
  }

  get touchedCount(): number {
    return this.before.size;
  }

  /** Freeze the recording into an undo entry. */
  commit(): ChunkSnapshot[] {
    const out: ChunkSnapshot[] = [];
    for (const [key, chunk] of this.before) out.push({ key, chunk });
    return out;
  }
}

/** Restore a stroke snapshot, returning the snapshot of the state it replaced. */
export function restoreSnapshot(o: Overrides, snapshot: ChunkSnapshot[]): ChunkSnapshot[] {
  const inverse: ChunkSnapshot[] = [];
  for (const entry of snapshot) {
    const current = o.chunks.get(entry.key);
    inverse.push({ key: entry.key, chunk: current ? cloneChunk(current) : null });
    if (entry.chunk === null) o.chunks.delete(entry.key);
    else o.chunks.set(entry.key, cloneChunk(entry.chunk));
  }
  return inverse;
}

export type { ChunkSnapshot };

function cloneChunk(c: OverrideChunk): OverrideChunk {
  return {
    cx: c.cx,
    cy: c.cy,
    height: c.height ? new Int16Array(c.height) : null,
    biome: c.biome ? new Uint8Array(c.biome) : null,
    treeDensity: c.treeDensity ? new Uint16Array(c.treeDensity) : null,
    rockDensity: c.rockDensity ? new Uint16Array(c.rockDensity) : null,
    grassDensity: c.grassDensity ? new Uint16Array(c.grassDensity) : null,
  };
}

export function cloneOverrides(o: Overrides): Overrides {
  const chunks = new Map<number, OverrideChunk>();
  for (const [key, c] of o.chunks) chunks.set(key, cloneChunk(c));
  return { size: o.size, chunksPerAxis: o.chunksPerAxis, chunks };
}

/**
 * Drop chunks whose every array is all-zero. Brushing back and forth leaves
 * neutral chunks behind; pruning them keeps the saved recipe honest about what
 * was actually changed (and keeps the bake hash stable across a no-op edit).
 */
export function pruneOverrides(o: Overrides): void {
  for (const [key, c] of [...o.chunks]) {
    if (c.height && allZero(c.height)) c.height = null;
    if (c.biome && allZero(c.biome)) c.biome = null;
    if (c.treeDensity && allZero(c.treeDensity)) c.treeDensity = null;
    if (c.rockDensity && allZero(c.rockDensity)) c.rockDensity = null;
    if (c.grassDensity && allZero(c.grassDensity)) c.grassDensity = null;
    if (!c.height && !c.biome && !c.treeDensity && !c.rockDensity && !c.grassDensity) {
      o.chunks.delete(key);
    }
  }
}

function allZero(a: Int16Array | Uint8Array | Uint16Array): boolean {
  for (let k = 0; k < a.length; k++) if (a[k] !== 0) return false;
  return true;
}

/* ------------------------------------------------------------- serialization */

/** Chunks in a stable order — required for a reproducible bake hash. */
export function sortedChunks(o: Overrides): OverrideChunk[] {
  return [...o.chunks.values()].sort((a, b) =>
    a.cy !== b.cy ? a.cy - b.cy : a.cx - b.cx,
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  // Chunked so a large array cannot blow the argument limit of String.fromCharCode.
  const step = 0x8000;
  for (let k = 0; k < bytes.length; k += step) {
    s += String.fromCharCode(...bytes.subarray(k, k + step));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k);
  return out;
}

/** JSON-safe form of one chunk. Arrays are base64 of their raw little-endian bytes. */
export interface SerializedChunk {
  cx: number;
  cy: number;
  height?: string;
  biome?: string;
  tree?: string;
  rock?: string;
  grass?: string;
}

export function serializeOverrides(o: Overrides): SerializedChunk[] {
  const out: SerializedChunk[] = [];
  for (const c of sortedChunks(o)) {
    const s: SerializedChunk = { cx: c.cx, cy: c.cy };
    if (c.height) s.height = bytesToBase64(new Uint8Array(c.height.buffer.slice(0)));
    if (c.biome) s.biome = bytesToBase64(new Uint8Array(c.biome));
    if (c.treeDensity) s.tree = bytesToBase64(new Uint8Array(c.treeDensity.buffer.slice(0)));
    if (c.rockDensity) s.rock = bytesToBase64(new Uint8Array(c.rockDensity.buffer.slice(0)));
    if (c.grassDensity) s.grass = bytesToBase64(new Uint8Array(c.grassDensity.buffer.slice(0)));
    out.push(s);
  }
  return out;
}

export function deserializeOverrides(size: number, list: SerializedChunk[]): Overrides {
  const o = createOverrides(size);
  for (const s of list) {
    const c = ensureChunk(o, s.cx, s.cy);
    if (s.height) c.height = new Int16Array(base64ToBytes(s.height).buffer);
    if (s.biome) c.biome = base64ToBytes(s.biome);
    if (s.tree) c.treeDensity = new Uint16Array(base64ToBytes(s.tree).buffer);
    if (s.rock) c.rockDensity = new Uint16Array(base64ToBytes(s.rock).buffer);
    if (s.grass) c.grassDensity = new Uint16Array(base64ToBytes(s.grass).buffer);
  }
  return o;
}
