/**
 * Fog of war: what a player has ever seen, and what they can see right now.
 *
 * ## Two tiers, stored differently, for a reason
 *
 * `explored` is monotone and lives in the simulation state. It is path-dependent over the whole
 * match, so a peer joining at tick 40 000 cannot recompute it without replaying every tick.
 *
 * `visible` is a pure function of the CURRENT unit positions, which are already in the checksum.
 * Storing it would break "nothing derivable is stored" (invariant 5) — and keeping it out buys a
 * concrete property: the vision ALGORITHM can be replaced with a `SIM_VERSION` bump and no
 * snapshot migration. That is the escape hatch if the shadowcaster proves fiddly, and it is why
 * `flatVision` exists behind the same signature.
 *
 * ## Height-aware, and what it actually costs
 *
 * A unit on a hill sees further; a ridge shadows what is behind it. This is the one thing the whole
 * erosion pipeline exists to make matter, so vision reads the heightfield.
 *
 * Every cell in the disc marches its own line back toward the source, sampling the terrain along
 * the way and comparing angles. **Measured at 0.44 ms per source restamp** on any map size (the cost
 * is a function of the sight radius, not the footprint), revealing 1 793 of ~1 810 cells at a 384 m
 * radius. `fog.ts` skips the restamp entirely when nothing crossed a cell boundary, so a standing
 * army costs a handful of integer comparisons.
 *
 * Two cheaper designs were tried and both were wrong in ways the measurement exposed, which is why
 * the expensive one is here — the details are on `stampSource`.
 *
 * `raycastTerrain` is deliberately not used, despite its own header offering itself as the
 * line-of-sight primitive. It is right for ONE ray and wrong for bulk visibility: it slab-clips and
 * bisects to find an exact hit POINT, and this needs neither exactness nor a point — only "does
 * anything in between rise above the line".
 *
 * Determinism: `+ - * /`, `Math.sqrt`, comparisons and integer arithmetic only. No trigonometry —
 * the disc is enumerated as integer lattice offsets and tested by squared distance.
 */

import { heightAtVertex, sampleHeight, type Heightfield } from "./field";

/**
 * Metres a unit's viewpoint sits above the ground it stands on.
 *
 * Not a literal eye height. A settler group is a group, and what is being modelled is where its
 * attention reaches, so a figure above human scale is the honest one — at 2 m every hummock on a
 * 16 m raster occluded something, and the fog came out fragmented.
 */
export const EYE_HEIGHT = 6;

/**
 * How far terrain must rise above the sight line before it dims anything, in metres.
 *
 * Below this the ground is simply undulating and sight passes over it. This is what stops a rolling
 * landscape from looking shattered.
 */
export const SOFT_BLOCK_M = 12;

/**
 * How far terrain must rise above the sight line to hide what is behind it completely, in metres.
 *
 * Between the two thresholds visibility fades, so a hill obscures PARTLY and only a real mountain
 * blocks outright. Against this generator that means a 30 m rise dims a little, a 90 m shoulder
 * dims a lot, and a several-hundred-metre peak hides everything behind it — which is the behaviour
 * the relief is there to produce.
 */
export const FULL_BLOCK_M = 90;

/**
 * Strength at or above which a cell counts as "seen" for gameplay: enemies drawn, ground recorded
 * as explored.
 *
 * Below it the cell is dimmed but not read as observed, so a player cannot spot a unit through a
 * ridge merely because a sliver of light gets past.
 */
export const VISIBLE_THRESHOLD = 0.35;

/** Strength values are stored as a byte, 0..255. */
export const STRENGTH_MAX = 255;

/** A rectangle of raster cells, inclusive. */
export interface CellRect {
  minI: number;
  minJ: number;
  maxI: number;
  maxJ: number;
}

/**
 * Monotone per-player explored set: one bit per raster cell.
 *
 * A bitset rather than a byte array because it is one bit of information and it goes into both the
 * checksum and the snapshot. On the largest map that is 131 KB per player instead of 1.05 MB.
 */
export interface ExploredMask {
  readonly size: number;
  readonly bits: Uint8Array;
  /**
   * Running 32-bit fold over the set bits, kept current as bits flip.
   *
   * So the checksum does not have to walk 131 KB × 8 players every hundred ticks. It is an XOR of
   * a per-index mix, which is order-independent and exact — it cannot disagree between peers
   * because of the order cells happened to be revealed in.
   */
  fold: number;
}

export function createExploredMask(size: number): ExploredMask {
  return { size, bits: new Uint8Array(Math.ceil((size * size) / 8)), fold: 0 };
}

export function isExploredAt(mask: ExploredMask, i: number, j: number): boolean {
  const k = j * mask.size + i;
  return (mask.bits[k >> 3]! & (1 << (k & 7))) !== 0;
}

export function isExploredIndex(mask: ExploredMask, k: number): boolean {
  return (mask.bits[k >> 3]! & (1 << (k & 7))) !== 0;
}

/** Mix one cell index into the fold. Any bijective 32-bit scramble would do. */
function mix32(value: number): number {
  let v = value | 0;
  v = Math.imul(v ^ (v >>> 16), 0x85ebca6b) >>> 0;
  v = Math.imul(v ^ (v >>> 13), 0xc2b2ae35) >>> 0;
  return (v ^ (v >>> 16)) >>> 0;
}

/** Set a bit; returns true if it was newly set. Keeps `fold` current. */
export function setExplored(mask: ExploredMask, k: number): boolean {
  const byte = k >> 3;
  const bit = 1 << (k & 7);
  if ((mask.bits[byte]! & bit) !== 0) return false;
  mask.bits[byte]! |= bit;
  mask.fold = (mask.fold ^ mix32(k)) >>> 0;
  return true;
}

export function exploredCount(mask: ExploredMask): number {
  let count = 0;
  for (let b = 0; b < mask.bits.length; b++) {
    let byte = mask.bits[b]!;
    while (byte !== 0) {
      count += byte & 1;
      byte >>>= 1;
    }
  }
  return count;
}

/** Clone, for the copy-on-write the simulation's tick does. */
export function cloneExploredMask(mask: ExploredMask): ExploredMask {
  return { size: mask.size, bits: new Uint8Array(mask.bits), fold: mask.fold };
}

/**
 * What a player can see this tick. Rebuilt every tick, never serialized.
 *
 * One byte per cell rather than a bitset: this is written and read in hot loops and by the fog
 * texture upload, where a byte per cell is simpler and faster than bit twiddling, and it is never
 * persisted so its size costs nothing but memory.
 */
export interface VisionField {
  readonly size: number;
  /**
   * Visibility STRENGTH per cell, 0..255.
   *
   * Graded rather than boolean, and that is the point. A binary test makes every rise a hard edge
   * and the fog reads as shattered; a strength lets a hill dim what is behind it while only a
   * mountain hides it. The renderer feeds this straight into a brightness factor, so the softness
   * costs nothing extra there.
   */
  readonly cells: Uint8Array;
  /** What the previous tick stamped, so only that has to be cleared. */
  lastRect: CellRect | null;
}

export function createVisionField(size: number): VisionField {
  return { size, cells: new Uint8Array(size * size), lastRect: null };
}

export interface VisionSource {
  x: number;
  z: number;
  radius: number;
}

/** Union of two rectangles, either of which may be null. */
export function unionRect(a: CellRect | null, b: CellRect | null): CellRect | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minI: Math.min(a.minI, b.minI),
    minJ: Math.min(a.minJ, b.minJ),
    maxI: Math.max(a.maxI, b.maxI),
    maxJ: Math.max(a.maxJ, b.maxJ),
  };
}

/**
 * Clear a rectangle of the vision field, row by row.
 *
 * NEVER the whole array. On the largest map that is 1.05 M writes per player per tick — 168 M/s at
 * eight players, which would dominate every other cost in the simulation put together.
 */
function clearRect(vision: VisionField, rect: CellRect): void {
  const size = vision.size;
  for (let j = rect.minJ; j <= rect.maxJ; j++) {
    const row = j * size;
    vision.cells.fill(0, row + rect.minI, row + rect.maxI + 1);
  }
}

function clampRect(rect: CellRect, size: number): CellRect {
  return {
    minI: Math.max(0, rect.minI),
    minJ: Math.max(0, rect.minJ),
    maxI: Math.min(size - 1, rect.maxI),
    maxJ: Math.min(size - 1, rect.maxJ),
  };
}

/**
 * Stamp one source, grading each cell by how much terrain stands in the way.
 *
 * ## One march per CELL, not one per ray
 *
 * The first version cast ~192 rays to the perimeter of the bounding square, which is far cheaper
 * and was wrong: at radius 24 a ray covers ~9 cells of an ~1 810-cell disc, rounding makes adjacent
 * rays overlap near the centre and diverge at the rim, and cells no ray touches are never stamped.
 * Measured in a real match it revealed 141 cells — a speckled fog, a visible bug rather than a
 * trade. So every cell walks its own line: complete by construction, and the answer for a cell does
 * not depend on which ray happened to pass near it.
 *
 * ## Intrusion, not a horizon
 *
 * The second version carried a running maximum ANGLE along the line and made a binary decision at
 * the end. It was correct and unpleasant: a hard threshold turns every rise into a crisp shadow
 * edge, so rolling ground looked shattered and a 20 m hummock hid as absolutely as a mountain.
 *
 * What is measured instead is how far, in METRES, the terrain rises above the straight line from the
 * viewpoint to the target — the intrusion. That is a physical quantity with a scale, so it can be
 * graded: nothing below `SOFT_BLOCK_M`, complete at `FULL_BLOCK_M`, a smooth fade between. A hill
 * dims; only a mountain hides.
 *
 * ## Sampling the true line, not lattice points
 *
 * Two attempts rounded samples to the nearest vertex, which moves them up to half a cell — 8 m —
 * off the segment. On sloped ground that is a real height error and therefore a real angle error,
 * and cells were shadowed by samples not actually between them and the source: ~20 % of the disc
 * lost on flat ground, ~17 % on a gentle ramp. Bilinear sampling along the exact segment removes it
 * at the source, and the measurement says it is affordable — ~0.5 ms per restamp, and `fog.ts` only
 * restamps when something crossed a cell boundary.
 *
 * `raycastTerrain` is deliberately not used, despite offering itself as the line-of-sight primitive:
 * it slab-clips and bisects for an exact hit POINT, and this needs neither exactness nor a point.
 */
function stampSource(
  vision: VisionField,
  explored: ExploredMask | null,
  field: Heightfield,
  source: VisionSource,
  out: { newlyExplored: number },
): CellRect {
  const size = vision.size;
  const cellSize = field.cellSize;
  const ci = Math.round(source.x / cellSize);
  const cj = Math.round(source.z / cellSize);
  const r = Math.ceil(source.radius / cellSize);
  const radiusSquared = source.radius * source.radius;
  const eyeY = heightAtVertex(field, ci, cj) + EYE_HEIGHT;

  const rect = clampRect({ minI: ci - r, minJ: cj - r, maxI: ci + r, maxJ: cj + r }, size);

  for (let j = rect.minJ; j <= rect.maxJ; j++) {
    for (let i = rect.minI; i <= rect.maxI; i++) {
      const di = i - ci;
      const dj = j - cj;
      const dx = di * cellSize;
      const dz = dj * cellSize;
      const distanceSquared = dx * dx + dz * dz;
      if (distanceSquared > radiusSquared) continue;

      const k = j * size + i;
      if (vision.cells[k] === STRENGTH_MAX) continue; // another source already sees it fully

      if (di === 0 && dj === 0) {
        // Standing here.
        vision.cells[k] = STRENGTH_MAX;
        if (explored && setExplored(explored, k)) out.newlyExplored++;
        continue;
      }

      // March from the source toward this cell, tracking the highest elevation angle so far.
      // Steps are whole cells along the dominant axis, so the line is integer-exact.
      const steps = Math.max(di < 0 ? -di : di, dj < 0 ? -dj : dj);

      // The straight line runs from the viewpoint to the target's own surface. Anything between that
      // rises above it obstructs, by however many metres it rises.
      const targetY = heightAtVertex(field, i, j);
      let intrusion = 0;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const lineY = eyeY + (targetY - eyeY) * t;
        const groundY = sampleHeight(field, source.x + dx * t, source.z + dz * t);
        const above = groundY - lineY;
        if (above > intrusion) intrusion = above;
      }

      // Fade rather than cut. A `smoothstep` between the two thresholds, so there is no visible
      // contour line where the dimming begins.
      let strength = STRENGTH_MAX;
      if (intrusion > SOFT_BLOCK_M) {
        if (intrusion >= FULL_BLOCK_M) continue;
        const u = (intrusion - SOFT_BLOCK_M) / (FULL_BLOCK_M - SOFT_BLOCK_M);
        strength = Math.round(STRENGTH_MAX * (1 - u * u * (3 - 2 * u)));
        if (strength <= 0) continue;
      }

      if (strength > vision.cells[k]!) vision.cells[k] = strength;
      // Recorded as explored only if it was seen well enough to count — otherwise a sliver of light
      // past a ridge would map the ground behind it.
      if (
        explored &&
        strength >= VISIBLE_THRESHOLD * STRENGTH_MAX &&
        setExplored(explored, k)
      ) {
        out.newlyExplored++;
      }
    }
  }

  return rect;
}

/** Stamp one source with no terrain shadowing — a plain disc. */
function stampFlat(
  vision: VisionField,
  explored: ExploredMask | null,
  field: Heightfield,
  source: VisionSource,
  out: { newlyExplored: number },
): CellRect {
  const size = vision.size;
  const cellSize = field.cellSize;
  const ci = Math.round(source.x / cellSize);
  const cj = Math.round(source.z / cellSize);
  const r = Math.ceil(source.radius / cellSize);
  const radiusSquared = source.radius * source.radius;

  for (let j = Math.max(0, cj - r); j <= Math.min(size - 1, cj + r); j++) {
    for (let i = Math.max(0, ci - r); i <= Math.min(size - 1, ci + r); i++) {
      const dx = (i - ci) * cellSize;
      const dz = (j - cj) * cellSize;
      if (dx * dx + dz * dz > radiusSquared) continue;
      const k = j * size + i;
      if (vision.cells[k] === STRENGTH_MAX) continue;
      vision.cells[k] = STRENGTH_MAX;
      if (explored && setExplored(explored, k)) out.newlyExplored++;
    }
  }
  return clampRect({ minI: ci - r, minJ: cj - r, maxI: ci + r, maxJ: cj + r }, size);
}

export interface VisionResult {
  /** Cells to re-upload: the union of what was cleared and what was stamped. */
  dirty: CellRect | null;
  /** Cells newly added to `explored` this tick. Zero means the map did not change. */
  newlyExplored: number;
}

export interface VisionOpts {
  /**
   * Ignore terrain and stamp plain discs.
   *
   * Kept as a first-class option rather than deleted after the shadowcaster worked: it is the
   * fallback if shadowcasting ever proves too expensive on a low-end machine, and swapping it in
   * is legal precisely because `visible` is not snapshot state.
   */
  flat?: boolean;
}

/**
 * Recompute one player's vision, and fold anything newly seen into `explored`.
 *
 * Pass `explored` as null to compute visibility without recording it — useful for a spectator, and
 * for tests that want the live tier alone.
 */
export function recomputeVision(
  vision: VisionField,
  explored: ExploredMask | null,
  field: Heightfield,
  sources: readonly VisionSource[],
  opts: VisionOpts = {},
): VisionResult {
  const previous = vision.lastRect;
  if (previous) clearRect(vision, previous);

  const out = { newlyExplored: 0 };
  let stamped: CellRect | null = null;
  for (const source of sources) {
    if (source.radius <= 0) continue;
    const rect = opts.flat
      ? stampFlat(vision, explored, field, source, out)
      : stampSource(vision, explored, field, source, out);
    stamped = unionRect(stamped, rect);
  }

  vision.lastRect = stamped;
  return { dirty: unionRect(previous, stamped), newlyExplored: out.newlyExplored };
}
