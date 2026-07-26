/**
 * Build pads — the ONLY thing that changes terrain elevation during a match
 * (ADR 0010).
 *
 * A structure needs level ground. Rather than allowing arbitrary runtime
 * terrain deformation (which would put a full height-delta layer into the
 * simulation state, blow up snapshots and force incremental navmesh and mesh
 * rebuilds), a placed building levels a small axis-aligned rectangle and blends
 * it into the surrounding slope. The baked heightfield itself stays immutable
 * and shareable.
 *
 * Every field is QUANTIZED on creation. Pads live in the simulation state and
 * feed the lockstep checksum, so their values must be exactly representable and
 * identical on every peer.
 */

import { sampleHeight, type Heightfield } from "./field";
import { smoothRamp } from "./noise";

/** Metres per quantization step for pad levels and extents. */
export const PAD_STEP = 0.25;

export interface BuildPad {
  /** Centre in world metres. */
  x: number;
  z: number;
  /** Half-extent along x, in metres. */
  halfX: number;
  /** Half-extent along z, in metres. */
  halfZ: number;
  /** The flat altitude of the pad surface, in metres. */
  level: number;
  /** Metres over which the pad ramps into the surrounding terrain. */
  blend: number;
}

function quantize(v: number): number {
  return Math.round(v / PAD_STEP) * PAD_STEP;
}

/**
 * Build a quantized pad. `level` defaults to the mean elevation sampled over
 * the footprint corners and centre — cheap, and it keeps a pad from floating
 * above or sinking into a sloped site.
 */
export function makeBuildPad(
  field: Heightfield,
  x: number,
  z: number,
  halfX: number,
  halfZ: number,
  blend: number,
  level?: number,
): BuildPad {
  const lvl = level ?? meanFootprintHeight(field, x, z, halfX, halfZ);
  return {
    x: quantize(x),
    z: quantize(z),
    halfX: quantize(halfX),
    halfZ: quantize(halfZ),
    level: quantize(lvl),
    blend: quantize(blend),
  };
}

/** Mean of the four corners plus the centre — a stable, cheap site level. */
export function meanFootprintHeight(
  field: Heightfield,
  x: number,
  z: number,
  halfX: number,
  halfZ: number,
): number {
  const a = sampleHeight(field, x - halfX, z - halfZ);
  const b = sampleHeight(field, x + halfX, z - halfZ);
  const c = sampleHeight(field, x - halfX, z + halfZ);
  const d = sampleHeight(field, x + halfX, z + halfZ);
  const e = sampleHeight(field, x, z);
  return (a + b + c + d + e) / 5;
}

/** How far outside the pad rectangle a point lies, in metres (0 inside). */
function distanceOutside(pad: BuildPad, x: number, z: number): number {
  const dx = (x < pad.x ? pad.x - x : x - pad.x) - pad.halfX;
  const dz = (z < pad.z ? pad.z - z : z - pad.z) - pad.halfZ;
  const ox = dx > 0 ? dx : 0;
  const oz = dz > 0 ? dz : 0;
  if (ox === 0) return oz;
  if (oz === 0) return ox;
  return Math.sqrt(ox * ox + oz * oz);
}

/**
 * Terrain height at `(x, z)` with all pads applied. Where pads overlap, the one
 * with the strongest influence wins — a deterministic max rather than a sum, so
 * two adjacent buildings cannot stack their levelling into a tower.
 */
export function heightWithPads(
  base: number,
  pads: readonly BuildPad[],
  x: number,
  z: number,
): number {
  let bestWeight = 0;
  let bestLevel = 0;
  for (let k = 0; k < pads.length; k++) {
    const pad = pads[k]!;
    const d = distanceOutside(pad, x, z);
    if (pad.blend <= 0) {
      if (d > 0) continue;
      if (bestWeight < 1) {
        bestWeight = 1;
        bestLevel = pad.level;
      }
      continue;
    }
    if (d >= pad.blend) continue;
    const w = 1 - smoothRamp(0, pad.blend, d);
    if (w > bestWeight) {
      bestWeight = w;
      bestLevel = pad.level;
    }
  }
  if (bestWeight <= 0) return base;
  return base + (bestLevel - base) * bestWeight;
}

/** Convenience: sample the field and apply pads in one call. */
export function terrainHeightAt(
  field: Heightfield,
  pads: readonly BuildPad[],
  x: number,
  z: number,
): number {
  const base = sampleHeight(field, x, z);
  return pads.length === 0 ? base : heightWithPads(base, pads, x, z);
}

/** Axis-aligned world bounds a pad influences, including its blend skirt. */
export function padBounds(pad: BuildPad): {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
} {
  const rx = pad.halfX + pad.blend;
  const rz = pad.halfZ + pad.blend;
  return { minX: pad.x - rx, minZ: pad.z - rz, maxX: pad.x + rx, maxZ: pad.z + rz };
}
