/**
 * Analytic ray/terrain intersection by marching the heightfield.
 *
 * The editor needs this for every brush: casting against the y = 0 plane (which
 * is what the predecessor did, because y = 0 was its only ground) lands the
 * cursor sideways of the pointer as soon as the terrain rises. Marching the
 * raster instead is exact, costs nothing but bilinear samples, and — unlike
 * raycasting the rendered meshes — works for chunks that have not been built yet
 * and cannot drift from the simulation's idea of where the ground is.
 *
 * Also the natural primitive for line-of-sight later.
 *
 * Pure, and restricted to `+ - * /` and `Math.sqrt`.
 */

import { extentOf, sampleHeight, type Heightfield } from "./field";

export interface TerrainHit {
  x: number;
  y: number;
  z: number;
  /** Distance along the ray from its origin, in metres. */
  distance: number;
}

export interface RaycastOpts {
  /** Give up beyond this distance. Defaults to twice the map diagonal. */
  maxDistance?: number;
  /**
   * March step as a fraction of the cell size. Smaller is more likely to catch a
   * thin ridge at a grazing angle, at linear cost. 0.5 misses nothing visible at
   * 16 m cells.
   */
  stepFraction?: number;
  /** Binary-refinement iterations once a crossing is bracketed. */
  refineSteps?: number;
}

const DEFAULTS = { stepFraction: 0.5, refineSteps: 18 } as const;

/**
 * Clip the ray to the field's XZ footprint, returning the parameter interval
 * `[tMin, tMax]` inside it, or null when the ray misses the footprint entirely.
 * A standard slab test; the axis-parallel cases are the ones worth being careful
 * about, since a top-down camera produces exactly those.
 */
function clipToFootprint(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  extent: number,
  tMax: number,
): { tMin: number; tMax: number } | null {
  let lo = 0;
  let hi = tMax;

  const slab = (o: number, d: number): boolean => {
    if (d === 0) return o >= 0 && o <= extent; // parallel: inside or never
    const t1 = (0 - o) / d;
    const t2 = (extent - o) / d;
    const near = t1 < t2 ? t1 : t2;
    const far = t1 < t2 ? t2 : t1;
    if (near > lo) lo = near;
    if (far < hi) hi = far;
    return lo <= hi;
  };

  if (!slab(ox, dx)) return null;
  if (!slab(oz, dz)) return null;
  return { tMin: lo, tMax: hi };
}

/**
 * First intersection of the ray with the terrain surface, or null.
 *
 * The direction need not be normalized. A ray that starts underground reports its
 * own origin, which is what a caller dragging a brush through a hillside wants.
 */
export function raycastTerrain(
  field: Heightfield,
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  opts: RaycastOpts = {},
): TerrainHit | null {
  const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
  if (len === 0) return null;
  const dx = dirX / len;
  const dy = dirY / len;
  const dz = dirZ / len;

  const extent = extentOf(field);
  const maxDistance = opts.maxDistance ?? extent * 2.9; // > the 3-D diagonal
  const clipped = clipToFootprint(originX, originZ, dx, dz, extent, maxDistance);
  if (!clipped) return null;

  const step = field.cellSize * (opts.stepFraction ?? DEFAULTS.stepFraction);
  const refineSteps = opts.refineSteps ?? DEFAULTS.refineSteps;

  /** Ray height minus terrain height at parameter `t`. Negative means below ground. */
  const gap = (t: number): number => {
    const x = originX + dx * t;
    const y = originY + dy * t;
    const z = originZ + dz * t;
    return y - sampleHeight(field, x, z);
  };

  let tPrev = clipped.tMin;
  let gapPrev = gap(tPrev);
  if (gapPrev <= 0) {
    // Already at or under the surface where the ray enters the map.
    return {
      x: originX + dx * tPrev,
      y: originY + dy * tPrev,
      z: originZ + dz * tPrev,
      distance: tPrev,
    };
  }

  for (let t = tPrev + step; ; t += step) {
    const clampedT = t > clipped.tMax ? clipped.tMax : t;
    const g = gap(clampedT);
    if (g <= 0) {
      // Bracketed between tPrev (above) and clampedT (below): bisect.
      let lo = tPrev;
      let hi = clampedT;
      for (let i = 0; i < refineSteps; i++) {
        const mid = (lo + hi) / 2;
        if (gap(mid) > 0) lo = mid;
        else hi = mid;
      }
      return {
        x: originX + dx * hi,
        y: originY + dy * hi,
        z: originZ + dz * hi,
        distance: hi,
      };
    }
    if (clampedT >= clipped.tMax) return null;
    tPrev = clampedT;
    gapPrev = g;
  }
}

/**
 * Where the ray crosses the water plane (y = 0), or null if it never does.
 *
 * Sea level is always y = 0 (ADR 0009), so this is the ocean-surface pick — used
 * for placing the camera target and for pointing at open water, where there is no
 * terrain surface above the waterline to hit.
 */
export function raycastSeaLevel(
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
): { x: number; z: number; distance: number } | null {
  if (dirY === 0) return null;
  const t = -originY / dirY;
  if (t < 0) return null;
  return { x: originX + dirX * t, z: originZ + dirZ * t, distance: t };
}
