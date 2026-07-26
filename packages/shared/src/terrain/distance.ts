/**
 * Distance fields over the heightfield raster.
 *
 * A two-pass chamfer transform with weights (1, √2): deterministic, linear, and
 * an order of magnitude cheaper than an exact Euclidean transform. It always
 * OVER-estimates, by up to about 8 % — worst around 22.5° off an axis, exact
 * along the axes and the diagonals.
 *
 * That is well within tolerance for the two things it drives: the moisture
 * falloff away from water, and the water shader's distance to shore (foam width,
 * depth colour and wave amplitude, all from one attribute). If a use ever needs
 * real accuracy, the (3, 4)/3 chamfer halves the error and 8SSEDT is exact.
 *
 * Pure, and restricted to `+ - * /` and comparisons.
 */

import type { Heightfield } from "./field";

/** Chamfer weight for a diagonal step. */
const DIAG = 1.4142135623730951;

const FAR = 1e9;

/**
 * Distance in CELLS from every cell to the nearest seed cell (`seeds[k] === 1`).
 * Returns `FAR` where no seed is reachable — i.e. when there are no seeds at all.
 */
export function chamferDistance(size: number, seeds: Uint8Array): Float32Array {
  const n = size * size;
  const dist = new Float32Array(n);
  for (let k = 0; k < n; k++) dist[k] = seeds[k] === 1 ? 0 : FAR;

  const relax = (k: number, from: number, cost: number): void => {
    const v = dist[from]! + cost;
    if (v < dist[k]!) dist[k] = v;
  };

  // Forward pass: only the already-finalized upper/left neighbourhood.
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      if (dist[k] === 0) continue;
      if (j > 0) {
        relax(k, k - size, 1);
        if (i > 0) relax(k, k - size - 1, DIAG);
        if (i < size - 1) relax(k, k - size + 1, DIAG);
      }
      if (i > 0) relax(k, k - 1, 1);
    }
  }
  // Backward pass: the mirrored neighbourhood.
  for (let j = size - 1; j >= 0; j--) {
    for (let i = size - 1; i >= 0; i--) {
      const k = j * size + i;
      if (dist[k] === 0) continue;
      if (j < size - 1) {
        relax(k, k + size, 1);
        if (i < size - 1) relax(k, k + size + 1, DIAG);
        if (i > 0) relax(k, k + size - 1, DIAG);
      }
      if (i < size - 1) relax(k, k + 1, 1);
    }
  }
  return dist;
}

/**
 * Signed distance to the shoreline in METRES: positive over water, negative over
 * land, zero at the waterline.
 *
 * This replaces the predecessor's `bakeOceanCoastDistance`, which swept every
 * ocean-plane vertex against every island's outline polygon. Over a raster the
 * same field is one linear pass, and it is exact about where the coast is rather
 * than approximating it with a sampled spline.
 *
 * The negative half matters: the water shader relies on it to hide the ocean
 * plane's vertices that sit under land.
 */
export function signedShoreDistance(field: Heightfield): Float32Array {
  const { size, cellSize, data } = field;
  const n = size * size;

  // Seeds for each side are the cells adjacent to the boundary, so both
  // transforms measure from the same waterline.
  const landSeeds = new Uint8Array(n);
  const waterSeeds = new Uint8Array(n);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const isLand = data[k]! > 0;
      let boundary = false;
      if (i > 0 && data[k - 1]! > 0 !== isLand) boundary = true;
      else if (i < size - 1 && data[k + 1]! > 0 !== isLand) boundary = true;
      else if (j > 0 && data[k - size]! > 0 !== isLand) boundary = true;
      else if (j < size - 1 && data[k + size]! > 0 !== isLand) boundary = true;
      if (!boundary) continue;
      if (isLand) landSeeds[k] = 1;
      else waterSeeds[k] = 1;
    }
  }

  const toLand = chamferDistance(size, landSeeds);
  const toWater = chamferDistance(size, waterSeeds);

  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    // Each side measures to its OWN boundary cells, so the field is exactly zero
    // on the waterline. Measuring to the far side instead leaves a one-cell dead
    // band where the distance can never reach zero, which shows up as foam that
    // never quite touches the shore.
    const d = data[k]! > 0 ? -toLand[k]! : toWater[k]!;
    out[k] = d > FAR / 2 ? FAR : d < -FAR / 2 ? -FAR : d * cellSize;
  }
  return out;
}

/** Bilinear sample of a per-vertex field at a world position, edge-clamped. */
export function sampleField(
  values: Float32Array,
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
  const max = size - 1;
  if (i0 < 0) i0 = 0;
  else if (i0 > max) i0 = max;
  if (j0 < 0) j0 = 0;
  else if (j0 > max) j0 = max;
  const i1 = i0 + 1 > max ? max : i0 + 1;
  const j1 = j0 + 1 > max ? max : j0 + 1;
  const v00 = values[j0 * size + i0]!;
  const v10 = values[j0 * size + i1]!;
  const v01 = values[j1 * size + i0]!;
  const v11 = values[j1 * size + i1]!;
  const a = v00 + (v10 - v00) * tx;
  const b = v01 + (v11 - v01) * tx;
  return a + (b - a) * tz;
}
