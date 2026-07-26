/**
 * Walkability and reachability, derived from the heightfield.
 *
 * Two questions matter for a map to be playable at all: can a unit stand here,
 * and can it get from one spawn to another. Both are answered on the same
 * 16 m grid the elevation lives on — the simulation still moves units at
 * continuous float positions (ADR 0008), this raster only classifies terrain.
 *
 * Connectivity uses 4-neighbourhood on purpose. 8-connectivity would report two
 * regions touching at a single diagonal corner as connected, and a unit with any
 * physical width cannot pass through a corner.
 */

import type { Heightfield } from "./field";
import { MAX_WALK_SLOPE } from "./params";

export interface NavField {
  /** 1 where a unit can stand. */
  walkable: Uint8Array;
  /** Connected-region index per cell, -1 where not walkable. */
  region: Int32Array;
  /** Cell count per region, indexed by region id. */
  regionSizes: number[];
  /** Region id with the most cells, or -1 if the map has no walkable land. */
  largestRegion: number;
  /** Fraction of the whole map that is walkable — a quick map-health readout. */
  walkableFraction: number;
}

export interface NavOpts {
  /** Slope above which terrain is impassable. Defaults to `MAX_WALK_SLOPE`. */
  maxSlope?: number;
}

/**
 * Classify walkable ground and label connected regions.
 *
 * `isWater` covers sea, lakes and river channels; all three block movement in
 * Phase 1. Fords and bridges are a gameplay feature and will subtract from this
 * mask later rather than change how it is built.
 */
export function buildNavField(
  field: Heightfield,
  slope: Float32Array,
  isWater: Uint8Array,
  opts: NavOpts = {},
): NavField {
  const { size, data } = field;
  const n = size * size;
  const maxSlope = opts.maxSlope ?? MAX_WALK_SLOPE;

  const walkable = new Uint8Array(n);
  let walkableCount = 0;
  for (let k = 0; k < n; k++) {
    if (data[k]! > 0 && isWater[k] !== 1 && slope[k]! <= maxSlope) {
      walkable[k] = 1;
      walkableCount++;
    }
  }

  const region = new Int32Array(n).fill(-1);
  const regionSizes: number[] = [];
  const queue = new Int32Array(walkableCount > 0 ? walkableCount : 1);

  for (let start = 0; start < n; start++) {
    if (walkable[start] !== 1 || region[start]! >= 0) continue;
    const id = regionSizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    region[start] = id;
    let count = 0;

    while (head < tail) {
      const c = queue[head++]!;
      count++;
      const ci = c % size;
      const cj = (c - ci) / size;
      // 4-neighbourhood, unrolled with explicit bounds checks.
      if (ci > 0) {
        const nk = c - 1;
        if (walkable[nk] === 1 && region[nk]! < 0) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (ci < size - 1) {
        const nk = c + 1;
        if (walkable[nk] === 1 && region[nk]! < 0) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (cj > 0) {
        const nk = c - size;
        if (walkable[nk] === 1 && region[nk]! < 0) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (cj < size - 1) {
        const nk = c + size;
        if (walkable[nk] === 1 && region[nk]! < 0) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
    }
    regionSizes.push(count);
  }

  let largestRegion = -1;
  let largest = 0;
  for (let r = 0; r < regionSizes.length; r++) {
    if (regionSizes[r]! > largest) {
      largest = regionSizes[r]!;
      largestRegion = r;
    }
  }

  return {
    walkable,
    region,
    regionSizes,
    largestRegion,
    walkableFraction: n > 0 ? walkableCount / n : 0,
  };
}
