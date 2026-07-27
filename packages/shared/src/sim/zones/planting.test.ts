/**
 * The saplings a nursery plants, and the property that lets two peers grow the same wood.
 *
 * A reforestation zone stores one integer. Where its trees stand is a pure function of
 * `(seed, zoneId, ordinal)` and the zone's cells, so most of this file is about that function giving the
 * same answer twice — and about the one case where it deliberately does not.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../../terrain/biome";
import { CELL_SIZE, CHUNK_CELLS, createHeightfield } from "../../terrain/field";
import { buildSimContext, type SimContext } from "../context";
import { ZONE_SUBDIV, zoneSizeOf } from "./grid";
import { plantedByChunk, plantedTrees } from "./planting";
import { ZoneKind } from "./types";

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

function nursery(count: number, cells = block(20, 20, 6, 6)) {
  return { id: 3, kind: ZoneKind.Reforestation, cells, count };
}

describe("planted saplings", () => {
  it("gives two independent derivations the same trees", () => {
    // THE assertion. Two peers, two contexts built from the same bytes, nothing shared.
    const a = plantedTrees(fixture(), nursery(12));
    const b = plantedTrees(fixture(), nursery(12));
    expect(a).toHaveLength(12);
    expect(a).toEqual(b);
  });

  it("does not move the saplings already standing when one more goes in", () => {
    // A per-ordinal stream rather than one stream advanced `count` times, which is what makes this hold.
    // Without it a whole wood would visibly rearrange itself every ninety seconds.
    const before = plantedTrees(fixture(), nursery(5));
    const after = plantedTrees(fixture(), nursery(6));
    expect(after.slice(0, 5)).toEqual(before);
    expect(after).toHaveLength(6);
  });

  it("stands every sapling inside a cell the zone actually holds", () => {
    const ctx = fixture();
    const cells = block(20, 20, 6, 6);
    const owned = new Set(cells);
    const span = zoneSizeOf(SIZE);
    const step = CELL_SIZE / ZONE_SUBDIV;
    for (const tree of plantedTrees(ctx, nursery(40, cells))) {
      const zi = Math.floor(tree.x / step);
      const zj = Math.floor(tree.z / step);
      expect(owned.has(zj * span + zi), `sapling at ${tree.x},${tree.z} escaped its zone`).toBe(
        true,
      );
    }
  });

  it("spreads them over the zone instead of filling one corner", () => {
    // Cells are hashed, not walked in order. Walking would put the first dozen saplings in the lowest
    // row and make a nursery look like a hedge along one edge.
    const trees = plantedTrees(fixture(), nursery(30));
    const distinct = new Set(trees.map((tree) => `${Math.floor(tree.x)}:${Math.floor(tree.z)}`));
    expect(distinct.size).toBeGreaterThan(20);
    const rows = new Set(trees.map((tree) => Math.floor(tree.z / (CELL_SIZE / ZONE_SUBDIV))));
    expect(rows.size).toBeGreaterThan(2);
  });

  it("draws a size and a facing for each, in the sapling range", () => {
    for (const tree of plantedTrees(fixture(), nursery(20))) {
      expect(tree.scale).toBeGreaterThanOrEqual(0.3);
      expect(tree.scale).toBeLessThanOrEqual(0.5);
      expect(tree.rotation).toBeGreaterThanOrEqual(0);
      expect(tree.rotation).toBeLessThan(Math.PI * 2 + 1e-9);
    }
  });

  it("names the chunk the renderer would name", () => {
    const ctx = fixture();
    const perAxis = (SIZE - 1) / CHUNK_CELLS;
    const extent = CHUNK_CELLS * CELL_SIZE;
    for (const tree of plantedTrees(ctx, nursery(20))) {
      const cx = Math.floor(tree.x / extent);
      const cy = Math.floor(tree.z / extent);
      expect(tree.chunkKey).toBe(cy * perAxis + cx);
    }
  });

  it("plants nothing for a zone that is not a nursery, and nothing at zero", () => {
    const ctx = fixture();
    expect(plantedTrees(ctx, { ...nursery(9), kind: ZoneKind.Deforestation })).toEqual([]);
    expect(plantedTrees(ctx, { ...nursery(9), kind: ZoneKind.Foraging })).toEqual([]);
    expect(plantedTrees(ctx, nursery(0))).toEqual([]);
    expect(plantedTrees(ctx, nursery(4, []))).toEqual([]);
  });

  it("rearranges a nursery that is extended — the documented price of not storing positions", () => {
    // Stated as a test rather than only in a comment, because it is the one place the derivation is NOT
    // stable and somebody will eventually read that as a bug. The cell is chosen out of the zone's own
    // cell list, so a longer list is a different draw. It can only happen on a paint, never during work.
    const ctx = fixture();
    const small = plantedTrees(ctx, nursery(8, block(20, 20, 6, 6)));
    const grown = plantedTrees(ctx, nursery(8, block(20, 20, 8, 8)));
    expect(grown).toHaveLength(8);
    expect(grown).not.toEqual(small);
  });

  it("groups every zone's saplings by chunk, whoever owns them", () => {
    // Every player's, like `felledTrees`: a replanted wood is the world changing, and a tree that only
    // its owner could see would be two clients disagreeing about the terrain.
    const ctx = fixture();
    const state = {
      zones: [
        nursery(6, block(10, 10, 4, 4)),
        { id: 7, kind: ZoneKind.Reforestation, cells: block(80, 80, 4, 4), count: 4 },
        { id: 9, kind: ZoneKind.Deforestation, cells: block(40, 40, 4, 4), count: 5 },
      ],
    };
    const byChunk = plantedByChunk(state, ctx);
    let total = 0;
    for (const [key, trees] of byChunk) {
      expect(key).toBeGreaterThanOrEqual(0);
      for (const tree of trees) expect(tree.chunkKey).toBe(key);
      total += trees.length;
    }
    // Ten saplings from the two nurseries; the felling zone contributes none.
    expect(total).toBe(10);
  });
});
