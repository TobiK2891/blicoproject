/**
 * Deterministic vegetation and rock scatter.
 *
 * Instances are NEVER stored. A chunk's trees are a pure function of
 * `(seed, kind, chunkX, chunkY)` plus the density field, so the renderer builds
 * them lazily when a chunk comes into view and throws them away when it leaves.
 * That is what removes the predecessor's 5.44 MB of per-tree records from the
 * map format entirely.
 *
 * Placement is a jittered grid with density rejection plus a hard minimum
 * distance, checked against a small local hash grid. A plain jittered grid is
 * cheaper but lets neighbouring samples land almost on top of each other, which
 * reads as clumping; the minimum distance is what makes a forest look planted by
 * nature rather than by a random number generator.
 */

import { SALT_SCATTER, makeRng, streamSeed } from "./rng";

export type ScatterKind = "tree" | "rock";

/**
 * Stable index per kind — used to salt the RNG so kinds never correlate.
 *
 * Grass tufts were a third kind and were removed: at the few metres of spacing
 * that reads as ground cover they cost hundreds of thousands of instances for
 * detail only visible from a few metres away, and the biome colour already
 * carries the meadow.
 */
const KIND_INDEX: Record<ScatterKind, number> = { tree: 1, rock: 2 };

/** Base spacing in metres at full density, per kind. */
export const SCATTER_SPACING: Record<ScatterKind, number> = {
  tree: 13,
  rock: 22,
};

/** Scale jitter (± fraction) per kind. */
const SCALE_JITTER: Record<ScatterKind, number> = { tree: 0.22, rock: 0.3 };

export interface ScatterInstance {
  x: number;
  z: number;
  /** Index into the kind's model-variant list. */
  variant: number;
  /** Uniform scale multiplier around 1. */
  scale: number;
  /** Yaw in radians. */
  rotation: number;
}

export interface ScatterOpts {
  seed: number;
  kind: ScatterKind;
  /** Heightfield vertex count per axis. */
  size: number;
  /** Metres per heightfield cell. */
  cellSize: number;
  /** Per-vertex density bytes (0..255) for this kind. */
  density: Uint8Array;
  /** Number of model variants available. */
  variants: number;
  /** Chunk to fill, in chunk coordinates. */
  chunkX: number;
  chunkY: number;
  /** Heightfield cells per chunk edge. */
  chunkCells: number;
  /** Optional global multiplier on spacing; > 1 thins everything out (LOD). */
  spacingScale?: number;
}

const TAU = 6.283185307179586;

/** Bilinear density in 0..1 at a world position, edge-clamped. */
function sampleDensity(
  density: Uint8Array,
  size: number,
  cellSize: number,
  x: number,
  z: number,
): number {
  const gx = x / cellSize;
  const gz = z / cellSize;
  let i0 = Math.floor(gx);
  let j0 = Math.floor(gz);
  const tx = gx - i0;
  const tz = gz - j0;
  if (i0 < 0) i0 = 0;
  if (j0 < 0) j0 = 0;
  const i1 = i0 + 1 < size ? i0 + 1 : size - 1;
  const j1 = j0 + 1 < size ? j0 + 1 : size - 1;
  if (i0 > size - 1) i0 = size - 1;
  if (j0 > size - 1) j0 = size - 1;
  const d00 = density[j0 * size + i0]!;
  const d10 = density[j0 * size + i1]!;
  const d01 = density[j1 * size + i0]!;
  const d11 = density[j1 * size + i1]!;
  const a = d00 + (d10 - d00) * tx;
  const b = d01 + (d11 - d01) * tx;
  return (a + (b - a) * tz) / 255;
}

/**
 * Generate one chunk's instances.
 *
 * Returns an empty array quickly when the chunk has no density at all, which is
 * the common case over ocean and bare rock — the early-out keeps panning across
 * a mostly-water map cheap.
 */
export function scatterChunk(opts: ScatterOpts): ScatterInstance[] {
  const { seed, kind, size, cellSize, density, variants, chunkX, chunkY, chunkCells } = opts;
  if (variants <= 0) return [];

  const spacing = SCATTER_SPACING[kind] * (opts.spacingScale ?? 1);
  const chunkExtent = chunkCells * cellSize;
  const originX = chunkX * chunkExtent;
  const originZ = chunkY * chunkExtent;
  const worldMax = (size - 1) * cellSize;

  // Cheap reject: if no vertex in this chunk carries density, there is nothing
  // to place. Scanning the chunk's vertices is far cheaper than sampling every
  // candidate slot.
  let anyDensity = false;
  const vi0 = chunkX * chunkCells;
  const vj0 = chunkY * chunkCells;
  const vi1 = Math.min(vi0 + chunkCells, size - 1);
  const vj1 = Math.min(vj0 + chunkCells, size - 1);
  for (let j = vj0; j <= vj1 && !anyDensity; j++) {
    for (let i = vi0; i <= vi1; i++) {
      if (density[j * size + i]! > 0) {
        anyDensity = true;
        break;
      }
    }
  }
  if (!anyDensity) return [];

  const cols = Math.max(1, Math.ceil(chunkExtent / spacing));
  const rng = makeRng(
    streamSeed(seed, SALT_SCATTER, chunkY * 4096 + chunkX, KIND_INDEX[kind]),
  );

  // Local hash grid for the minimum-distance test. Cell size = minDist, so only
  // the 3×3 neighbourhood can possibly hold a conflicting point.
  const minDist = spacing * 0.62;
  const minDist2 = minDist * minDist;
  const gridCols = Math.max(1, Math.ceil(chunkExtent / minDist));
  const grid: number[][] = new Array(gridCols * gridCols);

  const out: ScatterInstance[] = [];
  const jitter = SCALE_JITTER[kind];

  for (let r = 0; r < cols; r++) {
    for (let c = 0; c < cols; c++) {
      // Draw every value unconditionally so the RNG stream stays aligned no
      // matter which candidates get rejected — that is what keeps the result
      // identical when only the density field changes.
      const jx = rng();
      const jz = rng();
      const accept = rng();
      const variantDraw = rng();
      const scaleDraw = rng();
      const rotDraw = rng();

      const x = originX + (c + jx) * spacing;
      const z = originZ + (r + jz) * spacing;
      if (x > worldMax || z > worldMax) continue;

      const d = sampleDensity(density, size, cellSize, x, z);
      if (d <= 0 || accept > d) continue;

      // Minimum-distance check against already accepted points.
      const gx = Math.min(gridCols - 1, Math.max(0, ((x - originX) / minDist) | 0));
      const gz = Math.min(gridCols - 1, Math.max(0, ((z - originZ) / minDist) | 0));
      let tooClose = false;
      for (let dz = -1; dz <= 1 && !tooClose; dz++) {
        const ny = gz + dz;
        if (ny < 0 || ny >= gridCols) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gridCols) continue;
          const bucket = grid[ny * gridCols + nx];
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const other = out[bucket[b]!]!;
            const ddx = other.x - x;
            const ddz = other.z - z;
            if (ddx * ddx + ddz * ddz < minDist2) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) break;
        }
      }
      if (tooClose) continue;

      const idx = out.length;
      out.push({
        x,
        z,
        variant: Math.min(variants - 1, Math.floor(variantDraw * variants)),
        scale: 1 - jitter + scaleDraw * jitter * 2,
        rotation: rotDraw * TAU,
      });
      const key = gz * gridCols + gx;
      const bucket = grid[key];
      if (bucket) bucket.push(idx);
      else grid[key] = [idx];
    }
  }

  return out;
}
