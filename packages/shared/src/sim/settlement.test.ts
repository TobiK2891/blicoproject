/**
 * Founding a settlement — the first thing that changes terrain during a match.
 *
 * Every assertion here guards a way the runtime terrain could silently disagree between two
 * peers, which is the failure mode that makes this feature risky at all: a pad changes
 * walkability, walkability changes routes, and a route difference is a desync.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield, sampleHeight } from "../terrain/field";
import { MAX_WALK_SLOPE } from "../terrain/params";
import { terrainHeightAt } from "../terrain/pads";
import { SIM_VERSION } from "../version";
import { checksumState } from "./checksum";
import {
  CARRIED_FOOD,
  CARRIED_WOOD,
  DEFAULT_GAME_CONFIG,
  FAMILIES_PER_PARTY,
  MAX_SETTLEMENTS_PER_PLAYER,
  SETTLEMENT_MIN_SEPARATION,
} from "./config";
import { BuildingKind } from "./econ/buildings";
import { Good } from "./econ/goods";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import { unitHeightAt } from "./height";
import { runtimeFor } from "./runtime";
import { fromSnapshot, toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { deriveTerrainState } from "./terrainState";
import type { Command } from "./commands/types";
import { NO_REGION } from "./path/grid";
import type { GameState } from "./types";

const SIZE = 65;
const EXTENT = (SIZE - 1) * CELL_SIZE;

interface FixtureOpts {
  /** Height at each vertex. Defaults to a flat 60 m plateau. */
  heightAt?: (i: number, j: number) => number;
  /** Marks water. Defaults to none. */
  waterAt?: (i: number, j: number) => boolean;
}

function fixture(opts: FixtureOpts = {}): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  const isWater = new Uint8Array(SIZE * SIZE);
  const walkable = new Uint8Array(SIZE * SIZE);

  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      field.data[j * SIZE + i] = opts.heightAt?.(i, j) ?? 60;
      if (opts.waterAt?.(i, j)) isWater[j * SIZE + i] = 1;
    }
  }
  // Walkability derived the same way `buildNavField` does, so the fixture and the runtime agree
  // about untouched ground.
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i;
      const h = field.data[k]!;
      if (h <= 0 || isWater[k] === 1) continue;
      const dx =
        (field.data[j * SIZE + Math.min(SIZE - 1, i + 1)]! -
          field.data[j * SIZE + Math.max(0, i - 1)]!) /
        (2 * CELL_SIZE);
      const dz =
        (field.data[Math.min(SIZE - 1, j + 1) * SIZE + i]! -
          field.data[Math.max(0, j - 1) * SIZE + i]!) /
        (2 * CELL_SIZE);
      if (Math.sqrt(dx * dx + dz * dz) <= MAX_WALK_SLOPE) walkable[k] = 1;
    }
  }

  // Water reads as water and land as fertile grass. Derived from the same two arrays the
  // walkability above came from rather than filled flat, so a fixture that asks for a lake gets a
  // lake the zone rules can also see.
  const biome = new Uint8Array(SIZE * SIZE);
  for (let k = 0; k < biome.length; k++) {
    biome[k] = field.data[k]! <= 0 || isWater[k] === 1 ? Biome.Water : Biome.Grass;
  }

  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 99,
    field,
    walkable,
    isWater,
    biome,
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [{ x: 16 * CELL_SIZE, z: 16 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "b".repeat(64));
}

function start(ctx: SimContext) {
  const runtime = runtimeFor(ctx);
  const state = createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]);
  return { runtime, state };
}

const found = (owner = 0, unitId = 1): Command => ({ type: "foundSettlement", owner, unitId });

function run(
  state: GameState,
  runtime: ReturnType<typeof runtimeFor>,
  commands: Command[],
  events?: SimEvent[],
) {
  return step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);
}

describe("founding a settlement", () => {
  it("records a quantized pad and charges it to the player", () => {
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);

    expect(after.settlements.length).toBe(1);
    const settlement = after.settlements[0]!;
    expect(settlement.owner).toBe(0);
    expect(after.players[0]!.padCount).toBe(1);
    // Quantized to PAD_STEP on creation — the reason pads may live in state at all.
    for (const value of Object.values(settlement.pad)) {
      expect(Math.round(value / 0.25)).toBeCloseTo(value / 0.25, 9);
    }
  });

  it("levels the ground, and `unitHeightAt` sees it", () => {
    // The pad must be visible through the one elevation accessor there is. A pad the simulation
    // cannot see is exactly how the predecessor's buildings ended up floating.
    //
    // The surface is deliberately CURVED. On a uniform slope `meanFootprintHeight` averages
    // symmetric samples and lands exactly on the centre height, so the pad would sit precisely
    // where the ground already was and this test would compare a number to itself — which is a
    // pleasant property of the levelling, and useless as an assertion.
    const ctx = fixture({ heightAt: (i, j) => 40 + (i * i + j * j) * 0.05 });
    const { runtime, state } = start(ctx);
    const unit = state.units[0]!;
    const before = sampleHeight(ctx.field, unit.x, unit.z);

    const after = run(state, runtime, [found()]);
    expect(after.settlements.length).toBe(1);
    const pad = after.settlements[0]!.pad;
    const levelled = unitHeightAt(ctx, runtime.terrain, unit.x, unit.z);

    expect(levelled).toBeCloseTo(pad.level, 6);
    // On a curved site the mean footprint level differs from the point sample it replaces.
    expect(Math.abs(levelled - before)).toBeGreaterThan(0.1);
    // And far away nothing moved.
    expect(unitHeightAt(ctx, runtime.terrain, EXTENT * 0.9, EXTENT * 0.9)).toBeCloseTo(
      sampleHeight(ctx.field, EXTENT * 0.9, EXTENT * 0.9),
      6,
    );
  });

  it("sits exactly on the existing ground when the site is a uniform slope", () => {
    // The other half of the property above, worth pinning: levelling a planar site to the mean
    // of its corners is a no-op at the centre, so a settlement on an even hillside does not
    // visibly jump when it appears.
    const ctx = fixture({ heightAt: (i) => 40 + i * 2 });
    const { runtime, state } = start(ctx);
    const unit = state.units[0]!;
    const after = run(state, runtime, [found()]);
    expect(after.settlements[0]!.pad.level).toBeCloseTo(sampleHeight(ctx.field, unit.x, unit.z), 6);
  });

  it("refuses to found while the unit is walking", () => {
    // Founding mid-stride would place the pad wherever the unit had got to by the time the
    // command was applied, not where the player clicked.
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const events: SimEvent[] = [];
    const moving = run(state, runtime, [
      {
        type: "moveUnits",
        owner: 0,
        unitIds: [1],
        x: 40 * CELL_SIZE,
        z: 16 * CELL_SIZE,
        queue: false,
      },
    ]);
    const after = run(moving, runtime, [found()], events);
    expect(after.settlements.length).toBe(0);
    expect(events.at(-1)).toMatchObject({ reason: "must-stand-still" });
  });

  it("consumes the party and raises its Camp", () => {
    // The founding is what turns a travelling party into a settlement, so the party has to STOP
    // existing: it carried five families, those families are now the settlement's, and leaving the
    // unit behind would double them.
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);

    expect(after.units).toHaveLength(0);
    expect(after.buildings).toHaveLength(1);
    const camp = after.buildings[0]!;
    expect(camp.kind).toBe(BuildingKind.Camp);
    expect(camp.built).toBe(1);
    expect(after.settlements[0]!.coreId).toBe(camp.id);
    // Five families, all living in the Camp, all idle.
    expect(after.families).toHaveLength(FAMILIES_PER_PARTY);
    for (const family of after.families) {
      expect(family.homeId).toBe(camp.id);
      expect(family.siteId).toBe(0);
    }
    // And the supplies they carried, which is what makes the first minutes playable at all.
    expect(camp.stock[Good.Wood]).toBe(CARRIED_WOOD);
    expect(camp.stock[Good.Food]).toBe(CARRIED_FOOD);
  });

  it("refuses a second settlement too close to the first", () => {
    // Two parties, because founding consumes one. The pair start 64 m apart, far inside the
    // thousand-metre separation, so the second is refused for distance and not for anything else.
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const pair: GameState = {
      ...state,
      units: [
        { ...state.units[0]!, id: 1, x: 16 * CELL_SIZE, z: 16 * CELL_SIZE },
        { ...state.units[0]!, id: 2, x: 20 * CELL_SIZE, z: 16 * CELL_SIZE },
      ],
      nextUnitId: 3,
    };
    const events: SimEvent[] = [];
    let current = run(pair, runtime, [found(0, 1)]);
    current = run(current, runtime, [found(0, 2)], events);
    expect(current.settlements.length).toBe(1);
    expect(events.at(-1)).toMatchObject({ reason: "too-close-to-settlement" });
    expect(SETTLEMENT_MIN_SEPARATION).toBeGreaterThan(0);
  });

  it("refuses a footprint that hangs over water", () => {
    // The centre alone is not enough: a pad half over a lake would level a shelf into it.
    const ctx = fixture({
      waterAt: (i, j) => i >= 18 && j >= 14 && j <= 20,
    });
    const { runtime, state } = start(ctx);
    const events: SimEvent[] = [];
    // Walk the unit up against the shore, then try to build.
    const nudged: GameState = {
      ...state,
      units: [{ ...state.units[0]!, x: 17 * CELL_SIZE, z: 17 * CELL_SIZE }],
    };
    const after = run(nudged, runtime, [found()], events);
    expect(after.settlements.length).toBe(0);
    expect(events.at(-1)).toMatchObject({ reason: "unsuitable-ground" });
  });

  it("never turns water into walkable ground", () => {
    // A blend skirt reaching over water raises it above sea level. Without the isWater
    // intersection a unit could then walk on the sea.
    const ctx = fixture({ waterAt: (i) => i >= 24 });
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);
    expect(after.settlements.length).toBe(1);
    for (let j = 0; j < SIZE; j++) {
      for (let i = 24; i < SIZE; i++) {
        expect(runtime.terrain.walkable[j * SIZE + i]).toBe(0);
      }
    }
  });

  it("caps settlements per player", () => {
    // The counter is set rather than earned, and that is deliberate. Founding eight settlements for
    // real would need them a kilometre apart each — `SETTLEMENT_MIN_SEPARATION` is twice the zone
    // radius — and this fixture is one kilometre across in total. Testing the cap by walking would
    // therefore mean testing it on a different map, where a failure could just as easily be the
    // separation rule. `padCount` is checked before anything expensive, so setting it hits exactly
    // the branch this test is about.
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const maxed: GameState = {
      ...state,
      players: [{ ...state.players[0]!, padCount: MAX_SETTLEMENTS_PER_PLAYER }],
    };
    const events: SimEvent[] = [];
    const after = run(maxed, runtime, [found()], events);
    expect(after.settlements.length).toBe(0);
    expect(after.units).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ reason: "settlement-limit" });
  });

  it("allows only one founding per tick", () => {
    // Each founding rebuilds the whole coarse graph; eight at once would be eight rebuilds in
    // a single 50 ms tick.
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const twoPlayers = createInitialState(ctx, [
      { slot: 0, spawnIndex: 0 },
      { slot: 1, spawnIndex: 0 },
    ]);
    // Corner to corner — 1 267 m apart, clear of the thousand-metre separation, so whichever one
    // loses the tick budget loses it for the budget and not for distance.
    const spread: GameState = {
      ...twoPlayers,
      units: [
        { ...twoPlayers.units[0]!, x: 4 * CELL_SIZE, z: 4 * CELL_SIZE },
        { ...twoPlayers.units[1]!, x: 60 * CELL_SIZE, z: 60 * CELL_SIZE },
      ],
    };
    const events: SimEvent[] = [];
    const after = run(spread, runtime, [found(0, 1), found(1, 2)], events);
    expect(after.settlements.length).toBe(1);
    expect(
      events.some((e) => e.type === "commandRejected" && e.reason === "settlement-budget"),
    ).toBe(true);
    expect(state.settlements.length).toBe(0);
  });

  it("emits an event so the renderer can rebuild", () => {
    const ctx = fixture();
    const { runtime, state } = start(ctx);
    const events: SimEvent[] = [];
    run(state, runtime, [found()], events);
    expect(events.some((e) => e.type === "settlementFounded")).toBe(true);
  });
});

describe("terrain derived from pads", () => {
  it("gives the same result incrementally and from scratch", () => {
    // The property the whole design turns on. There IS no incremental path — `step` rebuilds the
    // coarse graph outright — and this asserts that choice holds, so a future optimisation that
    // introduces one fails here rather than desyncing in a match.
    const ctx = fixture({ heightAt: (i, j) => 40 + i * 1.5 + j * 0.5 });
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);

    const fromScratch = deriveTerrainState(
      ctx,
      after.settlements.map((s) => s.pad),
    );
    expect(runtime.terrain.walkable).toEqual(fromScratch.walkable);
    expect(runtime.terrain.pathGrid.walkable).toEqual(fromScratch.pathGrid.walkable);
    expect(runtime.terrain.pathGrid.region).toEqual(fromScratch.pathGrid.region);
  });

  it("derives identically twice, so two peers agree", () => {
    const ctx = fixture({ heightAt: (i, j) => 40 + i * 1.5 + j * 0.5 });
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);
    const pads = after.settlements.map((s) => s.pad);
    const a = deriveTerrainState(ctx, pads);
    const b = deriveTerrainState(ctx, pads);
    expect(a.walkable).toEqual(b.walkable);
    expect(a.pathGrid.region).toEqual(b.pathGrid.region);
  });

  it("costs nothing when there are no settlements", () => {
    // The no-pad case must return the context's own arrays by reference, so an ordinary match
    // pays neither a copy nor a graph rebuild for a feature it is not using.
    const ctx = fixture();
    const derived = deriveTerrainState(ctx, []);
    expect(derived.walkable).toBe(ctx.walkable);
    expect(derived.pathGrid).toBe(ctx.pathGrid);
    expect(derived.padCount).toBe(0);
  });

  it("leaves ground outside the pad's reach exactly as the bake had it", () => {
    // If untouched cells changed, the whole map would flicker whenever somebody built.
    const ctx = fixture({ heightAt: (i, j) => 40 + i * 1.5 + j * 0.5 });
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);
    const pad = after.settlements[0]!.pad;
    const reach = pad.halfX + pad.blend + 3 * CELL_SIZE;

    let compared = 0;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        const x = i * CELL_SIZE;
        const z = j * CELL_SIZE;
        if (Math.abs(x - pad.x) <= reach && Math.abs(z - pad.z) <= reach) continue;
        expect(runtime.terrain.walkable[j * SIZE + i]).toBe(ctx.walkable[j * SIZE + i]);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });

  it("can CONNECT two regions a ridge had separated", () => {
    // This is why the coarse graph is rebuilt rather than patched: a pad changes connectivity,
    // and in this direction it merges two labels.
    const ridge = (i: number) => (i === 32 ? 400 : 60);
    const ctx = fixture({ heightAt: (i) => ridge(i) });
    expect(ctx.pathGrid.regionSizes.length).toBeGreaterThan(1);

    const { runtime, state } = start(ctx);
    // Put the unit right against the ridge so its pad spans it.
    const atRidge: GameState = {
      ...state,
      units: [{ ...state.units[0]!, x: 32 * CELL_SIZE, z: 32 * CELL_SIZE }],
    };
    const events: SimEvent[] = [];
    const after = run(atRidge, runtime, [found()], events);

    if (after.settlements.length === 0) {
      // The ridge is too steep to stand on, so the command is refused — which is itself the
      // correct answer and worth asserting rather than silently skipping.
      expect(events.at(-1)).toMatchObject({ reason: "unsuitable-ground" });
      return;
    }
    // The levelled crossing must now be walkable where the ridge was not.
    const crossing = 32 * SIZE + 32;
    expect(ctx.walkable[crossing]).toBe(0);
    expect(runtime.terrain.walkable[crossing]).toBe(1);
  });

  it("keeps the region labelling total — every walkable node has one", () => {
    const ctx = fixture({ heightAt: (i, j) => 40 + i * 1.5 + j * 0.5 });
    const { runtime, state } = start(ctx);
    run(state, runtime, [found()]);
    const grid = runtime.terrain.pathGrid;
    for (let k = 0; k < grid.walkable.length; k++) {
      if (grid.walkable[k] === 1) expect(grid.region[k]).not.toBe(NO_REGION);
      else expect(grid.region[k]).toBe(NO_REGION);
    }
  });
});

describe("settlements in the checksum and the snapshot", () => {
  const ctx = fixture();

  it("changes the checksum", () => {
    const { runtime, state } = start(ctx);
    const before = checksumState(state, ctx, SIM_VERSION);
    const after = run(state, runtime, [found()]);
    expect(checksumState(after, ctx, SIM_VERSION)).not.toBe(before);
  });

  it("round-trips through a snapshot, pad values exactly", () => {
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);
    const restored = fromSnapshot(toSnapshot(after));
    expect(restored.settlements).toEqual(after.settlements);
    expect(restored.players[0]!.padCount).toBe(1);
    expect(checksumState(restored, ctx, SIM_VERSION)).toBe(checksumState(after, ctx, SIM_VERSION));
  });

  it("lets a restored peer derive the same walkability", () => {
    // The rejoin path: settlements come back through the snapshot, and the terrain is derived
    // from them. If this diverged, a reconnecting player would path differently from everyone
    // else and desync within seconds.
    const { runtime, state } = start(ctx);
    const after = run(state, runtime, [found()]);
    const restored = fromSnapshot(toSnapshot(after));
    const rejoined = runtimeFor(ctx);
    const stepped = run(restored, rejoined, []);
    expect(rejoined.terrain.walkable).toEqual(runtime.terrain.walkable);
    expect(rejoined.terrain.pathGrid.region).toEqual(runtime.terrain.pathGrid.region);
    expect(stepped.settlements).toEqual(after.settlements);
  });

  it("keeps the elevation accessor and the raw field in agreement off-pad", () => {
    const { runtime, state } = start(ctx);
    run(state, runtime, [found()]);
    const x = EXTENT * 0.85;
    const z = EXTENT * 0.15;
    expect(terrainHeightAt(ctx.field, runtime.terrain.pads, x, z)).toBeCloseTo(
      sampleHeight(ctx.field, x, z),
      6,
    );
  });
});
