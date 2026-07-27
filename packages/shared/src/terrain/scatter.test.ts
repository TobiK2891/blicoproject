import { describe, expect, it } from "vitest";
import { CELL_SIZE, CHUNK_CELLS } from "./field";
import { SCATTER_SPACING, scatterChunk, type ScatterOpts } from "./scatter";

const SIZE = 65;

function opts(overrides: Partial<ScatterOpts> = {}): ScatterOpts {
  return {
    seed: 4242,
    kind: "tree",
    size: SIZE,
    cellSize: CELL_SIZE,
    density: new Uint8Array(SIZE * SIZE).fill(255),
    variants: 10,
    chunkX: 0,
    chunkY: 0,
    chunkCells: CHUNK_CELLS,
    ...overrides,
  };
}

describe("scatterChunk", () => {
  it("is deterministic for the same chunk and seed", () => {
    const a = scatterChunk(opts());
    const b = scatterChunk(opts());
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it("differs between chunks and between seeds", () => {
    const base = scatterChunk(opts());
    const otherChunk = scatterChunk(opts({ chunkX: 1 }));
    const otherSeed = scatterChunk(opts({ seed: 99 }));
    // Positions are chunk-local-offset, so compare the jitter pattern.
    const pattern = (list: { x: number; z: number }[], ox: number) =>
      list.map((p) => `${(p.x - ox).toFixed(4)},${p.z.toFixed(4)}`).join("|");
    const chunkExtent = CHUNK_CELLS * CELL_SIZE;
    expect(pattern(otherChunk, chunkExtent)).not.toBe(pattern(base, 0));
    expect(pattern(otherSeed, 0)).not.toBe(pattern(base, 0));
  });

  it("never correlates two kinds in the same chunk", () => {
    const trees = scatterChunk(opts({ kind: "tree" }));
    const rocks = scatterChunk(opts({ kind: "rock" }));
    expect(trees[0]!.x).not.toBeCloseTo(rocks[0]!.x, 3);
  });

  it("holds the minimum distance between every pair", () => {
    const list = scatterChunk(opts());
    const minDist = SCATTER_SPACING.tree * 0.62;
    const min2 = minDist * minDist - 1e-6;
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const dx = list[a]!.x - list[b]!.x;
        const dz = list[a]!.z - list[b]!.z;
        expect(dx * dx + dz * dz).toBeGreaterThanOrEqual(min2);
      }
    }
  });

  it("places nothing where the density is zero", () => {
    expect(scatterChunk(opts({ density: new Uint8Array(SIZE * SIZE) }))).toEqual([]);
  });

  it("places fewer instances at lower density", () => {
    const full = scatterChunk(opts());
    const sparse = scatterChunk(opts({ density: new Uint8Array(SIZE * SIZE).fill(60) }));
    expect(sparse.length).toBeLessThan(full.length);
    expect(sparse.length).toBeGreaterThan(0);
  });

  it("keeps every instance inside the world and in a valid variant range", () => {
    const list = scatterChunk(opts());
    const worldMax = (SIZE - 1) * CELL_SIZE;
    for (const inst of list) {
      expect(inst.x).toBeGreaterThanOrEqual(0);
      expect(inst.z).toBeGreaterThanOrEqual(0);
      expect(inst.x).toBeLessThanOrEqual(worldMax);
      expect(inst.z).toBeLessThanOrEqual(worldMax);
      expect(inst.variant).toBeGreaterThanOrEqual(0);
      expect(inst.variant).toBeLessThan(10);
      expect(inst.scale).toBeGreaterThan(0.5);
      expect(inst.scale).toBeLessThan(1.5);
      expect(inst.rotation).toBeGreaterThanOrEqual(0);
      expect(inst.rotation).toBeLessThan(6.284);
    }
  });

  it("thins out quadratically when the spacing is scaled up for distance LOD", () => {
    // The renderer relies on this: instance count falls with the SQUARE of the
    // spacing, which is what makes distance bands the dominant frame-cost lever.
    // A fully dense scatter to 2.2 km measured 7.6 M triangles per frame.
    const near = scatterChunk(opts());
    const mid = scatterChunk(opts({ spacingScale: 1.7 }));
    const far = scatterChunk(opts({ spacingScale: 2.8 }));
    expect(mid.length / near.length).toBeLessThan(0.45); // ≈ 1/1.7²
    expect(far.length / near.length).toBeLessThan(0.2); // ≈ 1/2.8²
    expect(far.length).toBeGreaterThan(0);
  });

  it("returns nothing when there are no model variants", () => {
    expect(scatterChunk(opts({ variants: 0 }))).toEqual([]);
  });

  it("places instances in the same POSITIONS however many variants there are", () => {
    // The property the simulation's tree derivation rests on. `sim/zones/trees.ts` asks for one
    // variant because it does not care which model a tree is; the renderer asks for as many as the
    // catalogue holds. They must still name the same trees, and they do because every candidate
    // slot draws its six random values unconditionally — the variant count only scales the draw
    // that has already been made.
    //
    // Worth pinning rather than reading off the source, because the obvious "optimisation" of
    // skipping the variant draw when there is only one variant would shift the stream and move
    // every tree after the first. That would desync the simulation from the renderer silently, and
    // the symptom would be a foraging zone refused next to a visible tree.
    const one = scatterChunk(opts({ variants: 1 }));
    const many = scatterChunk(opts({ variants: 7 }));
    expect(one.length).toBe(many.length);
    expect(one.length).toBeGreaterThan(0);
    for (let k = 0; k < one.length; k++) {
      expect(one[k]!.x).toBe(many[k]!.x);
      expect(one[k]!.z).toBe(many[k]!.z);
    }
    // And the variant really does differ, so the test above is not passing by accident.
    expect(new Set(many.map((inst) => inst.variant)).size).toBeGreaterThan(1);
  });

  it("does NOT produce a subset when the spacing is scaled — the trap the renderer must avoid", () => {
    // Recorded as a property of the generator because a renderer once relied on the opposite
    // without saying so. Scaling the spacing changes the jittered grid's PITCH, so every candidate
    // slot moves: the wider set is a different set of positions, not a thinned-out version of the
    // same ones.
    //
    // That is fine for scenery and wrong as soon as the simulation has an opinion about individual
    // trees — a foraging zone is legal within 20 m of one, derived at canonical density, so a
    // renderer that drew a differently-spaced set would show trees the simulation does not have and
    // hide ones it does. `ScatterLayer` therefore thins by index stride over the canonical set, and
    // this test is here so that anyone who "optimises" it back to a spacing scale fails loudly.
    const canonical = scatterChunk(opts());
    const wider = scatterChunk(opts({ spacingScale: 2 }));
    const at = new Set(canonical.map((inst) => `${inst.x.toFixed(4)},${inst.z.toFixed(4)}`));
    const shared = wider.filter((inst) => at.has(`${inst.x.toFixed(4)},${inst.z.toFixed(4)}`));
    expect(wider.length).toBeGreaterThan(0);
    // Essentially nothing coincides. Stated as a bound rather than as zero because a coincidence at
    // the chunk origin is possible in principle and would not weaken the point.
    expect(shared.length / wider.length).toBeLessThan(0.1);
  });
});
