/**
 * The trees the SIMULATION knows about, derived rather than stored.
 *
 * ## Why the simulation may have an opinion about trees at all
 *
 * ADR 0015 says instances are never stored, and that still holds: a tree here is a pure function of
 * `(seed, chunk, treeDensity)`, exactly as the renderer's is. What is new in this phase is that the
 * simulation ASKS — a foraging zone needs a tree within reach, a field needs none, and a
 * deforestation zone fells them one at a time. So the same generator is called from both sides and
 * the answer has to be bit-identical (invariant 4 applies in full: this is re-derived from a bake by
 * every peer independently).
 *
 * That is precisely why `ScatterLayer` thins distant vegetation by an index STRIDE over the
 * canonical set rather than by asking for a wider spacing. A wider spacing yields a different set of
 * trees, not a subset — so under the old scheme the tree a player could see was not necessarily one
 * the simulation had. `scatterLayer.test.ts` pins the replacement.
 *
 * ## Identity: (chunk key, index within the chunk)
 *
 * A tree's name is where the generator put it in its output, and the chunk key is the renderer's own
 * `chunkY * chunksPerAxis + chunkX`. Both halves matter. `index` is the position in the FULL chunk
 * output before any striding or clearance filtering, so a tree keeps its name whatever quality tier
 * is drawing it — which is what lets a felled tree be named on one peer and recognised on another.
 *
 * Ordering those two ascending gives the canonical order felling consumes: a deforestation zone
 * stores one integer, and the trees gone are the first `n` of its own trees in that order (ADR 0028).
 *
 * ## Why there is a cell bucket and not just a list
 *
 * A brush stroke asks "is there a tree within reach" for every cell it covers, and a full zone is
 * ~770 cells. Scanning a chunk's ~1 500 trees for each would be over a million distance tests for one
 * `paintZone` — tens of milliseconds, for a command that is supposed to be cheap. Bucketing trees by
 * the 16 m cell they stand in turns each question into a scan of a 5 × 5 cell neighbourhood holding a
 * handful of trees.
 *
 * `sim/budget.test.ts` measures the result rather than leaving it asserted here: 0.002–0.004 ms per
 * query, so a whole stroke validates in 1.4–3.1 ms depending on map size. That is the number to watch
 * if the reach or the cell size ever changes.
 *
 * The buckets are global rather than per chunk on purpose: a query 5 m from a chunk edge reaches
 * into the next chunk, and a per-chunk grid would silently miss those trees. Chunks are derived
 * lazily, and every entry point below derives the ones its query area touches before reading.
 *
 * All of it lives on the runtime, never in the state (invariant 5).
 */

import { CHUNK_CELLS, type Heightfield } from "../../terrain/field";
import { scatterChunk } from "../../terrain/scatter";
import type { SimContext } from "../context";
import { fellsTrees, type ZoneKindId } from "./types";
import { plantedOn, plantedTreeAt } from "./planting";
import { zoneCellAt, zoneCellSize, zoneSize } from "./grid";

/**
 * One canonical tree.
 *
 * Position and identity only. Scale, rotation and variant are drawn by the generator and are a
 * rendering concern — no rule reads them, so carrying them here would be state-shaped clutter that
 * two peers would then have to agree on for no benefit.
 */
export interface CanonicalTree {
  x: number;
  z: number;
  /** `chunkY * chunksPerAxis + chunkX`, matching the renderer's key. */
  chunkKey: number;
  /** Index in the chunk's full generator output, before striding or clearance. */
  index: number;
}

export interface TreeIndex {
  readonly chunksPerAxis: number;
  /** Derived chunks by key, each in canonical order. A key present means that chunk is done. */
  readonly chunks: Map<number, readonly CanonicalTree[]>;
  /** ZONE cell index (8 m) → the trees standing in it. Filled as chunks derive. */
  readonly byCell: Map<number, CanonicalTree[]>;
}

/**
 * Variant count passed to the generator.
 *
 * One, because the simulation does not care which model a tree is — and it does not have to, because
 * a candidate's six random draws happen unconditionally whichever count is passed, so POSITIONS are
 * independent of it. `scatter.test.ts` asserts that directly; without it, the renderer asking for
 * four variants and the simulation asking for one would be free to drift apart silently.
 */
const SIM_VARIANTS = 1;

export function createTreeIndex(ctx: SimContext): TreeIndex {
  return {
    chunksPerAxis: chunksPerAxisOf(ctx.field),
    chunks: new Map(),
    byCell: new Map(),
  };
}

/** Chunks along one axis. Exact by construction — `(size - 1)` is a multiple of `CHUNK_CELLS`. */
export function chunksPerAxisOf(field: Heightfield): number {
  return (field.size - 1) / CHUNK_CELLS;
}

/**
 * Zone cell index of a world position.
 *
 * ZONE cells, not nav cells, because `treesOnCells` is asked about a zone's own cell set — bucketing at
 * a different resolution than the caller indexes by would make every lookup a miss.
 */
export function cellIndexAt(ctx: SimContext, x: number, z: number): number {
  return zoneCellAt(ctx, x, z);
}

/**
 * Derive one chunk's trees if it has not been derived yet.
 *
 * Idempotent and memoised, so the cost of a settlement's four chunks is paid once per match rather
 * than once per command.
 */
export function deriveChunk(
  ctx: SimContext,
  index: TreeIndex,
  chunkX: number,
  chunkY: number,
): void {
  if (chunkX < 0 || chunkY < 0 || chunkX >= index.chunksPerAxis || chunkY >= index.chunksPerAxis) {
    return;
  }
  const key = chunkY * index.chunksPerAxis + chunkX;
  if (index.chunks.has(key)) return;

  const instances = scatterChunk({
    seed: ctx.seed,
    kind: "tree",
    size: ctx.size,
    cellSize: ctx.cellSize,
    density: ctx.treeDensity,
    variants: SIM_VARIANTS,
    chunkX,
    chunkY,
    chunkCells: CHUNK_CELLS,
    // Canonical density. The renderer thins by stride from this same set — see the header.
    spacingScale: 1,
  });

  const trees: CanonicalTree[] = [];
  for (let k = 0; k < instances.length; k++) {
    const instance = instances[k]!;
    const tree: CanonicalTree = { x: instance.x, z: instance.z, chunkKey: key, index: k };
    trees.push(tree);
    const cell = cellIndexAt(ctx, tree.x, tree.z);
    const bucket = index.byCell.get(cell);
    if (bucket) bucket.push(tree);
    else index.byCell.set(cell, [tree]);
  }
  index.chunks.set(key, trees);
}

/** Derive every chunk overlapping a world-space rectangle. */
export function deriveArea(
  ctx: SimContext,
  index: TreeIndex,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): void {
  const extent = CHUNK_CELLS * ctx.cellSize;
  const cx0 = Math.floor(minX / extent);
  const cx1 = Math.floor(maxX / extent);
  const cy0 = Math.floor(minZ / extent);
  const cy1 = Math.floor(maxZ / extent);
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) deriveChunk(ctx, index, cx, cy);
  }
}

/**
 * Is a canonical tree standing within `reach` metres of `(x, z)`?
 *
 * The rule behind both "a forager needs trees" and "a field needs none", so the two can never
 * disagree about what counts as a tree being there.
 */
export function treeWithin(
  ctx: SimContext,
  index: TreeIndex,
  x: number,
  z: number,
  reach: number,
  planted?: ReadonlySet<number>,
): boolean {
  // Planted trees first: the set lookup is cheaper than deriving a chunk, and a nursery is precisely the
  // case where the answer is likely to be yes. This is what makes a planted wood count as woodland —
  // legal to forage, illegal to plough — exactly as a natural one does.
  if (planted && planted.size > 0 && plantedWithin(ctx, planted, x, z, reach)) return true;

  deriveArea(ctx, index, x - reach, z - reach, x + reach, z + reach);

  // The neighbourhood is scanned on the ZONE grid, because that is what the buckets are keyed by. Half
  // the cell size means twice the span and four times the cells — a 20 m reach is 7 × 7 = 49 buckets
  // rather than 25 — but each holds a quarter as many trees, so the work is the same and only the loop
  // overhead grows. `sim/budget.test.ts` measures it.
  const step = zoneCellSize(ctx);
  const last = zoneSize(ctx) - 1;
  const stride = zoneSize(ctx);
  const span = Math.ceil(reach / step);
  const ci = Math.floor(x / step);
  const cj = Math.floor(z / step);
  const reach2 = reach * reach;

  for (let j = cj - span; j <= cj + span; j++) {
    if (j < 0 || j > last) continue;
    for (let i = ci - span; i <= ci + span; i++) {
      if (i < 0 || i > last) continue;
      const bucket = index.byCell.get(j * stride + i);
      if (!bucket) continue;
      for (const tree of bucket) {
        const dx = tree.x - x;
        const dz = tree.z - z;
        if (dx * dx + dz * dz <= reach2) return true;
      }
    }
  }
  return false;
}

/**
 * Is a PLANTED tree standing within `reach` of `(x, z)`?
 *
 * Walks the same zone-cell neighbourhood the scatter scan does, asking the planted set rather than a
 * bucket. A planted tree's position is a pure function of its cell (`zones/planting.ts`), so this needs
 * no index and no derivation.
 */
function plantedWithin(
  ctx: SimContext,
  planted: ReadonlySet<number>,
  x: number,
  z: number,
  reach: number,
): boolean {
  const step = zoneCellSize(ctx);
  const stride = zoneSize(ctx);
  const last = stride - 1;
  // One cell wider than the reach, because a sapling sits anywhere inside its cell rather than at a
  // corner — so a tree in the ring just outside can still be within reach of the point.
  const span = Math.ceil(reach / step) + 1;
  const ci = Math.floor(x / step);
  const cj = Math.floor(z / step);
  const reach2 = reach * reach;

  for (let j = cj - span; j <= cj + span; j++) {
    if (j < 0 || j > last) continue;
    for (let i = ci - span; i <= ci + span; i++) {
      if (i < 0 || i > last) continue;
      const cell = j * stride + i;
      if (!planted.has(cell)) continue;
      const tree = plantedTreeAt(ctx, cell);
      const dx = tree.x - x;
      const dz = tree.z - z;
      if (dx * dx + dz * dz <= reach2) return true;
    }
  }
  return false;
}

/**
 * Everything a felling zone may take from `cells`, in the order it takes it.
 *
 * **Natural trees first, then planted ones.** That ordering is the intuitive one — a lumberjack clears the
 * standing wood before touching the plantation — and it is also what lets the two be counted differently:
 * a felled natural tree is `Zone.count + 1`, because the scatter set is immutable and derived; a felled
 * planted tree is a cell removed from `state.planted`, because that set IS state and a removed tree is
 * simply gone. One counter and one list rather than two of either.
 */
export function fellableOn(
  ctx: SimContext,
  index: TreeIndex,
  planted: ReadonlySet<number>,
  cells: readonly number[],
): { natural: number; plantedCells: number[] } {
  return {
    natural: countTreesOnCells(ctx, index, cells),
    plantedCells: plantedOn(planted, cells),
  };
}

/**
 * Every canonical tree standing on one of `cells`, in canonical order.
 *
 * The order is the whole point: it is what makes "the first `n` are gone" a well-defined statement
 * that two peers reach independently. Ties cannot happen — a tree has exactly one `(chunkKey, index)`
 * — so the comparison needs no third key.
 *
 * `cells` is a zone's cell set, which is already ascending and deduplicated, but this does not rely
 * on that: it collects and then sorts, so a caller passing cells in any order gets the same answer.
 */
export function treesOnCells(
  ctx: SimContext,
  index: TreeIndex,
  cells: readonly number[],
): CanonicalTree[] {
  const found: CanonicalTree[] = [];
  if (cells.length === 0) return found;
  deriveCells(ctx, index, cells);

  for (const cell of cells) {
    const bucket = index.byCell.get(cell);
    if (!bucket) continue;
    for (const tree of bucket) found.push(tree);
  }
  found.sort((a, b) => (a.chunkKey === b.chunkKey ? a.index - b.index : a.chunkKey - b.chunkKey));
  return found;
}

/**
 * How many canonical trees stand on `cells`.
 *
 * Separate from `treesOnCells` because a count needs neither the array nor the sort, and this is the
 * question a working lumberjack asks — "is there anything left to fell" — while the ordered list is
 * only needed to decide WHICH tree goes. Sorting a few hundred trees per work cycle would be paying
 * for an answer nobody reads.
 */
export function countTreesOnCells(
  ctx: SimContext,
  index: TreeIndex,
  cells: readonly number[],
): number {
  if (cells.length === 0) return 0;
  deriveCells(ctx, index, cells);
  let total = 0;
  for (const cell of cells) total += index.byCell.get(cell)?.length ?? 0;
  return total;
}

/**
 * Which trees have been cut down, as chunk key → instance indices.
 *
 * The renderer's question, answered by the simulation's rule: a felling zone's gone trees are the
 * FIRST `count` of its own trees in canonical order (ADR 0028). Returning the generator's `(chunk,
 * index)` identity rather than positions is what makes the tree that vanishes on one peer provably the
 * tree that vanished on the other — no float comparison, no tolerance.
 *
 * Every zone in the state, not one player's: a wood being cut is the world changing, and a stump that
 * appeared only for its owner would be two clients disagreeing about the terrain. Whether it can be
 * SEEN is the fog's business, which is a separate filter over a shared truth.
 */
export function felledTrees(
  state: { zones: readonly { kind: number; cells: readonly number[]; count: number }[] },
  runtime: { ctx: SimContext; trees: TreeIndex },
): Map<number, Set<number>> {
  const gone = new Map<number, Set<number>>();
  for (const zone of state.zones) {
    if (zone.count <= 0 || !fellsTrees(zone.kind as ZoneKindId)) continue;
    const trees = treesOnCells(runtime.ctx, runtime.trees, zone.cells);
    const taken = zone.count < trees.length ? zone.count : trees.length;
    for (let k = 0; k < taken; k++) {
      const tree = trees[k]!;
      const set = gone.get(tree.chunkKey);
      if (set) set.add(tree.index);
      else gone.set(tree.chunkKey, new Set([tree.index]));
    }
  }
  return gone;
}

/**
 * How many trees a deforestation zone has left to fell — natural AND planted.
 *
 * `felled` counts only the NATURAL ones taken, so it is clamped against the natural total: a zone whose
 * trees were re-derived smaller (a density brush in the editor) must report zero rather than a negative
 * count a job loop would treat as work available. The planted cells are simply added, because every cell
 * still in the list is a tree still standing.
 */
export function treesLeft(
  ctx: SimContext,
  index: TreeIndex,
  cells: readonly number[],
  felled: number,
  planted?: ReadonlySet<number>,
): number {
  const total = countTreesOnCells(ctx, index, cells);
  const natural = total > felled ? total - felled : 0;
  return natural + (planted ? plantedOn(planted, cells).length : 0);
}

/**
 * Derive every chunk a cell set touches.
 *
 * By bounding box rather than per cell: a zone is a few hundred cells inside a handful of chunks, so
 * one rectangle covers them in four `deriveChunk` calls instead of several hundred Map lookups.
 */
function deriveCells(ctx: SimContext, index: TreeIndex, cells: readonly number[]): void {
  const stride = zoneSize(ctx);
  let minI = stride;
  let minJ = stride;
  let maxI = 0;
  let maxJ = 0;
  for (const cell of cells) {
    const i = cell % stride;
    const j = (cell - i) / stride;
    if (i < minI) minI = i;
    if (i > maxI) maxI = i;
    if (j < minJ) minJ = j;
    if (j > maxJ) maxJ = j;
  }
  const step = zoneCellSize(ctx);
  deriveArea(ctx, index, minI * step, minJ * step, maxI * step, maxJ * step);
}
