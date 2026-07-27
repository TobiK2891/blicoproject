/**
 * The trees the simulation names, and the property that lets two peers name the same one.
 *
 * A deforestation zone stores a single integer, and the trees it has taken are the first `n` of its
 * own trees in canonical order (ADR 0028). That only works if "the n-th tree of this zone" is a
 * statement two machines reach independently — which is what most of this file is about.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../../terrain/biome";
import { CELL_SIZE, CHUNK_CELLS, createHeightfield } from "../../terrain/field";
import { buildSimContext, type SimContext } from "../context";
import { ZONE_SUBDIV, zoneSizeOf } from "./grid";
import {
  cellIndexAt,
  createTreeIndex,
  deriveChunk,
  TREE_SLOTS,
  treeKey,
  treeWithin,
  treesLeft,
  treesOnCells,
} from "./trees";

/** Two chunks per axis at 32 cells each, so chunk-boundary behaviour is reachable. */
const SIZE = 2 * CHUNK_CELLS + 1;

/**
 * A flat forest, optionally with a bald patch.
 *
 * Density 255 everywhere gives the generator its best case — trees at ~13 m in a 16 m cell — which
 * is what makes the neighbourhood scans in `treeWithin` worth testing at all.
 */
function fixture(densityAt?: (i: number, j: number) => number): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(40);
  const treeDensity = new Uint8Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) treeDensity[j * SIZE + i] = densityAt?.(i, j) ?? 255;
  }
  return buildSimContext(
    {
      size: SIZE,
      cellSize: CELL_SIZE,
      seed: 20260727,
      field,
      walkable: new Uint8Array(SIZE * SIZE).fill(1),
      isWater: new Uint8Array(SIZE * SIZE),
      biome: new Uint8Array(SIZE * SIZE).fill(Biome.Forest),
      treeDensity,
      spawns: [{ x: 16 * CELL_SIZE, z: 16 * CELL_SIZE }],
    },
    "t".repeat(64),
  );
}

/**
 * Every ZONE cell of one chunk.
 *
 * Zone cells, because that is what the tree buckets are keyed by — passing nav-cell indices would look
 * up entirely different cells and quietly find no trees, which is exactly how this fixture broke when
 * zones were subdivided. A chunk is `CHUNK_CELLS` nav cells across, so `ZONE_SUBDIV` times as many
 * zone cells.
 */
function chunkCells(ctx: SimContext, chunkX: number, chunkY: number): number[] {
  const span = zoneSizeOf(ctx.size);
  const per = CHUNK_CELLS * ZONE_SUBDIV;
  const cells: number[] = [];
  for (let j = chunkY * per; j < (chunkY + 1) * per; j++) {
    for (let i = chunkX * per; i < (chunkX + 1) * per; i++) {
      if (i >= span || j >= span) continue;
      cells.push(j * span + i);
    }
  }
  return cells;
}

describe("canonical trees", () => {
  it("derives a chunk once and reuses it", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    deriveChunk(ctx, index, 0, 0);
    const first = index.chunks.get(0)!;
    expect(first.length).toBeGreaterThan(0);
    deriveChunk(ctx, index, 0, 0);
    // Same array instance, so a re-derivation cannot have produced a second set of buckets — which
    // would double every tree and make a zone appear to hold twice as many.
    expect(index.chunks.get(0)).toBe(first);
  });

  it("names every tree by its chunk and its index in that chunk's full output", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    deriveChunk(ctx, index, 1, 0);
    const trees = index.chunks.get(1)!;
    expect(trees.length).toBeGreaterThan(0);
    for (let k = 0; k < trees.length; k++) {
      expect(trees[k]!.chunkKey).toBe(1);
      // Dense and ascending. A gap would mean the index had been taken after some filtering, and a
      // renderer striding the unfiltered output would then match the wrong tree.
      expect(trees[k]!.index).toBe(k);
    }
  });

  it("has two independent derivations name the same n-th tree of a zone", () => {
    // THE assertion. Two peers, two contexts built from the same bytes, no shared cache.
    const cells = chunkCells(fixture(), 0, 0);
    const a = treesOnCells(fixture(), createTreeIndex(fixture()), cells);
    const b = treesOnCells(fixture(), createTreeIndex(fixture()), cells);
    expect(a.length).toBeGreaterThan(20);
    expect(a).toEqual(b);
  });

  it("orders a zone's trees by chunk and then by index, whatever order the cells arrive in", () => {
    const ctx = fixture();
    // Cells spanning all four chunks, deliberately shuffled — a caller must not be able to change
    // which tree is the n-th by changing how it enumerated the zone.
    const cells = [
      ...chunkCells(ctx, 1, 1),
      ...chunkCells(ctx, 0, 0),
      ...chunkCells(ctx, 1, 0),
      ...chunkCells(ctx, 0, 1),
    ];
    const trees = treesOnCells(ctx, createTreeIndex(ctx), cells);
    expect(trees.length).toBeGreaterThan(0);
    for (let k = 1; k < trees.length; k++) {
      const previous = trees[k - 1]!;
      const current = trees[k]!;
      const ordered =
        current.chunkKey > previous.chunkKey ||
        (current.chunkKey === previous.chunkKey && current.index > previous.index);
      expect(ordered, `tree ${k} out of order`).toBe(true);
    }
  });

  it("puts every tree it found in the cell it actually stands on", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    const trees = treesOnCells(ctx, index, chunkCells(ctx, 0, 0));
    for (const tree of trees) {
      const bucket = index.byCell.get(cellIndexAt(ctx, tree.x, tree.z));
      expect(bucket).toBeDefined();
      expect(bucket).toContain(tree);
    }
  });

  it("finds a tree across a chunk boundary", () => {
    // The reason the buckets are global. A query just inside chunk 0 reaches into chunk 1, and a
    // per-chunk grid would answer "no trees" for the half of the neighbourhood it cannot see.
    const ctx = fixture();
    const edge = CHUNK_CELLS * CELL_SIZE;
    const index = createTreeIndex(ctx);
    // Sitting exactly on the seam with a reach that spans it. A dense forest has a tree within 20 m
    // of essentially anywhere, so the interesting part is that BOTH chunks got derived.
    expect(treeWithin(ctx, index, edge, edge, 20)).toBe(true);
    expect(index.chunks.size).toBeGreaterThan(1);
  });

  it("finds no tree where the density is zero", () => {
    // A clearing 120 m across, so a 20 m reach from its centre cannot escape it.
    const clearing = (i: number, j: number) => (i >= 8 && i <= 24 && j >= 8 && j <= 24 ? 0 : 255);
    const ctx = fixture(clearing);
    const index = createTreeIndex(ctx);
    const centre = 16 * CELL_SIZE;
    expect(treeWithin(ctx, index, centre, centre, 20)).toBe(false);
    // And the same fixture does have trees elsewhere, so this is not an empty map passing.
    expect(treeWithin(ctx, index, 60 * CELL_SIZE, 60 * CELL_SIZE, 20)).toBe(true);
  });

  it("switches answer exactly at the reach it is given", () => {
    // A real boundary test, which needs a point whose nearest tree is at a KNOWN distance. In a
    // uniformly dense forest almost any reach answers true, so the clearing fixture supplies the
    // gap and its centre supplies the distance.
    const clearing = (i: number, j: number) => (i >= 8 && i <= 24 && j >= 8 && j <= 24 ? 0 : 255);
    const ctx = fixture(clearing);
    const index = createTreeIndex(ctx);
    const x = 16 * CELL_SIZE;
    const z = 16 * CELL_SIZE;

    // Measure the nearest tree the slow, obvious way, so the expectation does not come from the
    // same neighbourhood-scan logic it is checking.
    let nearest = Infinity;
    const all = treesOnCells(ctx, index, [
      ...chunkCells(ctx, 0, 0),
      ...chunkCells(ctx, 1, 0),
      ...chunkCells(ctx, 0, 1),
      ...chunkCells(ctx, 1, 1),
    ]);
    for (const tree of all) {
      const d = Math.sqrt((tree.x - x) * (tree.x - x) + (tree.z - z) * (tree.z - z));
      if (d < nearest) nearest = d;
    }
    expect(nearest).toBeGreaterThan(20);
    expect(nearest).toBeLessThan(200);

    expect(treeWithin(ctx, index, x, z, nearest - 0.5)).toBe(false);
    expect(treeWithin(ctx, index, x, z, nearest + 0.5)).toBe(true);
  });

  it("counts what a deforestation zone has left, natural and planted", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    const cells = chunkCells(ctx, 0, 0);
    const trees = treesOnCells(ctx, index, cells);
    expect(trees.length).toBeGreaterThan(0);
    const none = new Set<number>();
    expect(treesLeft(ctx, index, cells, none, none)).toBe(trees.length);

    // Felling now REMOVES trees from a set rather than advancing a counter, so there is nothing left to
    // clamp: the answer is how many things are in the set, which cannot go negative.
    const oneGone = new Set([treeKey(trees[0]!.chunkKey, trees[0]!.index)]);
    expect(treesLeft(ctx, index, cells, oneGone, none)).toBe(trees.length - 1);
    const allGone = new Set(trees.map((t) => treeKey(t.chunkKey, t.index)));
    expect(treesLeft(ctx, index, cells, allGone, none)).toBe(0);

    // And a planted tree on the same ground is one more thing to fell.
    expect(treesLeft(ctx, index, cells, allGone, new Set([cells[0]!]))).toBe(1);
  });

  it("packs a tree's identity without two trees ever colliding", () => {
    // `state.felled` holds packed `(chunkKey, index)` keys, so `TREE_SLOTS` has to exceed the most trees
    // the generator will ever put in one chunk. An overflow would silently give two different trees the
    // same identity — felling one would remove the other — and no type could catch it.
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    let most = 0;
    for (const [cx, cy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      deriveChunk(ctx, index, cx, cy);
      const trees = index.chunks.get(cy * index.chunksPerAxis + cx);
      if (trees && trees.length > most) most = trees.length;
    }
    // A real number from a full-density fixture, not a guess: the assertion is that the headroom is real.
    expect(most).toBeGreaterThan(100);
    expect(most).toBeLessThan(TREE_SLOTS);

    // And the packing is injective across chunks.
    expect(treeKey(0, TREE_SLOTS - 1)).toBeLessThan(treeKey(1, 0));
  });

  it("returns nothing for an empty cell set without deriving anything", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    expect(treesOnCells(ctx, index, [])).toEqual([]);
    expect(index.chunks.size).toBe(0);
  });

  it("ignores chunk coordinates outside the map", () => {
    const ctx = fixture();
    const index = createTreeIndex(ctx);
    deriveChunk(ctx, index, -1, 0);
    deriveChunk(ctx, index, 0, 99);
    expect(index.chunks.size).toBe(0);
  });
});
