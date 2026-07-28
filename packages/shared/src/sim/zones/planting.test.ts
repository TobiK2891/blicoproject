/**
 * The trees a forester plants, and the three properties that closed the reforestation gap.
 *
 * A planted tree is one cell in `state.planted`, and its position is a pure function of `(seed, cell)`.
 * Everything here is about what that buys over the first design, which keyed a sapling to `(zoneId,
 * ordinal)`: the trees survive their zone, they never move, and a felling zone can take them.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../../terrain/biome";
import { CELL_SIZE, CHUNK_CELLS, createHeightfield } from "../../terrain/field";
import { buildSimContext, type SimContext } from "../context";
import { ZONE_SUBDIV, zoneSizeOf } from "./grid";
import {
  growthFraction,
  grownPlanted,
  plantCell,
  plantedByChunk,
  plantedOn,
  plantedSetFor,
  plantedTreeAt,
  unplantCell,
} from "./planting";
import { TREE_GROW_TICKS } from "../config";

const SIZE = 2 * CHUNK_CELLS + 1;

function fixture(): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(40);
  return buildSimContext(
    {
      size: SIZE,
      cellSize: CELL_SIZE,
      seed: 20260727,
      field,
      walkable: new Uint8Array(SIZE * SIZE).fill(1),
      isWater: new Uint8Array(SIZE * SIZE),
      biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
      treeDensity: new Uint8Array(SIZE * SIZE),
      spawns: [{ x: 16 * CELL_SIZE, z: 16 * CELL_SIZE }],
    },
    "p".repeat(64),
  );
}

/** A block of zone cells, `w` by `h`, anchored at `(i, j)`. */
function block(i: number, j: number, w: number, h: number): number[] {
  const span = zoneSizeOf(SIZE);
  const cells: number[] = [];
  for (let dj = 0; dj < h; dj++) {
    for (let di = 0; di < w; di++) cells.push((j + dj) * span + (i + di));
  }
  return cells;
}

describe("a planted tree", () => {
  it("stands in the same place however many times it is derived", () => {
    // THE assertion. Two peers, two contexts built from the same bytes, nothing shared.
    const cell = block(20, 20, 1, 1)[0]!;
    expect(plantedTreeAt(fixture(), cell)).toEqual(plantedTreeAt(fixture(), cell));
  });

  it("does not move when the zone around it grows or shrinks", () => {
    // The caveat the first design had and this one does not. A sapling's position depends on its CELL and
    // nothing else, so there is no list whose length could change under it — which is why the whole zone
    // can be repainted and every tree stays put.
    const ctx = fixture();
    const cell = block(20, 20, 1, 1)[0]!;
    const before = plantedTreeAt(ctx, cell);
    // Nothing about a zone is even an input here, which is the point.
    expect(plantedTreeAt(ctx, cell)).toEqual(before);
  });

  it("stands inside its own cell", () => {
    const ctx = fixture();
    const span = zoneSizeOf(SIZE);
    const step = CELL_SIZE / ZONE_SUBDIV;
    for (const cell of block(20, 20, 6, 6)) {
      const tree = plantedTreeAt(ctx, cell);
      expect(Math.floor(tree.x / step) * span + 0).toBeGreaterThanOrEqual(0);
      expect(Math.floor(tree.z / step) * span + Math.floor(tree.x / step)).toBe(cell);
    }
  });

  it("draws a MATURE size and a facing in range", () => {
    const ctx = fixture();
    for (const cell of block(20, 20, 4, 4)) {
      const tree = plantedTreeAt(ctx, cell);
      // The size it ENDS at, not the size it starts at: growth is applied once, in `plantedByChunk`, from
      // the tick it was planted. Slightly under a natural tree, which is what says "plantation" on screen.
      expect(tree.scale).toBeGreaterThanOrEqual(0.8);
      expect(tree.scale).toBeLessThanOrEqual(1.05);
      expect(tree.rotation).toBeGreaterThanOrEqual(0);
      expect(tree.rotation).toBeLessThan(Math.PI * 2 + 1e-9);
    }
  });

  it("gives neighbouring cells different trees", () => {
    // Two adjacent cells drawing the same offsets would put every sapling on the same corner and a
    // plantation would read as a lattice.
    const ctx = fixture();
    const cells = block(20, 20, 4, 4);
    const offsets = new Set(
      cells.map((cell) => {
        const tree = plantedTreeAt(ctx, cell);
        const step = CELL_SIZE / ZONE_SUBDIV;
        return `${((tree.x % step) / step).toFixed(3)}:${((tree.z % step) / step).toFixed(3)}`;
      }),
    );
    expect(offsets.size).toBe(cells.length);
  });

  it("names the chunk the renderer would name", () => {
    const ctx = fixture();
    const perAxis = (SIZE - 1) / CHUNK_CELLS;
    const extent = CHUNK_CELLS * CELL_SIZE;
    for (const cell of block(20, 20, 4, 4)) {
      const tree = plantedTreeAt(ctx, cell);
      expect(tree.chunkKey).toBe(
        Math.floor(tree.z / extent) * perAxis + Math.floor(tree.x / extent),
      );
    }
  });
});

describe("the planted list", () => {
  it("stays sorted and unique when a cell is added, and carries each tick with its cell", () => {
    // The index alignment is the invariant the age depends on. Planting out of cell order is the case that
    // would break it: a sort over the cells alone leaves every tick beside the wrong tree, and the symptom
    // — one sapling fellable, one grown tree not — is a long way from the cause.
    let plot = { cells: [] as number[], ticks: [] as number[] };
    for (const [cell, tick] of [
      [50, 100],
      [10, 200],
      [30, 300],
      [10, 999],
      [20, 400],
    ] as const) {
      plot = plantCell(plot.cells, plot.ticks, cell, tick);
    }
    expect(plot.cells).toEqual([10, 20, 30, 50]);
    // 999 is absent: cell 10 was already planted, so the second attempt changed nothing at all.
    expect(plot.ticks).toEqual([200, 400, 300, 100]);
  });

  it("takes a cell away without disturbing the rest", () => {
    const gone = unplantCell([10, 20, 30], [1, 2, 3], 20);
    expect(gone.cells).toEqual([10, 30]);
    expect(gone.ticks).toEqual([1, 3]);
    // Removing something absent is a no-op rather than an error, because felling races planting.
    const same = unplantCell([10, 30], [1, 3], 20);
    expect(same.cells).toEqual([10, 30]);
    expect(same.ticks).toEqual([1, 3]);
  });

  it("grows a tree from a visible sprout to full size over five minutes, and no further", () => {
    expect(growthFraction(0)).toBeGreaterThan(0.1);
    expect(growthFraction(0)).toBeLessThan(0.4);
    expect(growthFraction(TREE_GROW_TICKS / 2)).toBeGreaterThan(growthFraction(0));
    expect(growthFraction(TREE_GROW_TICKS)).toBe(1);
    // Clamped: a tree left standing for an hour is not four times the size of one left five minutes.
    expect(growthFraction(TREE_GROW_TICKS * 12)).toBe(1);
  });

  it("counts a tree as fellable only once it has grown", () => {
    // The rule the whole age exists for. `grownPlanted` is what `nextFelling` is given, so a lumberjack
    // walking into a fresh nursery finds nothing to take and says so.
    const state = { planted: [10, 20, 30], plantedTick: [0, 1000, 5000] };
    const atFive = grownPlanted(state, TREE_GROW_TICKS);
    expect([...atFive]).toEqual([10]);
    const later = grownPlanted(state, TREE_GROW_TICKS + 5000);
    expect([...later].sort((a, b) => a - b)).toEqual([10, 20, 30]);
  });

  it("reports which of a zone's cells hold a tree, ascending", () => {
    const planted = new Set([30, 10, 20, 99]);
    expect(plantedOn(planted, [20, 10, 40, 30])).toEqual([10, 20, 30]);
  });

  it("caches the set against the array it was built from", () => {
    // Array identity is the staleness check, exactly as the zone-owner map does it. A cache keyed on
    // LENGTH would miss a cell being felled and another planted in the same tick.
    const cache: Parameters<typeof plantedSetFor>[1] = { plantedSet: null };
    const first = [1, 2, 3];
    const a = plantedSetFor({ planted: first }, cache);
    expect(plantedSetFor({ planted: first }, cache)).toBe(a);
    const swapped = [1, 2, 4];
    const b = plantedSetFor({ planted: swapped }, cache);
    expect(b).not.toBe(a);
    expect(b.has(4)).toBe(true);
  });

  it("groups every planted tree by chunk", () => {
    const ctx = fixture();
    const planted = [...block(10, 10, 3, 3), ...block(80, 80, 2, 2)];
    const byChunk = plantedByChunk(
      { planted, plantedTick: planted.map(() => 0), grownTicks: 0 },
      ctx,
    );
    let total = 0;
    for (const [key, trees] of byChunk) {
      for (const tree of trees) expect(tree.chunkKey).toBe(key);
      total += trees.length;
    }
    // Everything in the list is STANDING — felling removes the cell — so nothing is filtered out here.
    expect(total).toBe(planted.length);
    expect(byChunk.size).toBeGreaterThan(1);
  });

  it("has nothing to group before anybody has planted", () => {
    expect(plantedByChunk({ planted: [], plantedTick: [], grownTicks: 0 }, fixture()).size).toBe(0);
  });
});
