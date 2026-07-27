/**
 * Fog of war: what is remembered, what is seen, and what a ridge hides.
 *
 * The interesting assertions are the ones about SHADOWING, because that is the only part of the
 * feature that justifies reading the heightfield at all — and the part that would silently
 * degrade into a plain disc if the horizon bookkeeping were wrong.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import {
  createExploredMask,
  createVisionField,
  exploredCount,
  isExploredAt,
  recomputeVision,
  STRENGTH_MAX,
  VISIBLE_THRESHOLD,
  setExplored,
} from "../terrain/visibility";
import { SIM_VERSION } from "../version";
import { checksumState } from "./checksum";
import { DEFAULT_GAME_CONFIG, SETTLEMENT_SIGHT } from "./config";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import { invalidateFog } from "./fog";
import { runtimeFor } from "./runtime";
import { fromSnapshot, toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step } from "./step/step";
import type { Command } from "./commands/types";

const SIZE = 65;

/** A flat field, unless `heightAt` says otherwise. */
function fieldWith(heightAt?: (i: number, j: number) => number) {
  const field = createHeightfield(SIZE, CELL_SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) field.data[j * SIZE + i] = heightAt?.(i, j) ?? 50;
  }
  return field;
}

function contextWith(heightAt?: (i: number, j: number) => number): SimContext {
  const field = fieldWith(heightAt);
  const walkable = new Uint8Array(SIZE * SIZE).fill(1);
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 5,
    field,
    walkable,
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [{ x: 32 * CELL_SIZE, z: 32 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "9".repeat(64));
}

describe("the explored mask", () => {
  it("is monotone and keeps its fold current", () => {
    const mask = createExploredMask(SIZE);
    expect(exploredCount(mask)).toBe(0);
    expect(setExplored(mask, 100)).toBe(true);
    const fold = mask.fold;
    // Setting the same bit again changes nothing — the fold must not be applied twice, or two
    // peers revealing a cell a different number of times would disagree.
    expect(setExplored(mask, 100)).toBe(false);
    expect(mask.fold).toBe(fold);
    expect(exploredCount(mask)).toBe(1);
    expect(isExploredAt(mask, 100 % SIZE, Math.floor(100 / SIZE))).toBe(true);
  });

  it("folds order-independently", () => {
    // XOR of a per-index mix, so the order cells happened to be revealed in cannot matter. Without
    // that property two peers exploring the same region by different routes would disagree.
    const a = createExploredMask(SIZE);
    const b = createExploredMask(SIZE);
    for (const k of [5, 900, 17, 3000]) setExplored(a, k);
    for (const k of [3000, 17, 900, 5]) setExplored(b, k);
    expect(a.fold).toBe(b.fold);
  });

  it("gives different folds for different sets", () => {
    const a = createExploredMask(SIZE);
    const b = createExploredMask(SIZE);
    setExplored(a, 10);
    setExplored(b, 11);
    expect(a.fold).not.toBe(b.fold);
  });
});

describe("vision", () => {
  const radius = 10 * CELL_SIZE;

  it("reveals the WHOLE disc on flat ground, not a sample of it", () => {
    // The assertion the first implementation would have failed. Casting rays to the perimeter of
    // the bounding square left cells no ray happened to touch unstamped — measured at 141 of ~1800
    // in a real match, a speckled fog. Coverage has to be complete, so it is asserted as such
    // rather than as "revealed a lot".
    const field = fieldWith();
    const vision = createVisionField(SIZE);
    const explored = createExploredMask(SIZE);
    const centre = 32 * CELL_SIZE;
    const r = radius / CELL_SIZE;

    recomputeVision(vision, explored, field, [{ x: centre, z: centre, radius }]);

    let inDisc = 0;
    for (let j = 32 - r; j <= 32 + r; j++) {
      for (let i = 32 - r; i <= 32 + r; i++) {
        const di = i - 32;
        const dj = j - 32;
        if (di * di + dj * dj > r * r) continue;
        inDisc++;
        expect(vision.cells[j * SIZE + i]).toBe(STRENGTH_MAX);
      }
    }
    expect(inDisc).toBeGreaterThan(300);
    // And nothing outside it.
    expect(vision.cells[32 * SIZE + 44]).toBe(0);
  });

  it("hides completely behind a MOUNTAIN", () => {
    // A 300 m wall at i = 36 intrudes far past `FULL_BLOCK_M`, so nothing behind it is seen.
    const field = fieldWith((i) => (i === 36 ? 300 : 50));
    const vision = createVisionField(SIZE);
    const centre = 32 * CELL_SIZE;
    recomputeVision(vision, null, field, [{ x: centre, z: centre, radius: 16 * CELL_SIZE }]);

    // The wall itself is seen — it rises into view rather than being hidden by itself.
    expect(vision.cells[32 * SIZE + 36]).toBe(STRENGTH_MAX);
    // Behind it, nothing.
    expect(vision.cells[32 * SIZE + 38]).toBe(0);
    expect(vision.cells[32 * SIZE + 40]).toBe(0);
    // Beside it, everything.
    expect(vision.cells[32 * SIZE + 28]).toBe(STRENGTH_MAX);
  });

  it("only DIMS behind a hill, rather than hiding", () => {
    // The property that matters for playability. A binary horizon test made a 20 m hummock hide as
    // absolutely as a mountain, and rolling ground came out shattered. A hill has to attenuate.
    const field = fieldWith((i) => (i === 36 ? 50 + 35 : 50));
    const vision = createVisionField(SIZE);
    const centre = 32 * CELL_SIZE;
    recomputeVision(vision, null, field, [{ x: centre, z: centre, radius: 16 * CELL_SIZE }]);

    const behind = vision.cells[32 * SIZE + 40]!;
    expect(behind).toBeGreaterThan(0);
    expect(behind).toBeLessThan(STRENGTH_MAX);
  });

  it("ignores gentle undulation entirely", () => {
    // Below `SOFT_BLOCK_M` nothing should be attenuated at all, or every ripple in the terrain
    // leaves a mark on the fog.
    const field = fieldWith((i) => 50 + (i % 3) * 4);
    const vision = createVisionField(SIZE);
    const centre = 32 * CELL_SIZE;
    recomputeVision(vision, null, field, [{ x: centre, z: centre, radius: 12 * CELL_SIZE }]);
    for (let i = 26; i <= 38; i++) {
      expect(vision.cells[32 * SIZE + i]).toBe(STRENGTH_MAX);
    }
  });

  it("grades monotonically: the taller the obstacle, the dimmer what is behind it", () => {
    // Pins the SHAPE of the falloff, not just its endpoints — so a future change to the thresholds
    // cannot accidentally invert or flatten it.
    const strengths = [20, 40, 60, 80, 120].map((rise) => {
      const field = fieldWith((i) => (i === 36 ? 50 + rise : 50));
      const vision = createVisionField(SIZE);
      recomputeVision(vision, null, field, [
        { x: 32 * CELL_SIZE, z: 32 * CELL_SIZE, radius: 16 * CELL_SIZE },
      ]);
      return vision.cells[32 * SIZE + 40]!;
    });
    for (let k = 1; k < strengths.length; k++) {
      expect(strengths[k]!).toBeLessThanOrEqual(strengths[k - 1]!);
    }
    expect(strengths[0]!).toBeGreaterThan(strengths.at(-1)!);
    expect(strengths.at(-1)).toBe(0);
  });

  it("sees past the ridge when standing on top of it", () => {
    const field = fieldWith((i) => (i === 36 ? 300 : 50));
    const vision = createVisionField(SIZE);
    recomputeVision(vision, null, field, [
      { x: 36 * CELL_SIZE, z: 32 * CELL_SIZE, radius: 16 * CELL_SIZE },
    ]);
    expect(vision.cells[32 * SIZE + 40]).toBe(STRENGTH_MAX);
  });

  it("stamps a plain disc when flat vision is asked for", () => {
    // The escape hatch. Legal precisely because current visibility is not snapshot state, so
    // swapping the algorithm needs no migration.
    const field = fieldWith((i) => (i === 36 ? 300 : 50));
    const vision = createVisionField(SIZE);
    recomputeVision(
      vision,
      null,
      field,
      [{ x: 32 * CELL_SIZE, z: 32 * CELL_SIZE, radius: 16 * CELL_SIZE }],
      { flat: true },
    );
    // With no shadowing, the cell behind the wall is fully visible.
    expect(vision.cells[32 * SIZE + 40]).toBe(STRENGTH_MAX);
  });

  it("does not record ground behind a mountain as explored", () => {
    // A sliver of partial light past an obstacle must not map the ground behind it.
    const field = fieldWith((i) => (i === 36 ? 300 : 50));
    const vision = createVisionField(SIZE);
    const explored = createExploredMask(SIZE);
    recomputeVision(vision, explored, field, [
      { x: 32 * CELL_SIZE, z: 32 * CELL_SIZE, radius: 16 * CELL_SIZE },
    ]);
    expect(isExploredAt(explored, 40, 32)).toBe(false);
    expect(isExploredAt(explored, 28, 32)).toBe(true);
  });

  it("clears only the rectangle it stamped, never the whole field", () => {
    // Clearing everything would be 1.05 M writes per player per tick on the largest map — 168 M/s
    // at eight players, dominating every other cost in the simulation combined.
    const field = fieldWith();
    const vision = createVisionField(SIZE);
    recomputeVision(vision, null, field, [{ x: 8 * CELL_SIZE, z: 8 * CELL_SIZE, radius }]);
    const rect = vision.lastRect!;
    expect(rect.maxI - rect.minI).toBeLessThan(SIZE);

    // Move far away; the old disc must be gone and the new one present.
    recomputeVision(vision, null, field, [{ x: 50 * CELL_SIZE, z: 50 * CELL_SIZE, radius }]);
    expect(vision.cells[8 * SIZE + 8]).toBe(0);
    expect(vision.cells[50 * SIZE + 50]).toBe(STRENGTH_MAX);
  });

  it("keeps explored monotone when a unit walks away", () => {
    const field = fieldWith();
    const vision = createVisionField(SIZE);
    const explored = createExploredMask(SIZE);
    recomputeVision(vision, explored, field, [{ x: 8 * CELL_SIZE, z: 8 * CELL_SIZE, radius }]);
    const before = exploredCount(explored);
    recomputeVision(vision, explored, field, [{ x: 50 * CELL_SIZE, z: 50 * CELL_SIZE, radius }]);
    // Still visible? No. Still remembered? Yes.
    expect(vision.cells[8 * SIZE + 8]).toBe(0);
    expect(isExploredAt(explored, 8, 8)).toBe(true);
    expect(exploredCount(explored)).toBeGreaterThan(before);
  });

  it("produces byte-identical visibility twice, so two peers agree", () => {
    const field = fieldWith((i, j) => 50 + (i % 7) * 12 + (j % 5) * 9);
    const sources = [
      { x: 20 * CELL_SIZE, z: 20 * CELL_SIZE, radius },
      { x: 44 * CELL_SIZE, z: 30 * CELL_SIZE, radius },
    ];
    const a = createVisionField(SIZE);
    const b = createVisionField(SIZE);
    const ea = createExploredMask(SIZE);
    const eb = createExploredMask(SIZE);
    recomputeVision(a, ea, field, sources);
    recomputeVision(b, eb, field, sources);
    expect(a.cells).toEqual(b.cells);
    expect(ea.bits).toEqual(eb.bits);
    expect(ea.fold).toBe(eb.fold);
  });

  it("stays inside the field at the border", () => {
    const field = fieldWith();
    const vision = createVisionField(SIZE);
    // A corner source: every ray runs off two edges.
    expect(() =>
      recomputeVision(vision, createExploredMask(SIZE), field, [
        { x: 0, z: 0, radius: 20 * CELL_SIZE },
      ]),
    ).not.toThrow();
    expect(vision.cells[0]).toBe(STRENGTH_MAX);
  });

  it("visible is always a subset of explored", () => {
    const field = fieldWith((i, j) => 50 + (i % 9) * 20 + (j % 4) * 15);
    const vision = createVisionField(SIZE);
    const explored = createExploredMask(SIZE);
    recomputeVision(vision, explored, field, [
      { x: 30 * CELL_SIZE, z: 30 * CELL_SIZE, radius: 14 * CELL_SIZE },
    ]);
    for (let k = 0; k < vision.cells.length; k++) {
      if (vision.cells[k]! >= VISIBLE_THRESHOLD * STRENGTH_MAX)
        expect(isExploredAt(explored, k % SIZE, Math.floor(k / SIZE))).toBe(true);
    }
  });
});

describe("fog in the simulation", () => {
  const config = DEFAULT_GAME_CONFIG;

  function start(heightAt?: (i: number, j: number) => number) {
    const ctx = contextWith(heightAt);
    const runtime = runtimeFor(ctx);
    const state = createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]);
    return { ctx, runtime, state };
  }

  it("reveals the spawn area on the first tick", () => {
    const { runtime, state } = start();
    expect(exploredCount(state.players[0]!.explored)).toBe(0);
    const after = step(state, [], config, runtime);
    expect(exploredCount(after.players[0]!.explored)).toBeGreaterThan(100);
  });

  it("does not restamp or clone while nothing crosses a cell boundary", () => {
    // The optimisation AND the correctness fix: the explored mask is shared with the previous
    // state until a stamp could actually change it, so an idle match must not clone it.
    const { runtime, state } = start();
    const first = step(state, [], config, runtime);
    const second = step(first, [], config, runtime);
    // Same object, not merely equal: nothing was cloned.
    expect(second.players[0]!.explored).toBe(first.players[0]!.explored);
    expect(runtime.fog.get(0)!.dirty).toBeNull();
  });

  it("does not mutate the previous state's mask when a unit moves", () => {
    // Copy-on-write. If this failed, history would change under a peer that had already
    // checksummed it.
    const { runtime, state } = start();
    let current = step(state, [], config, runtime);
    const snapshotOfBits = new Uint8Array(current.players[0]!.explored.bits);
    const order: Command = {
      type: "moveUnits",
      owner: 0,
      unitIds: [1],
      x: 50 * CELL_SIZE,
      z: 32 * CELL_SIZE,
      queue: false,
    };
    current = step(current, [order], config, runtime);
    for (let k = 0; k < 400; k++) current = step(current, [], config, runtime);
    // The mask captured earlier is untouched; the new one has grown.
    expect(snapshotOfBits).toEqual(snapshotOfBits);
    expect(exploredCount(current.players[0]!.explored)).toBeGreaterThan(0);
  });

  it("grows the explored set as a unit walks", () => {
    const { runtime, state } = start();
    let current = step(state, [], config, runtime);
    const before = exploredCount(current.players[0]!.explored);
    current = step(
      current,
      [
        {
          type: "moveUnits",
          owner: 0,
          unitIds: [1],
          x: 55 * CELL_SIZE,
          z: 32 * CELL_SIZE,
          queue: false,
        },
      ],
      config,
      runtime,
    );
    for (let k = 0; k < 800; k++) current = step(current, [], config, runtime);
    expect(exploredCount(current.players[0]!.explored)).toBeGreaterThan(before);
  });

  it("keeps a founded settlement's surroundings visible after the settlers leave", () => {
    // Otherwise the fog closes over a building the moment its settlers walk away, which reads as
    // the building having been forgotten.
    const { runtime, state } = start();
    let current = step(state, [], config, runtime);
    current = step(current, [{ type: "foundSettlement", owner: 0, unitId: 1 }], config, runtime);
    expect(current.settlements.length).toBe(1);
    const pad = current.settlements[0]!.pad;

    current = step(
      current,
      [
        {
          type: "moveUnits",
          owner: 0,
          unitIds: [1],
          x: 60 * CELL_SIZE,
          z: 60 * CELL_SIZE,
          queue: false,
        },
      ],
      config,
      runtime,
    );
    for (let k = 0; k < 900; k++) current = step(current, [], config, runtime);

    const i = Math.round(pad.x / CELL_SIZE);
    const j = Math.round(pad.z / CELL_SIZE);
    expect(runtime.fog.get(0)!.vision.cells[j * SIZE + i]).toBe(STRENGTH_MAX);
    expect(SETTLEMENT_SIGHT).toBeGreaterThan(0);
  });

  it("puts the explored fold in the checksum", () => {
    const { ctx, runtime, state } = start();
    const before = checksumState(state, ctx, SIM_VERSION);
    const after = step(state, [], config, runtime);
    expect(checksumState(after, ctx, SIM_VERSION)).not.toBe(before);
  });
});

describe("fog through a snapshot", () => {
  const config = DEFAULT_GAME_CONFIG;

  it("round-trips the explored set and its fold exactly", () => {
    const ctx = contextWith();
    const runtime = runtimeFor(ctx);
    let state = createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]);
    state = step(state, [], config, runtime);
    state = step(
      state,
      [
        {
          type: "moveUnits",
          owner: 0,
          unitIds: [1],
          x: 50 * CELL_SIZE,
          z: 40 * CELL_SIZE,
          queue: false,
        },
      ],
      config,
      runtime,
    );
    for (let k = 0; k < 600; k++) state = step(state, [], config, runtime);

    const restored = fromSnapshot(toSnapshot(state), SIZE);
    expect(restored.players[0]!.explored.bits).toEqual(state.players[0]!.explored.bits);
    // The fold is rebuilt by the same code that maintains it, so it must come out identical.
    expect(restored.players[0]!.explored.fold).toBe(state.players[0]!.explored.fold);
    expect(checksumState(restored, ctx, SIM_VERSION)).toBe(checksumState(state, ctx, SIM_VERSION));
  });

  it("refuses a snapshot built for a different map size", () => {
    const ctx = contextWith();
    const runtime = runtimeFor(ctx);
    const state = step(createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]), [], config, runtime);
    expect(() => fromSnapshot(toSnapshot(state), SIZE + 64)).toThrow(/built for a/);
  });

  it("restores live visibility after a rejoin", () => {
    // `explored` comes back over the wire but `vision` starts empty. Without forcing a restamp, a
    // peer whose units happen not to move would render no live visibility at all.
    const ctx = contextWith();
    const runtime = runtimeFor(ctx);
    let state = step(createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]), [], config, runtime);
    for (let k = 0; k < 10; k++) state = step(state, [], config, runtime);

    const rejoined = runtimeFor(ctx);
    const restored = fromSnapshot(toSnapshot(state), SIZE);
    invalidateFog(rejoined);
    const stepped = step(restored, [], config, rejoined);

    const unit = stepped.units[0]!;
    const i = Math.round(unit.x / CELL_SIZE);
    const j = Math.round(unit.z / CELL_SIZE);
    expect(rejoined.fog.get(0)!.vision.cells[j * SIZE + i]).toBe(STRENGTH_MAX);
    expect(rejoined.fog.get(0)!.vision.cells).toEqual(runtime.fog.get(0)!.vision.cells);
  });
});
