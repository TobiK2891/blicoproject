/**
 * The trees a forester has put in the ground.
 *
 * ## A planted tree belongs to the LAND, not to the zone
 *
 * This is the second design, and the first one is worth stating because the difference is the whole
 * point. A nursery used to store `count` and sapling `k` was a function of `(seed, zoneId, k)`. That was
 * cheap and it could not close the loop: erasing the nursery forgot its trees, a felling zone could not
 * consume one (zones cannot overlap, so a nursery's cells are never a wood's cells), and extending a
 * nursery reshuffled every sapling in it because the cell was chosen out of a list whose length changed.
 *
 * So a planted tree is now **one zone cell in `state.planted`**, and its position is a function of
 * `(seed, cell)`. Three consequences fall out of that one change, and each of them was a gap:
 *
 * - **It survives its zone.** Erase the nursery, paint a Deforestation zone over the same ground, and the
 *   trees are there to fell. That is wood being renewable.
 * - **`treeWithin` sees it.** A planted wood therefore turns ground into legal foraging ground and makes
 *   it illegal for a field, exactly as a natural wood does.
 * - **Nothing reshuffles.** A sapling's position depends on the cell it stands in and nothing else, so
 *   growing or trimming a nursery leaves every tree in it where it was.
 *
 * ## Why storing this is not a breach of invariant 5
 *
 * "Nothing derivable is stored." Where a forester has been is not derivable: it is path-dependent over
 * the whole match, the same argument `PlayerState.explored` makes. What IS derived, and therefore not
 * stored, is every sapling's position, rotation and size.
 *
 * One tree per cell, which makes the whole thing a sorted cell list — so it deduplicates, run-length
 * encodes and checksums exactly as `Zone.cells` already does. At 8 m cells that is denser than a natural
 * forest's ~13 m spacing, which reads correctly for a plantation and is the reason the cap is per cell
 * rather than a number a player has to think about.
 */

import { CHUNK_CELLS } from "../../terrain/field";
import { SALT_PLANTING, streamRng } from "../../terrain/rng";
import type { SimContext } from "../context";
import { zoneCellSize, zoneSize } from "./grid";

/**
 * A planted sapling.
 *
 * Carries the two rendering draws — a yaw and a size — because they come out of the same stream as the
 * position and re-deriving them anywhere else would be a second stream to keep in step. No rule reads
 * either; the cell is the whole of what the simulation knows.
 */
export interface PlantedTree {
  x: number;
  z: number;
  /** Yaw in radians. */
  rotation: number;
  /** Height multiplier against a grown tree — see `SAPLING_MIN`. */
  scale: number;
  /** `chunkY * chunksPerAxis + chunkX`, matching the renderer's key. */
  chunkKey: number;
  /** The zone cell it stands in. Its identity, and the only thing stored. */
  cell: number;
}

/**
 * Size range of a sapling, as a fraction of a grown tree's height.
 *
 * Small enough to read as young at a glance and not so small it disappears into the grass. They do not
 * grow: a tree that changed size over time would need either an age per tree (invariant 5) or a size
 * derived from the tick, which would make the picture depend on when you looked at it.
 */
const SAPLING_MIN = 0.3;
const SAPLING_MAX = 0.5;

/**
 * Margin kept from a cell's edge, as a fraction of the cell.
 *
 * So a sapling stands inside the cell it belongs to rather than on its boundary, where it would look like
 * it belonged to the neighbour — and where felling it would leave a tree standing in the gap.
 */
const CELL_INSET = 0.15;

/** The sapling standing in one zone cell. Pure in `(seed, cell)`, so it never moves. */
export function plantedTreeAt(ctx: SimContext, cell: number): PlantedTree {
  const span = zoneSize(ctx);
  const step = zoneCellSize(ctx);
  const zi = cell % span;
  const zj = (cell - zi) / span;

  const rng = streamRng(ctx.seed, SALT_PLANTING, cell);
  const x = (zi + CELL_INSET + rng() * (1 - 2 * CELL_INSET)) * step;
  const z = (zj + CELL_INSET + rng() * (1 - 2 * CELL_INSET)) * step;
  const rotation = rng() * Math.PI * 2;
  const scale = SAPLING_MIN + rng() * (SAPLING_MAX - SAPLING_MIN);

  const perAxis = (ctx.size - 1) / CHUNK_CELLS;
  const chunkExtent = CHUNK_CELLS * ctx.cellSize;
  let cx = Math.floor(x / chunkExtent);
  let cy = Math.floor(z / chunkExtent);
  if (cx < 0) cx = 0;
  else if (cx > perAxis - 1) cx = perAxis - 1;
  if (cy < 0) cy = 0;
  else if (cy > perAxis - 1) cy = perAxis - 1;

  return { x, z, rotation, scale, chunkKey: cy * perAxis + cx, cell };
}

/**
 * Which of `cells` hold a planted tree, ascending.
 *
 * The intersection of a zone's cells with the world's planted set — which is what a felling zone asks in
 * order to know what it can take, and what a nursery's panel row asks in order to say how many are in.
 */
export function plantedOn(planted: ReadonlySet<number>, cells: readonly number[]): number[] {
  const out: number[] = [];
  for (const cell of cells) if (planted.has(cell)) out.push(cell);
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Every planted tree in the match, grouped by renderer chunk.
 *
 * Everything in `state.planted` is STANDING — felling removes the cell rather than counting it — so this
 * needs no felled filter, which is the simplification that came free with tying a tree to its cell.
 *
 * Every player's, not one player's: a wood that has been replanted is the world having changed, and a
 * tree that appeared only for its owner would be two clients disagreeing about the terrain. Whether it
 * can be SEEN is the fog's business.
 */
export function plantedByChunk(
  state: { planted: readonly number[] },
  ctx: SimContext,
): Map<number, PlantedTree[]> {
  const byChunk = new Map<number, PlantedTree[]>();
  for (const cell of state.planted) {
    const tree = plantedTreeAt(ctx, cell);
    const list = byChunk.get(tree.chunkKey);
    if (list) list.push(tree);
    else byChunk.set(tree.chunkKey, [tree]);
  }
  return byChunk;
}

/**
 * The planted cells as a set, memoised against the array it was built from.
 *
 * Array identity is the staleness check, exactly as `zoneMapFor` does it — every command that plants or
 * fells replaces `state.planted` rather than mutating it, so a changed set cannot go unnoticed. The set
 * exists because `treeWithin` asks "is this cell planted" once per cell of a neighbourhood, and a linear
 * scan of a few hundred planted cells per question would put a brush stroke into the tens of milliseconds.
 */
export function plantedSetFor(
  state: { planted: readonly number[] },
  cache: {
    plantedSet: {
      readonly cells: ReadonlySet<number>;
      readonly builtFrom: readonly number[];
    } | null;
  },
): ReadonlySet<number> {
  if (cache.plantedSet && cache.plantedSet.builtFrom === state.planted)
    return cache.plantedSet.cells;
  cache.plantedSet = { cells: new Set(state.planted), builtFrom: state.planted };
  return cache.plantedSet.cells;
}

/** Add a cell to a sorted, unique planted list. Returns a NEW array; the caller replaces the state. */
export function plantCell(planted: readonly number[], cell: number): number[] {
  if (planted.includes(cell)) return planted.slice();
  const out = planted.slice();
  out.push(cell);
  out.sort((a, b) => a - b);
  return out;
}

/** Remove a cell from a sorted planted list. Returns a NEW array. */
export function unplantCell(planted: readonly number[], cell: number): number[] {
  const out: number[] = [];
  for (const entry of planted) if (entry !== cell) out.push(entry);
  return out;
}
