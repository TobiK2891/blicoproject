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
 * ## And now they grow
 *
 * The first two designs both had "a planted tree never grows" as a documented price, because a size that
 * changed with time needs an age and an age is per-tree state. `state.plantedTick` pays it: one integer
 * per cell, written once, index-aligned with `planted`. What it buys is not decoration — a lumberjack
 * cannot fell a sapling (`grownPlanted`), so five minutes of growth is the cadence a managed wood runs at.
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

import { TREE_GROW_TICKS } from "../config";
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
  /** Height multiplier against a natural tree. `plantedByChunk` scales it by the tree's age. */
  scale: number;
  /** `chunkY * chunksPerAxis + chunkX`, matching the renderer's key. */
  chunkKey: number;
  /** The zone cell it stands in. Its identity, and the only thing stored. */
  cell: number;
}

/**
 * Size range of a MATURE planted tree, as a fraction of a natural one's height.
 *
 * These were 0.3–0.5 when a planted tree never grew, and that was the documented price of having no age
 * per tree: a plantation stayed a field of saplings for ever. Now that the tick it was planted IS stored,
 * the range is what the tree ends up as — close to a natural tree's, so a replanted wood reads as a wood
 * and a lumberjack's second pass over it looks like the same work as the first.
 *
 * Deliberately still under 1: a plantation is younger than the forest around it, and the slight
 * difference in height is the only thing on screen that says which is which.
 */
const MATURE_MIN = 0.8;
const MATURE_MAX = 1.05;

/**
 * How big a tree is the moment it is planted, as a fraction of its mature size.
 *
 * A quarter, not nothing. A tree scaled to zero is an invisible tree, and the forester's work would then
 * have no visible result for five minutes.
 */
const SPROUT_FRACTION = 0.25;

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
  const scale = MATURE_MIN + rng() * (MATURE_MAX - MATURE_MIN);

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
  state: { planted: readonly number[]; plantedTick: readonly number[]; grownTicks: number },
  ctx: SimContext,
): Map<number, PlantedTree[]> {
  const byChunk = new Map<number, PlantedTree[]>();
  for (let k = 0; k < state.planted.length; k++) {
    const cell = state.planted[k]!;
    const tree = plantedTreeAt(ctx, cell);
    // The ONE place growth is applied. `plantedTreeAt` returns the tree at full size, because every other
    // caller wants its position and none of them wants its age — and a growth factor threaded through all
    // of them would be a parameter that mattered in one place and had to be passed in six.
    const grown = growthFraction(state.grownTicks - (state.plantedTick[k] ?? 0));
    const sized: PlantedTree = { ...tree, scale: tree.scale * grown };
    const list = byChunk.get(tree.chunkKey);
    if (list) list.push(sized);
    else byChunk.set(tree.chunkKey, [sized]);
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

/**
 * The two arrays that ARE the plantation, kept index-aligned.
 *
 * Returned together by `plantCell` and `unplantCell` so a caller cannot update one and forget the other.
 * That is the whole reason this shape exists: a drift between them would not crash, it would age the
 * wrong tree — and the symptom, a fellable sapling next to an unfellable grown tree, is a long way from
 * the cause.
 */
export interface Plantation {
  cells: number[];
  ticks: number[];
}

/** Add a cell, with the tick it was planted. Returns NEW arrays; the caller replaces the state. */
export function plantCell(
  planted: readonly number[],
  plantedTick: readonly number[],
  cell: number,
  tick: number,
): Plantation {
  if (planted.includes(cell)) return { cells: planted.slice(), ticks: plantedTick.slice() };
  // Inserted in cell order rather than appended and sorted, because the tick has to travel with its cell.
  // A sort over `cells` alone would silently shuffle the two apart.
  const cells: number[] = [];
  const ticks: number[] = [];
  let placed = false;
  for (let k = 0; k < planted.length; k++) {
    const entry = planted[k]!;
    if (!placed && cell < entry) {
      cells.push(cell);
      ticks.push(tick);
      placed = true;
    }
    cells.push(entry);
    ticks.push(plantedTick[k] ?? 0);
  }
  if (!placed) {
    cells.push(cell);
    ticks.push(tick);
  }
  return { cells, ticks };
}

/** Remove a cell and its tick. Returns NEW arrays. */
export function unplantCell(
  planted: readonly number[],
  plantedTick: readonly number[],
  cell: number,
): Plantation {
  const cells: number[] = [];
  const ticks: number[] = [];
  for (let k = 0; k < planted.length; k++) {
    if (planted[k] === cell) continue;
    cells.push(planted[k]!);
    ticks.push(plantedTick[k] ?? 0);
  }
  return { cells, ticks };
}

/**
 * How grown a tree of this age is, as a fraction of its mature size.
 *
 * Linear from a visible sprout to full size over `TREE_GROW_TICKS`. Linear rather than eased because the
 * five minutes is a RULE — a lumberjack cannot touch the tree until it is done — and an ease would make
 * the moment it becomes fellable look like a different moment than the moment it stops growing.
 *
 * Starts at a quarter rather than at nothing: a tree scaled to zero is an invisible tree, and a forester
 * who has just planted should leave something behind that the player can see.
 */
export function growthFraction(age: number): number {
  if (age >= TREE_GROW_TICKS) return 1;
  if (age <= 0) return SPROUT_FRACTION;
  return SPROUT_FRACTION + (1 - SPROUT_FRACTION) * (age / TREE_GROW_TICKS);
}

/**
 * The planted cells whose trees have finished growing.
 *
 * The set a FELLING zone is allowed to draw on — `nextFelling` and `treesLeft` take this, never the full
 * planted set, which is what makes "five minutes to grow" a rule rather than a look. Everything else
 * (`treeWithin`, a nursery's own occupancy, the zone validity rules) uses the full set on purpose: a
 * sapling is a tree in the ground from the moment it is planted, so it makes ground foragable and blocks
 * a field immediately.
 *
 * `now` is `GameState.grownTicks`, not `tick`. On the relay tick a plantation would go on maturing through
 * a pause, which is the defect this clock was introduced to fix.
 *
 * Not memoised, unlike `plantedSetFor`: the answer changes with the CLOCK rather than with the array, so
 * an identity cache would be wrong and a tick-keyed one would be rebuilt every tick anyway. It is asked
 * twice per felling cycle — about once every forty-five seconds per lumberjack — over a list bounded by
 * a nursery's cells.
 */
export function grownPlanted(
  state: { planted: readonly number[]; plantedTick: readonly number[] },
  now: number,
): Set<number> {
  const out = new Set<number>();
  for (let k = 0; k < state.planted.length; k++) {
    if (now - (state.plantedTick[k] ?? 0) >= TREE_GROW_TICKS) out.add(state.planted[k]!);
  }
  return out;
}
