/**
 * The coarse search graph the pathfinder runs on, and the ONLY reachability answer
 * the simulation gives.
 *
 * ## Why coarser than the nav raster
 *
 * Walkability lives on the 16 m heightfield raster, which is 1 050 625 cells on a
 * 16 km map. A* over that is not affordable: the diagonal is 1 448 cells, a corridor
 * of any length needs tens of thousands of expansions, and the budget would have to
 * be ~200 000 — tens of milliseconds per command, so eight players ordering in one
 * tick is a visible hitch mid-match. Aggregating 2×2 gives 262 144 nodes and a 724-cell
 * diagonal, where the typical query settles around 22 000 expansions.
 *
 * ## AND, not OR — the predecessor's recorded defect
 *
 * The predecessor probed five arbitrary points per coarse cell and took the FIRST hit:
 * "any of 5 probes is water" made a cell passable. That is OR semantics, and its
 * documented consequence was ships pathing through gaps narrower than a cell. No
 * amount of downstream smoothing repairs a corridor that never existed.
 *
 * A 2×2 aggregation needs no probing at all, because the fine mask is at exactly half
 * this resolution: node `(ci, cj)` covers fine vertices `{2ci, 2ci+1} × {2cj, 2cj+1}`
 * and is walkable **iff all four are**. AND is the safe direction — it can only make
 * the graph more conservative, never send a unit into water.
 *
 * The cost, stated rather than hidden: a legitimately passable 16 m corridor, one nav
 * cell wide, disappears from the graph. On a 4–16 km map that is a single-cell isthmus.
 * Two things keep it honest — this grid is the only reachability answer the sim gives,
 * so the UI says "unreachable" consistently instead of accepting an order that then
 * fails; and the editor gains an overlay built from this same function so an author
 * sees what units can actually use, not just what `nav.ts` calls walkable.
 *
 * Determinism: integer arithmetic and comparisons only. Region labelling is a
 * breadth-first sweep in ascending node order, so two peers label identically.
 */

import { CELL_SIZE } from "../../terrain/field";

/** Fine nav cells per coarse node, per axis. */
export const PATH_AGGREGATE = 2;

/** Metres per coarse node. */
export const PATH_CELL = CELL_SIZE * PATH_AGGREGATE;

/** Region id for a blocked node. Chosen so `region` can stay a Uint16Array. */
export const NO_REGION = 0xffff;

/** Largest region count a Uint16Array can label without colliding with NO_REGION. */
const MAX_REGIONS = 0xffff;

export interface PathGrid {
  /** Nodes per axis. */
  readonly size: number;
  /** Metres per node. */
  readonly cell: number;
  /** 1 where all four underlying fine cells are walkable. */
  readonly walkable: Uint8Array;
  /** Connected-region label per node, `NO_REGION` where blocked. */
  readonly region: Uint16Array;
  /** Node count per region, indexed by region id. */
  readonly regionSizes: readonly number[];
}

/** Nodes per axis for a heightfield of `size` vertices. */
export function pathSizeFor(size: number): number {
  // The raster is 2ⁿ+1, so the final vertex row and column have no complete 2×2 block
  // and are dropped. That is the map border, which `borderFalloff` guarantees is ocean.
  return (size - 1) / PATH_AGGREGATE;
}

/**
 * World centre of a coarse node.
 *
 * Computed, never stored. The predecessor kept two `Float64Array` anchor tables for
 * this — 2 × 8 bytes × 262 144 nodes, 4 MB per match to memoise two multiplications.
 * Under AND semantics all four corners of the block are walkable, so the geometric
 * centre is a valid standing position by construction and needs no separate search.
 */
export function nodeCenterX(ci: number): number {
  return (ci * PATH_AGGREGATE + 0.5) * CELL_SIZE;
}

export function nodeCenterZ(cj: number): number {
  return (cj * PATH_AGGREGATE + 0.5) * CELL_SIZE;
}

/** Coarse node index containing a world position, clamped to the grid. */
export function nodeAt(grid: PathGrid, x: number, z: number): number {
  const ci = clampIndex(Math.floor(x / grid.cell), grid.size);
  const cj = clampIndex(Math.floor(z / grid.cell), grid.size);
  return cj * grid.size + ci;
}

function clampIndex(v: number, size: number): number {
  return v < 0 ? 0 : v >= size ? size - 1 : v;
}

/**
 * Build the coarse graph from the fine walkability mask.
 *
 * `fineWalkable` is `NavField.walkable` — one byte per heightfield vertex.
 */
export function buildPathGrid(fineWalkable: Uint8Array, fineSize: number): PathGrid {
  const size = pathSizeFor(fineSize);
  const n = size * size;
  const walkable = new Uint8Array(n);

  let walkableCount = 0;
  for (let cj = 0; cj < size; cj++) {
    const j0 = cj * PATH_AGGREGATE;
    for (let ci = 0; ci < size; ci++) {
      const i0 = ci * PATH_AGGREGATE;
      // All four, not any — see the header.
      const a = fineWalkable[j0 * fineSize + i0]!;
      const b = fineWalkable[j0 * fineSize + i0 + 1]!;
      const c = fineWalkable[(j0 + 1) * fineSize + i0]!;
      const d = fineWalkable[(j0 + 1) * fineSize + i0 + 1]!;
      if (a === 1 && b === 1 && c === 1 && d === 1) {
        walkable[cj * size + ci] = 1;
        walkableCount++;
      }
    }
  }

  const region = new Uint16Array(n).fill(NO_REGION);
  const regionSizes: number[] = [];
  const queue = new Int32Array(walkableCount > 0 ? walkableCount : 1);

  for (let start = 0; start < n; start++) {
    if (walkable[start] !== 1 || region[start] !== NO_REGION) continue;
    if (regionSizes.length >= MAX_REGIONS) {
      // Unreachable in practice: a map would need 65 535 disjoint walkable pockets.
      // Left as an explicit stop rather than silently aliasing region ids, which would
      // make two unconnected areas look mutually reachable.
      break;
    }
    const id = regionSizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    region[start] = id;
    let count = 0;

    while (head < tail) {
      const cur = queue[head++]!;
      count++;
      const ci = cur % size;
      const cj = (cur - ci) / size;
      // 4-neighbourhood, matching `buildNavField`: 8-connectivity would call two areas
      // touching at a single diagonal corner connected, and a unit with any width
      // cannot pass through a corner.
      if (ci > 0) {
        const nk = cur - 1;
        if (walkable[nk] === 1 && region[nk] === NO_REGION) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (ci < size - 1) {
        const nk = cur + 1;
        if (walkable[nk] === 1 && region[nk] === NO_REGION) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (cj > 0) {
        const nk = cur - size;
        if (walkable[nk] === 1 && region[nk] === NO_REGION) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
      if (cj < size - 1) {
        const nk = cur + size;
        if (walkable[nk] === 1 && region[nk] === NO_REGION) {
          region[nk] = id;
          queue[tail++] = nk;
        }
      }
    }
    regionSizes.push(count);
  }

  return { size, cell: PATH_CELL, walkable, region, regionSizes };
}

/**
 * Nearest walkable node to a world position, searched in expanding square rings.
 *
 * Returns -1 if nothing walkable is within `maxRings`. Rings rather than a flood fill
 * because the answer wanted is "closest place to stand" and the search must terminate
 * cheaply when the target is deep in water.
 *
 * Within a ring the closest node wins by SQUARED node distance, not by index. A ring's
 * corner is √2 farther than its edge midpoint, so taking the lowest index would snap a
 * unit diagonally past a perfectly good neighbour. Distances are integers, so the
 * comparison is exact and the index tie-break makes the order total — two peers pick
 * the same node.
 */
export function snapToWalkable(grid: PathGrid, x: number, z: number, maxRings = 3): number {
  const size = grid.size;
  const ci0 = clampIndex(Math.floor(x / grid.cell), size);
  const cj0 = clampIndex(Math.floor(z / grid.cell), size);
  if (grid.walkable[cj0 * size + ci0] === 1) return cj0 * size + ci0;

  for (let r = 1; r <= maxRings; r++) {
    let best = -1;
    let bestDistance = 0;
    for (let cj = cj0 - r; cj <= cj0 + r; cj++) {
      if (cj < 0 || cj >= size) continue;
      const onHorizontalEdge = cj === cj0 - r || cj === cj0 + r;
      for (let ci = ci0 - r; ci <= ci0 + r; ci++) {
        if (ci < 0 || ci >= size) continue;
        // Only the ring's perimeter; the interior was covered by a smaller r.
        if (!onHorizontalEdge && ci !== ci0 - r && ci !== ci0 + r) continue;
        const k = cj * size + ci;
        if (grid.walkable[k] !== 1) continue;
        const di = ci - ci0;
        const dj = cj - cj0;
        const distance = di * di + dj * dj;
        if (best < 0 || distance < bestDistance) {
          best = k;
          bestDistance = distance;
        }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** True when both positions sit in the same connected region of the search graph. */
export function sameRegion(grid: PathGrid, fromNode: number, toNode: number): boolean {
  const a = grid.region[fromNode]!;
  const b = grid.region[toNode]!;
  return a !== NO_REGION && a === b;
}
