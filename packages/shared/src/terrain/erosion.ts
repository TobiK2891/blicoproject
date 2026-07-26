/**
 * Particle-based hydraulic erosion.
 *
 * Each droplet is dropped on land, rolls downhill under inertia, picks up
 * sediment where the slope is steep and drops it where the slope flattens, and
 * dies when it evaporates or reaches the sea. Summed over hundreds of thousands
 * of droplets this produces what layered noise cannot: V-cut valleys, connected
 * ridge lines, alluvial fans where a valley opens out, and flat sediment plains.
 *
 * The pass mutates the field in place. It is deterministic (seeded RNG, only
 * `+ - * /` and `Math.sqrt`), which is not strictly required — the content-hashed
 * bake is the authority (ADR 0004) — but it makes the pass testable and lets a
 * reroll of the same recipe reproduce the same landscape exactly.
 */

import type { Heightfield } from "./field";
import type { ErosionParams } from "./params";
import { makeRng, SALT_EROSION, streamSeed } from "./rng";

/** Droplets per cell at intensity 1. */
const DROPLETS_PER_CELL_AT_FULL = 1.5;

/**
 * Floor on the slope used for the carrying-capacity term. Without it a droplet
 * on perfectly flat ground has zero capacity, dumps its whole load in one step
 * and leaves a visible pimple.
 */
const MIN_SLOPE = 0.01;

/** A droplet below this much water has no erosive power left. */
const MIN_WATER = 0.01;

/**
 * Marine base level, in metres: erosion fades out as the ground approaches sea
 * level and stops at it.
 *
 * Rivers grade to their base level — they cannot cut below the sea they drain
 * into. Without this, droplets keep grinding coastal ground until it drops under
 * water, and a high droplet count dissolves the landmass instead of sculpting
 * it: at intensity 0.6 the small footprint lost all but 3 % of its land.
 * Deposition is deliberately NOT damped, so the material still piles up into
 * coastal deltas.
 */
const BASE_LEVEL = 25;

/** Erosive strength at a given altitude: 0 at sea level, full above `BASE_LEVEL`. */
function baseLevelFade(height: number): number {
  if (height <= 0) return 0;
  if (height >= BASE_LEVEL) return 1;
  const t = height / BASE_LEVEL;
  return t * t * (3 - 2 * t);
}

/** Precomputed deposit/erode kernel: cell offsets plus normalized weights. */
interface Brush {
  offX: Int32Array;
  offY: Int32Array;
  weight: Float32Array;
}

/**
 * Cone kernel of the given radius in cells. Spreading a droplet's erosion over
 * a disc rather than a single cell is what keeps valley walls smooth instead of
 * pitted — with radius 1 the result is visibly noisy.
 */
function makeBrush(radius: number): Brush {
  const r = Math.max(1, Math.floor(radius));
  const offX: number[] = [];
  const offY: number[] = [];
  const w: number[] = [];
  let total = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      const weight = 1 - Math.sqrt(d2) / r;
      if (weight <= 0) continue;
      offX.push(dx);
      offY.push(dy);
      w.push(weight);
      total += weight;
    }
  }
  const weight = new Float32Array(w.length);
  for (let k = 0; k < w.length; k++) weight[k] = w[k]! / total;
  return { offX: Int32Array.from(offX), offY: Int32Array.from(offY), weight };
}

/**
 * Height plus gradient at a continuous cell-space position, from the bilinear
 * patch of the containing cell. Gradient is per CELL (not per metre) because the
 * droplet steps one cell at a time; the direction is normalized anyway.
 */
function heightAndGradient(
  data: Float32Array,
  size: number,
  x: number,
  y: number,
  out: { h: number; gx: number; gy: number },
): void {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const row = j * size + i;
  const h00 = data[row]!;
  const h10 = data[row + 1]!;
  const h01 = data[row + size]!;
  const h11 = data[row + size + 1]!;
  out.gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy;
  out.gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
  const a = h00 + (h10 - h00) * fx;
  const b = h01 + (h11 - h01) * fx;
  out.h = a + (b - a) * fy;
}

export interface ErosionProgress {
  /** 0..1 within this pass. */
  (fraction: number): void;
}

export interface ErosionStats {
  droplets: number;
  /** Droplets that died because they reached the sea rather than evaporating. */
  reachedSea: number;
  /** Total steps simulated — the honest cost figure for tuning. */
  steps: number;
}

/**
 * Run hydraulic erosion over `field`, in place. Returns the work actually done
 * so the editor can display it (and so the budget can be measured rather than
 * guessed).
 */
export function erode(
  field: Heightfield,
  seed: number,
  params: ErosionParams,
  onProgress?: ErosionProgress,
): ErosionStats {
  const stats: ErosionStats = { droplets: 0, reachedSea: 0, steps: 0 };
  if (!params.enabled || params.intensity <= 0) {
    if (onProgress) onProgress(1);
    return stats;
  }

  const { size, data } = field;
  const cellCount = size * size;
  const dropletCount = Math.round(cellCount * DROPLETS_PER_CELL_AT_FULL * params.intensity);
  if (dropletCount <= 0) {
    if (onProgress) onProgress(1);
    return stats;
  }

  const brush = makeBrush(params.radius);
  const brushLen = brush.weight.length;
  const rng = makeRng(streamSeed(seed, SALT_EROSION));
  const hg = { h: 0, gx: 0, gy: 0 };

  // Keep droplets one cell inside the border so the bilinear patch and the
  // brush never need bounds checks in the inner loop.
  const lo = 1;
  const hi = size - 2;
  const span = hi - lo;
  const maxLifetime = Math.max(1, Math.floor(params.maxLifetime));
  const reportEvery = Math.max(1, dropletCount >> 6);

  for (let d = 0; d < dropletCount; d++) {
    // Find a start on land. Bounded retries keep this deterministic and finite
    // even on a map that is almost entirely ocean.
    let x = 0;
    let y = 0;
    let onLand = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      x = lo + rng() * span;
      y = lo + rng() * span;
      if (data[Math.floor(y) * size + Math.floor(x)]! > 0) {
        onLand = true;
        break;
      }
    }
    if (!onLand) continue;

    let dirX = 0;
    let dirY = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;
    stats.droplets++;

    for (let life = 0; life < maxLifetime; life++) {
      stats.steps++;
      const nodeX = Math.floor(x);
      const nodeY = Math.floor(y);
      const cellOffX = x - nodeX;
      const cellOffY = y - nodeY;

      heightAndGradient(data, size, x, y, hg);
      const oldHeight = hg.h;

      // Blend the previous direction with the downhill gradient.
      dirX = dirX * params.inertia - hg.gx * (1 - params.inertia);
      dirY = dirY * params.inertia - hg.gy * (1 - params.inertia);
      const len = Math.sqrt(dirX * dirX + dirY * dirY);
      if (len < 1e-8) break; // stalled in a flat spot or a pit
      dirX /= len;
      dirY /= len;

      x += dirX;
      y += dirY;
      if (x < lo || x > hi || y < lo || y > hi) break;

      heightAndGradient(data, size, x, y, hg);
      const newHeight = hg.h;
      const deltaHeight = newHeight - oldHeight;

      const slopeTerm = -deltaHeight > MIN_SLOPE ? -deltaHeight : MIN_SLOPE;
      const capacity = slopeTerm * speed * water * params.capacity;

      if (deltaHeight > 0 || sediment > capacity) {
        // Uphill: fill the pit we just climbed out of, but never more than we
        // carry. Downhill with excess load: drop a fraction of the surplus.
        let amount: number;
        if (deltaHeight > 0) {
          amount = deltaHeight < sediment ? deltaHeight : sediment;
        } else {
          amount = (sediment - capacity) * params.depositSpeed;
        }
        sediment -= amount;
        // Deposit bilinearly on the four corners of the cell we came from, so
        // the fill lands exactly in the depression.
        const row = nodeY * size + nodeX;
        data[row]! += amount * (1 - cellOffX) * (1 - cellOffY);
        data[row + 1]! += amount * cellOffX * (1 - cellOffY);
        data[row + size]! += amount * (1 - cellOffX) * cellOffY;
        data[row + size + 1]! += amount * cellOffX * cellOffY;
      } else {
        // Erode, but never carve deeper than the step we are taking — that is
        // what stops the droplet from drilling a shaft — and fade out toward the
        // marine base level so the coast cannot be ground away.
        const deficit = (capacity - sediment) * params.erodeSpeed;
        let amount = deficit < -deltaHeight ? deficit : -deltaHeight;
        amount *= baseLevelFade(oldHeight);
        if (amount <= 0) {
          speed = Math.sqrt(Math.max(0, speed * speed - deltaHeight * params.gravity));
          water *= 1 - params.evaporation;
          if (water < MIN_WATER) break;
          continue;
        }
        sediment += amount;
        for (let k = 0; k < brushLen; k++) {
          const bx = nodeX + brush.offX[k]!;
          const by = nodeY + brush.offY[k]!;
          if (bx < 0 || bx >= size || by < 0 || by >= size) continue;
          data[by * size + bx]! -= amount * brush.weight[k]!;
        }
      }

      // Falling speeds the droplet up; climbing slows it down.
      const sq = speed * speed - deltaHeight * params.gravity;
      speed = sq > 0 ? Math.sqrt(sq) : 0;
      water *= 1 - params.evaporation;
      if (water < MIN_WATER) break;
      if (newHeight <= 0) {
        stats.reachedSea++;
        break; // reached the sea — its load settles on the shelf
      }
    }

    if (onProgress && d % reportEvery === 0) onProgress(d / dropletCount);
  }

  if (onProgress) onProgress(1);
  return stats;
}
