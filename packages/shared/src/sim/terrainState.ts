/**
 * Walkability once build pads have levelled parts of the map.
 *
 * ## Derived, never stored
 *
 * A pure function of `SimContext` plus `state.pads`, so nothing here is snapshotted and a
 * rejoining peer rebuilds it from the pad list alone. That is what keeps ADR 0010's promise
 * intact: the baked heightfield stays immutable and shareable, and the only runtime terrain
 * change is a small quantized rectangle that fits in the checksum.
 *
 * ## The whole coarse graph is rebuilt, not patched
 *
 * Only the FINE mask is updated locally — that is the expensive part, because every cell in
 * the pad's footprint needs its slope recomputed from the effective surface. The coarse graph
 * is then rebuilt from scratch.
 *
 * That is deliberate, and it is the cheaper decision in the way that matters. A pad can both
 * CONNECT regions (it levels a saddle that was too steep) and SEPARATE them (its blend skirt
 * raises a rim into a wall), so a local patch cannot answer connectivity — the labels would
 * have to be merged or split, which is a whole union-find machinery to get subtly wrong. And
 * "rebuild it" makes the property that matters trivially true rather than tested: an
 * incremental result cannot disagree with a from-scratch one when there is no incremental
 * path. Measured at 5–10 ms on the largest map, for an event that happens a handful of times
 * per match and is bounded by the per-player pad cap.
 *
 * ## Why a pad can never turn water into land
 *
 * A blend skirt reaching over a river or a lake would raise it above sea level, and without
 * the `isWater` check below a unit could then walk on it. Water blocks movement regardless of
 * elevation, so the mask is intersected with the bake's water map rather than re-derived from
 * height — hydrology is not re-run, and it must not be: it is a pure function of the BAKED
 * heightfield (ADR 0014), and a pad is not part of that.
 */

import { heightAtVertex, type Heightfield } from "../terrain/field";
import { MAX_WALK_SLOPE } from "../terrain/params";
import { heightWithPads, padBounds, type BuildPad } from "../terrain/pads";
import { buildPathGrid, type PathGrid } from "./path/grid";
import type { SimContext } from "./context";

/**
 * Extra cells around a pad's influence that must be re-evaluated.
 *
 * Slope at a vertex is a central difference over its neighbours, so a vertex one cell OUTSIDE
 * the pad's blend still has a padded neighbour and its slope changes too. Missing that margin
 * leaves a ring of stale walkability exactly where the ramp meets the hillside — the place a
 * unit is most likely to get stuck.
 */
const SLOPE_MARGIN_CELLS = 2;

export interface TerrainState {
  /** Effective per-vertex walkability. Identical to the bake's when there are no pads. */
  readonly walkable: Uint8Array;
  /** Search graph over `walkable`. */
  readonly pathGrid: PathGrid;
  /**
   * The pads this was derived from, as one stable array.
   *
   * Held here rather than mapped out of `state.settlements` on demand: height is sampled once
   * per unit per FRAME, so a fresh array per call would allocate hundreds of times a second
   * for data that only changes when somebody builds.
   */
  readonly pads: readonly BuildPad[];
  /**
   * Number of pads this was derived from. `step` compares it against the settlement count to
   * detect a stale terrain, and the renderer uses it to decide whether to rebuild chunks and
   * scatter — neither has to diff the list itself.
   */
  readonly padCount: number;
}

/** Effective height at a lattice vertex with pads applied. */
function paddedHeightAt(
  field: Heightfield,
  pads: readonly BuildPad[],
  i: number,
  j: number,
): number {
  const base = heightAtVertex(field, i, j);
  if (pads.length === 0) return base;
  return heightWithPads(base, pads, i * field.cellSize, j * field.cellSize);
}

/**
 * Slope at a vertex on the padded surface.
 *
 * Central differences, matching `slopeAtVertex` exactly. Matching matters: any cell outside a
 * pad's reach must come out with the identical walkability the bake gave it, or the whole map
 * would flicker every time somebody built something.
 */
function paddedSlopeAt(
  field: Heightfield,
  pads: readonly BuildPad[],
  i: number,
  j: number,
): number {
  const dx =
    (paddedHeightAt(field, pads, i + 1, j) - paddedHeightAt(field, pads, i - 1, j)) /
    (2 * field.cellSize);
  const dz =
    (paddedHeightAt(field, pads, i, j + 1) - paddedHeightAt(field, pads, i, j - 1)) /
    (2 * field.cellSize);
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Derive walkability and the search graph for a given pad list.
 *
 * With no pads this returns the context's own arrays by reference — no copy, no rebuild, so an
 * ordinary match pays nothing for a feature it is not using.
 */
export function deriveTerrainState(
  ctx: SimContext,
  pads: readonly BuildPad[],
): TerrainState {
  if (pads.length === 0) {
    return { walkable: ctx.walkable, pathGrid: ctx.pathGrid, pads: EMPTY_PADS, padCount: 0 };
  }

  const { size, field, isWater } = ctx;
  const walkable = new Uint8Array(ctx.walkable);
  const cellSize = field.cellSize;

  for (const pad of pads) {
    const bounds = padBounds(pad);
    const margin = SLOPE_MARGIN_CELLS * cellSize;
    const i0 = Math.max(0, Math.floor((bounds.minX - margin) / cellSize));
    const j0 = Math.max(0, Math.floor((bounds.minZ - margin) / cellSize));
    const i1 = Math.min(size - 1, Math.ceil((bounds.maxX + margin) / cellSize));
    const j1 = Math.min(size - 1, Math.ceil((bounds.maxZ + margin) / cellSize));

    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * size + i;
        // Water blocks movement whatever the pad does to the elevation — see the header.
        if (isWater[k] === 1) {
          walkable[k] = 0;
          continue;
        }
        const height = paddedHeightAt(field, pads, i, j);
        if (height <= 0) {
          walkable[k] = 0;
          continue;
        }
        walkable[k] = paddedSlopeAt(field, pads, i, j) <= MAX_WALK_SLOPE ? 1 : 0;
      }
    }
  }

  return {
    walkable,
    pathGrid: buildPathGrid(walkable, size),
    pads,
    padCount: pads.length,
  };
}

/** Shared empty pad list, so the no-settlements case allocates nothing. */
const EMPTY_PADS: readonly BuildPad[] = Object.freeze([]);

/** The vertex rectangle a pad list touches, for invalidating meshes and scatter. */
export function padDirtyRect(
  pad: BuildPad,
  cellSize: number,
  size: number,
): { minI: number; minJ: number; maxI: number; maxJ: number } {
  const bounds = padBounds(pad);
  const margin = SLOPE_MARGIN_CELLS * cellSize;
  return {
    minI: Math.max(0, Math.floor((bounds.minX - margin) / cellSize)),
    minJ: Math.max(0, Math.floor((bounds.minZ - margin) / cellSize)),
    maxI: Math.min(size - 1, Math.ceil((bounds.maxX + margin) / cellSize)),
    maxJ: Math.min(size - 1, Math.ceil((bounds.maxZ + margin) / cellSize)),
  };
}
