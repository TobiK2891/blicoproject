/**
 * The saplings a reforestation zone has put in the ground.
 *
 * ## One counter, `count` positions
 *
 * A Reforestation zone stores how many trees have been planted and nothing about where. Sapling `k` is
 * a pure function of `(seed, zoneId, k)` and the zone's cell list, exactly as a felled tree is the
 * `k`-th canonical tree of its zone (ADR 0028) — so invariant 5 holds for planting the same way it holds
 * for felling, and two peers grow the same wood without exchanging a byte about it.
 *
 * ## The price, which is the same price felling pays
 *
 * The cell a sapling stands in is chosen out of the zone's own cell list, so EXTENDING a zone that has
 * already been planted reshuffles which cell each sapling landed in and the young trees appear to move.
 * That is the honest cost of not storing a position per tree, it is bounded to the moment of a paint,
 * and `types.ts` records the identical caveat for felling. Erasing a reforestation zone forgets its
 * saplings entirely, because the counter was the only record of them.
 *
 * ## What a sapling is NOT
 *
 * It is not a canonical tree. `treeWithin` does not see it, so planting does not turn ground into
 * foraging ground and does not make a field illegal; and `treesLeft` does not count it, so a
 * deforestation zone cannot fell one. Reforestation therefore puts visible trees back into the world
 * without yet closing the loop that would make wood renewable — stated here rather than implied, because
 * "planting exists" and "wood is renewable" are different claims and only the first one is true today.
 */

import { CHUNK_CELLS } from "../../terrain/field";
import { SALT_PLANTING, streamRng } from "../../terrain/rng";
import type { SimContext } from "../context";
import { zoneCellSize, zoneSize } from "./grid";
import { plantsTrees, type ZoneKindId } from "./types";

/**
 * A planted sapling.
 *
 * Carries the two rendering draws — a yaw and a size — because they come out of the same stream as the
 * position and re-deriving them anywhere else would be a second stream to keep in step. No rule reads
 * either; a zone's `count` is the whole of what the simulation knows.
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
  /** Ordinal within its own zone, ascending. Its identity. */
  index: number;
}

/**
 * Size range of a sapling, as a fraction of a grown tree's height.
 *
 * Small enough to read as young at a glance and not so small it disappears into the grass. They do not
 * grow: a tree that changed size over time would need either an age per tree (invariant 5) or a size
 * derived from the tick, which would make the renderer's picture depend on when you looked at it.
 */
const SAPLING_MIN = 0.3;
const SAPLING_MAX = 0.5;

/**
 * Margin kept from a cell's edge, as a fraction of the cell.
 *
 * So a sapling stands inside the cell it belongs to rather than on its boundary, where it would look
 * like it belonged to the neighbour — and where erasing one cell would leave a tree standing in the gap.
 */
const CELL_INSET = 0.15;

/** Every sapling a reforestation zone holds, in planting order. Empty for any other kind. */
export function plantedTrees(
  ctx: SimContext,
  zone: { id: number; kind: number; cells: readonly number[]; count: number },
): PlantedTree[] {
  const out: PlantedTree[] = [];
  if (!plantsTrees(zone.kind as ZoneKindId)) return out;
  if (zone.count <= 0 || zone.cells.length === 0) return out;

  const span = zoneSize(ctx);
  const step = zoneCellSize(ctx);
  const perAxis = (ctx.size - 1) / CHUNK_CELLS;
  const chunkExtent = CHUNK_CELLS * ctx.cellSize;

  for (let k = 0; k < zone.count; k++) {
    // One stream per sapling rather than one per zone advanced `count` times: a zone that gains a
    // sapling must not redraw the ones already standing, and a per-index stream is what guarantees it.
    const rng = streamRng(ctx.seed, SALT_PLANTING, zone.id, k);
    // Hashed rather than `k % length`, which would fill the zone's lowest cells first and leave a
    // planting zone looking like a hedge along one edge.
    const cell = zone.cells[Math.floor(rng() * zone.cells.length)]!;
    const zi = cell % span;
    const zj = (cell - zi) / span;
    const x = (zi + CELL_INSET + rng() * (1 - 2 * CELL_INSET)) * step;
    const z = (zj + CELL_INSET + rng() * (1 - 2 * CELL_INSET)) * step;
    const rotation = rng() * Math.PI * 2;
    const scale = SAPLING_MIN + rng() * (SAPLING_MAX - SAPLING_MIN);

    let cx = Math.floor(x / chunkExtent);
    let cy = Math.floor(z / chunkExtent);
    if (cx < 0) cx = 0;
    else if (cx > perAxis - 1) cx = perAxis - 1;
    if (cy < 0) cy = 0;
    else if (cy > perAxis - 1) cy = perAxis - 1;

    out.push({ x, z, rotation, scale, chunkKey: cy * perAxis + cx, index: k });
  }
  return out;
}

/**
 * Every sapling in the match, grouped by renderer chunk.
 *
 * Every player's zones, not one player's — for the reason `felledTrees` gives: a wood that has been
 * replanted is the world having changed, and a tree that appeared only for its owner would be two
 * clients disagreeing about the terrain. The fog decides whether it can be SEEN.
 */
export function plantedByChunk(
  state: {
    zones: readonly { id: number; kind: number; cells: readonly number[]; count: number }[];
  },
  ctx: SimContext,
): Map<number, PlantedTree[]> {
  const byChunk = new Map<number, PlantedTree[]>();
  for (const zone of state.zones) {
    for (const tree of plantedTrees(ctx, zone)) {
      const list = byChunk.get(tree.chunkKey);
      if (list) list.push(tree);
      else byChunk.set(tree.chunkKey, [tree]);
    }
  }
  return byChunk;
}
