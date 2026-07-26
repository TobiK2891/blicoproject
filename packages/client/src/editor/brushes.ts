import {
  OVERRIDE_CHUNK,
  StrokeRecorder,
  addHeightDelta,
  getHeightDelta,
  sampleHeight,
  setBiomeOverride,
  setDensityOverride,
  setHeightDelta,
  type BiomeId,
  type DensityKind,
  type Heightfield,
  type Overrides,
} from "@blico/shared";

/**
 * Sculpting and painting brushes.
 *
 * Every brush writes to BOTH the override layer and the live heightfield. The
 * override layer is the persisted truth and what the worker re-derives from; the
 * live field is what the renderer and the picker read, so updating it in the same
 * call is what makes the cursor respond immediately instead of waiting a round trip
 * for hydrology and biomes to be recomputed (ADR 0006).
 */

export type HeightBrushMode = "raise" | "lower" | "smooth" | "flatten";
export const HEIGHT_BRUSH_MODES: HeightBrushMode[] = ["raise", "lower", "smooth", "flatten"];

/** Vertex rectangle a stroke touched, for invalidating chunks. */
export interface DirtyRect {
  minI: number;
  minJ: number;
  maxI: number;
  maxJ: number;
}

const EMPTY_RECT: DirtyRect = { minI: 0, minJ: 0, maxI: -1, maxJ: -1 };

export function isEmptyRect(r: DirtyRect): boolean {
  return r.maxI < r.minI || r.maxJ < r.minJ;
}

export function unionRect(a: DirtyRect, b: DirtyRect): DirtyRect {
  if (isEmptyRect(a)) return b;
  if (isEmptyRect(b)) return a;
  return {
    minI: Math.min(a.minI, b.minI),
    minJ: Math.min(a.minJ, b.minJ),
    maxI: Math.max(a.maxI, b.maxI),
    maxJ: Math.max(a.maxJ, b.maxJ),
  };
}

/** Smooth radial falloff: 1 at the centre, 0 at the rim. */
function falloff(distanceSquared: number, radiusSquared: number): number {
  if (distanceSquared >= radiusSquared) return 0;
  const t = 1 - Math.sqrt(distanceSquared / radiusSquared);
  return t * t * (3 - 2 * t);
}

/** Vertex index range a world-space disc covers, clamped to the field. */
function vertexRange(field: Heightfield, x: number, z: number, radius: number): DirtyRect {
  const { cellSize, size } = field;
  const max = size - 1;
  const lo = (v: number) => Math.max(0, Math.floor((v - radius) / cellSize));
  const hi = (v: number) => Math.min(max, Math.ceil((v + radius) / cellSize));
  return { minI: lo(x), minJ: lo(z), maxI: hi(x), maxJ: hi(z) };
}

/** Mean height over a small neighbourhood, used by the smooth brush. */
function neighbourhoodMean(field: Heightfield, i: number, j: number, reach: number): number {
  const { size, data } = field;
  let sum = 0;
  let count = 0;
  const i0 = Math.max(0, i - reach);
  const i1 = Math.min(size - 1, i + reach);
  const j0 = Math.max(0, j - reach);
  const j1 = Math.min(size - 1, j + reach);
  for (let jj = j0; jj <= j1; jj++) {
    for (let ii = i0; ii <= i1; ii++) {
      sum += data[jj * size + ii]!;
      count++;
    }
  }
  return count > 0 ? sum / count : data[j * size + i]!;
}

export interface HeightBrushOpts {
  mode: HeightBrushMode;
  /** World position of the stroke sample. */
  x: number;
  z: number;
  /** Brush radius in metres. */
  radius: number;
  /**
   * Metres per second at full falloff for raise/lower; a 0..1 blend rate for
   * smooth and flatten. Scaled by `dt` so the result is frame-rate independent.
   */
  strength: number;
  /** Seconds since the previous sample of this stroke. */
  dt: number;
}

/**
 * Apply one sample of a height stroke.
 *
 * `flatten` levels toward the height at the point the stroke STARTED, not the
 * current sample — otherwise dragging across a slope chases its own tail and
 * produces a ramp instead of a plateau. The caller passes that anchor in.
 *
 * `base` is the pre-override (eroded) elevation. Passing it in is what keeps the
 * live field EXACT: the override layer quantizes the stored total to 0.25 m, so
 * accumulating un-quantized increments into the field would drift visibly over the
 * hundreds of samples a single drag produces. Recomputing `base + storedDelta`
 * instead cannot drift at all.
 */
export function applyHeightBrush(
  field: Heightfield,
  base: Float32Array,
  overrides: Overrides,
  recorder: StrokeRecorder,
  opts: HeightBrushOpts,
  flattenAnchor: number,
): DirtyRect {
  const { size, cellSize, data } = field;
  const rect = vertexRange(field, opts.x, opts.z, opts.radius);
  if (isEmptyRect(rect)) return EMPTY_RECT;
  const r2 = opts.radius * opts.radius;
  // Smooth needs a neighbourhood at least a couple of cells wide to average over.
  const smoothReach = Math.max(1, Math.round(opts.radius / cellSize / 3));

  for (let j = rect.minJ; j <= rect.maxJ; j++) {
    const vz = j * cellSize;
    for (let i = rect.minI; i <= rect.maxI; i++) {
      const vx = i * cellSize;
      const dx = vx - opts.x;
      const dz = vz - opts.z;
      const w = falloff(dx * dx + dz * dz, r2);
      if (w <= 0) continue;

      const k = j * size + i;
      const current = data[k]!;
      let delta: number;
      switch (opts.mode) {
        case "raise":
          delta = opts.strength * opts.dt * w;
          break;
        case "lower":
          delta = -opts.strength * opts.dt * w;
          break;
        case "smooth": {
          const target = neighbourhoodMean(field, i, j, smoothReach);
          delta = (target - current) * Math.min(1, opts.strength * opts.dt) * w;
          break;
        }
        case "flatten":
          delta = (flattenAnchor - current) * Math.min(1, opts.strength * opts.dt) * w;
          break;
      }
      if (delta === 0) continue;

      recorder.touch(i, j);
      addHeightDelta(overrides, i, j, delta);
      // Read back what was actually STORED, so the field, the recipe and the bake
      // all agree exactly.
      data[k] = base[k]! + getHeightDelta(overrides, i, j);
    }
  }
  return rect;
}

/**
 * Recover the pre-override elevation from a finished analysis.
 *
 * The worker owns the eroded base and does not ship it. Since the field it does
 * ship is `base + overrides`, subtracting the stored deltas reconstructs the base
 * exactly, in one pass and with no extra transfer.
 */
export function recoverBase(field: Heightfield, overrides: Overrides): Float32Array {
  const { size, data } = field;
  const base = new Float32Array(data);
  for (const chunk of overrides.chunks.values()) {
    if (!chunk.height) continue;
    const baseI = chunk.cx * OVERRIDE_CHUNK;
    const baseJ = chunk.cy * OVERRIDE_CHUNK;
    for (let lj = 0; lj < OVERRIDE_CHUNK; lj++) {
      const j = baseJ + lj;
      if (j >= size) break;
      for (let li = 0; li < OVERRIDE_CHUNK; li++) {
        const i = baseI + li;
        if (i >= size) continue;
        base[j * size + i] = data[j * size + i]! - getHeightDelta(overrides, i, j);
      }
    }
  }
  return base;
}

export interface BiomeBrushOpts {
  x: number;
  z: number;
  radius: number;
  /** Biome to paint, or null to clear the override back to the derived value. */
  biome: BiomeId | null;
}

/**
 * Paint a biome. Water is never painted: the waterline decides what is water, and
 * a brush disagreeing with it would desync the biome map from the water map.
 */
export function applyBiomeBrush(
  field: Heightfield,
  overrides: Overrides,
  recorder: StrokeRecorder,
  opts: BiomeBrushOpts,
): DirtyRect {
  const { size, cellSize, data } = field;
  const rect = vertexRange(field, opts.x, opts.z, opts.radius);
  if (isEmptyRect(rect)) return EMPTY_RECT;
  const r2 = opts.radius * opts.radius;

  for (let j = rect.minJ; j <= rect.maxJ; j++) {
    for (let i = rect.minI; i <= rect.maxI; i++) {
      const dx = i * cellSize - opts.x;
      const dz = j * cellSize - opts.z;
      if (dx * dx + dz * dz >= r2) continue;
      if (data[j * size + i]! <= 0) continue; // never paint over water
      recorder.touch(i, j);
      setBiomeOverride(overrides, i, j, opts.biome);
    }
  }
  return rect;
}

export interface DensityBrushOpts {
  x: number;
  z: number;
  radius: number;
  kind: DensityKind;
  /** Target density 0..255, or null to clear back to the derived value. */
  density: number | null;
  /** 0..1 blend toward the target per sample; 1 sets it outright. */
  strength: number;
}

/**
 * Paint scatter density. A density of 0 is a real value — a deliberately cleared
 * glade — which is why the override layer distinguishes it from "not painted".
 */
export function applyDensityBrush(
  field: Heightfield,
  overrides: Overrides,
  recorder: StrokeRecorder,
  opts: DensityBrushOpts,
  derived: Uint8Array,
): DirtyRect {
  const { size, cellSize, data } = field;
  const rect = vertexRange(field, opts.x, opts.z, opts.radius);
  if (isEmptyRect(rect)) return EMPTY_RECT;
  const r2 = opts.radius * opts.radius;

  for (let j = rect.minJ; j <= rect.maxJ; j++) {
    for (let i = rect.minI; i <= rect.maxI; i++) {
      const dx = i * cellSize - opts.x;
      const dz = j * cellSize - opts.z;
      const w = falloff(dx * dx + dz * dz, r2);
      if (w <= 0) continue;
      const k = j * size + i;
      if (data[k]! <= 0) continue;
      recorder.touch(i, j);
      if (opts.density === null) {
        setDensityOverride(overrides, opts.kind, i, j, null);
        continue;
      }
      const from = derived[k]!;
      const next = from + (opts.density - from) * Math.min(1, opts.strength) * w;
      setDensityOverride(overrides, opts.kind, i, j, Math.round(next));
    }
  }
  return rect;
}

/**
 * Biomes a brush may paint.
 *
 * Re-exported from `shared` rather than listed again here. This file used to keep
 * its own copy, and adding the desert biome silently left it out of the palette —
 * a duplicated list is a list that will drift.
 */
export { PAINTABLE_BIOMES as PAINTABLE } from "@blico/shared";

/** Re-export for callers that only import this module. */
export { StrokeRecorder, sampleHeight, setHeightDelta };
