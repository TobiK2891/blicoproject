/**
 * Placing a building, hauling its wood, and putting it up.
 *
 * The property that matters most is the one that is easiest to get wrong: **the wood is spent when
 * the site is placed, not when it arrives**. So `owed` counts trips rather than debt, and no
 * sequence of placements, cancellations or lumberjacks emptying a shed can make a site cost twice or
 * cost nothing. Most of what follows is that invariant approached from different sides.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { SIM_VERSION } from "../version";
import { checksumState } from "./checksum";
import {
  BUILD_TICKS,
  CARRIED_WOOD,
  DEFAULT_GAME_CONFIG,
  FAMILIES_PER_PARTY,
  MAX_SITES_PER_SETTLEMENT,
  TICK_RATE,
  TRANSFER_TICKS,
  ZONE_RADIUS,
} from "./config";
import { BuildingKind, COST_WOOD, type BuildingKindId } from "./econ/buildings";
import { Good } from "./econ/goods";
import { spendableWood } from "./econ/stock";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import { runtimeFor } from "./runtime";
import { fromSnapshot, toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { buildStateOf, haulPhaseTicks } from "./step/construction";
import { step, type SimEvent } from "./step/step";
import { BuildPhase, type Building, type GameState } from "./types";
import type { Command } from "./commands/types";

const SIZE = 129;

/** A flat, entirely walkable plateau — so a refusal is never about the ground. */
function fixture(): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(60);
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 7,
    field,
    walkable: new Uint8Array(SIZE * SIZE).fill(1),
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [{ x: 64 * CELL_SIZE, z: 64 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "c".repeat(64));
}

const ctx = fixture();

/** A settlement already founded, with its Camp, its five families and its carried supplies. */
function settled() {
  const runtime = runtimeFor(ctx);
  let state = createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]);
  state = step(
    state,
    [{ type: "foundSettlement", owner: 0, unitId: 1 }],
    DEFAULT_GAME_CONFIG,
    runtime,
  );
  return { runtime, state };
}

function run(
  state: GameState,
  runtime: ReturnType<typeof runtimeFor>,
  commands: Command[] = [],
  events?: SimEvent[],
) {
  return step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);
}

/** Step until `done` holds, or give up — so a broken cycle fails loudly instead of hanging. */
function until(
  state: GameState,
  runtime: ReturnType<typeof runtimeFor>,
  done: (s: GameState) => boolean,
  limit = 6000,
): GameState {
  let current = state;
  for (let k = 0; k < limit && !done(current); k++) current = run(current, runtime);
  if (!done(current)) throw new Error(`condition never held within ${limit} ticks`);
  return current;
}

const place = (
  x: number,
  z: number,
  // Annotated, not inferred: without this TS narrows the parameter to the DEFAULT literal `2`, so every
  // call passing a different kind is an error — which is what the tests being outside the typecheck was
  // hiding.
  kind: BuildingKindId = BuildingKind.Hut,
  rot = 0,
): Command => ({
  type: "placeBuilding",
  owner: 0,
  settlementId: 1,
  kind,
  x,
  z,
  rot,
});

const site = (state: GameState): Building | undefined =>
  state.buildings.find((b) => b.kind === BuildingKind.Hut);
const camp = (state: GameState): Building =>
  state.buildings.find((b) => b.kind === BuildingKind.Camp)!;

/**
 * A spot offset from the Camp, clear of it but well inside the settlement's reach.
 *
 * Relative to the CAMP rather than to the spawn, which is not the same point: a party's start is
 * snapped onto the coarse search graph, so its pad — and therefore its Camp — lands on a 32 m node
 * centre up to 23 m from where the spawn was declared. Hard-coding the spawn made the first version
 * of these tests pass by coincidence and the overlap test fail outright.
 */
function near(state: GameState, dx: number, dz = 0): { x: number; z: number } {
  const core = camp(state);
  return { x: core.x + dx, z: core.z + dz };
}

/** Far enough from the Camp to clear both circles: 5.75 m + 3 m needs more than 8.75. */
const CLEAR = 20;

describe("placing a building", () => {
  it("takes the wood out of storage immediately", () => {
    // THE invariant. The logs leave the shed when the order is given, so nothing that happens next
    // can make them be spent twice or not at all.
    const { runtime, state } = settled();
    const after = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    expect(spendableWood(after.buildings, 1)).toBe(CARRIED_WOOD - COST_WOOD[BuildingKind.Hut]);
    // …and `owed` counts TRIPS still to walk, not wood still to pay.
    expect(site(after)!.owed).toBe(COST_WOOD[BuildingKind.Hut]);
    expect(site(after)!.built).toBe(0);
  });

  it("assigns exactly one idle family and leaves the rest alone", () => {
    const { runtime, state } = settled();
    const after = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    const working = after.families.filter((f) => f.siteId !== 0);
    expect(working).toHaveLength(1);
    expect(working[0]!.phase).toBe(BuildPhase.ToSource);
    expect(after.families).toHaveLength(FAMILIES_PER_PARTY);
  });

  it("shows a foundation from the moment it is placed", () => {
    // A site has to be visible and unmistakable while its wood is still being carried, or the
    // placement reads as having failed.
    const { runtime, state } = settled();
    const after = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    expect(buildStateOf(site(after)!)).toBe("foundation");
  });

  it("refuses a site outside the settlement's reach", () => {
    const { runtime, state } = settled();
    const events: SimEvent[] = [];
    const far = run(
      state,
      runtime,
      [place(near(state, ZONE_RADIUS + 50).x, near(state, ZONE_RADIUS + 50).z)],
      events,
    );
    expect(site(far)).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ reason: "out-of-settlement-range" });
  });

  it("refuses a site overlapping another building, whatever the rotation", () => {
    // Both circles, so the answer cannot depend on either angle — which is the entire reason the
    // simulation is allowed to store a rotation it never reads.
    const { runtime, state } = settled();
    for (const rot of [0, 6, 11, 17, 23]) {
      const events: SimEvent[] = [];
      const onCamp = run(
        state,
        runtime,
        [place(camp(state).x, camp(state).z, BuildingKind.Hut, rot)],
        events,
      );
      expect(site(onCamp), `rot ${rot}`).toBeUndefined();
      expect(events.at(-1), `rot ${rot}`).toMatchObject({ reason: "overlaps-building" });
    }
  });

  it("refuses more wood than the settlement has", () => {
    // Emptied down to two logs. A Warehouse at eight would be the obvious thing to try, and it is
    // AFFORDABLE from the ten a party carries — which is deliberate, so the first Warehouse is
    // within reach, and which made the first version of this test assert the opposite of the truth.
    const { runtime, state } = settled();
    const broke: GameState = {
      ...state,
      buildings: state.buildings.map((b) => ({
        ...b,
        stock: b.stock.map((n, g) => (g === Good.Wood ? 2 : n)),
      })),
    };
    const events: SimEvent[] = [];
    const after = run(broke, runtime, [place(near(broke, CLEAR).x, near(broke, CLEAR).z)], events);
    expect(after.buildings).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ reason: "not-enough-wood" });
  });

  it("refuses a kind the build menu does not offer", () => {
    // A hand-built command must not be able to conjure a second settlement core.
    const { runtime, state } = settled();
    const events: SimEvent[] = [];
    const after = run(
      state,
      runtime,
      [place(near(state, CLEAR).x, near(state, CLEAR).z, BuildingKind.Camp)],
      events,
    );
    expect(after.buildings).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ reason: "unknown-building-kind" });
  });

  it("caps sites per settlement, because each one occupies a family", () => {
    const { runtime, state } = settled();
    let current = state;
    for (let n = 0; n < MAX_SITES_PER_SETTLEMENT; n++) {
      current = run(current, runtime, [
        place(near(state, CLEAR + n * 12, 40).x, near(state, CLEAR + n * 12, 40).z),
      ]);
    }
    expect(current.buildings.filter((b) => b.built === 0)).toHaveLength(MAX_SITES_PER_SETTLEMENT);
    const events: SimEvent[] = [];
    current = run(
      current,
      runtime,
      [place(near(state, CLEAR, -40).x, near(state, CLEAR, -40).z)],
      events,
    );
    expect(events.at(-1)).toMatchObject({ reason: "too-many-sites" });
  });

  it("refuses when every family is already busy", () => {
    // A site nobody will ever build is worse than a refused command: it silently stalls.
    const { runtime, state } = settled();
    const allBusy: GameState = {
      ...state,
      families: state.families.map((f) => ({ ...f, siteId: 99, phase: BuildPhase.ToSource })),
    };
    const events: SimEvent[] = [];
    run(allBusy, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)], events);
    expect(events.at(-1)).toMatchObject({ reason: "no-idle-family" });
  });
});

describe("hauling and building", () => {
  it("walks a load per trip, then stands and builds", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    const trips = site(current)!.owed;
    expect(trips).toBe(3);

    // Progress must not start while anything is still owed.
    current = until(current, runtime, (s) => site(s)!.owed === trips - 1);
    expect(site(current)!.progress).toBe(0);

    current = until(current, runtime, (s) => site(s)!.owed === 0);
    // The last load has landed and the family stays to build rather than walking away.
    const builder = current.families.find((f) => f.siteId === site(current)!.id)!;
    expect(builder.phase).toBe(BuildPhase.Building);

    current = until(current, runtime, (s) => site(s)!.built === 1);
    expect(site(current)!.progress).toBe(BUILD_TICKS);
    // And the family is free again.
    expect(current.families.every((f) => f.siteId === 0)).toBe(true);
  });

  it("walks through all five construction states in order, and holds the three middle ones evenly", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    const seen: string[] = [];
    const held = new Map<string, number>();
    for (let k = 0; k < 6000 && site(current)!.built === 0; k++) {
      const stage = buildStateOf(site(current)!);
      if (seen.at(-1) !== stage) seen.push(stage);
      held.set(stage, (held.get(stage) ?? 0) + 1);
      current = run(current, runtime);
    }
    // Four states while it is going up; `finished` arrives with `built`, which is what ends the loop.
    expect(seen).toEqual(["foundation", "stage1", "stage2", "stage3"]);
    expect(buildStateOf(site(current)!)).toBe("finished");

    // The three raising states hold for equal thirds. This is the assertion the old split failed: it
    // divided the build into four and then clamped, so `stage1` lasted twice as long as the others and
    // `finished` flashed for a single tick before `built` took over — one long step, two short ones and a
    // flicker, where a player should see three even ones.
    const third = BUILD_TICKS / 3;
    expect(held.get("stage1")).toBe(third);
    expect(held.get("stage2")).toBe(third);
    // A third plus ONE, and the extra tick is worth naming rather than smoothing over: `progress` is
    // clamped at `BUILD_TICKS` by the site's own loop, while `built` is set by the family's phase timer
    // expiring — which happens on the following tick. So there is exactly one tick where the building is
    // fully progressed and not yet finished. Invisible at 20 Hz, and asserted so that a future change to
    // either clock shows up here as a number rather than as a drifting animation.
    expect(held.get("stage3")).toBe(third + 1);
    expect(held.get("finished")).toBeUndefined();
  });

  it("gives every leg of the haul a duration the renderer can walk along", () => {
    // The figure interpolates `phaseTicks` against `haulPhaseTicks`, and it used to read the WORK cycle's
    // `workTicks`/`travelTicks` instead — which are 0 and 1 for a builder. So the fraction walked came out
    // as 1 on every tick and the figure sat at its destination for the whole leg, snapping between store
    // and site rather than walking. Asserted as the two properties that made it visible: a walking leg is
    // longer than a tick, and the timer actually moves through it.
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    const site0 = site(current)!;
    const store = current.buildings.find((b) => b.id === site0.sourceId);
    expect(store, "the wood came from somewhere").toBeDefined();

    const legs = [BuildPhase.ToSource, BuildPhase.ToSite] as const;
    for (const phase of legs) {
      const total = haulPhaseTicks(phase, site0, store, TICK_RATE);
      expect(total, `${phase} should take more than a tick to walk`).toBeGreaterThan(1);
    }

    // And the timer sweeps the whole range rather than sitting at either end. Sampled across one leg.
    const seen = new Set<number>();
    for (let k = 0; k < 4000 && seen.size < 3; k++) {
      const builder = current.families.find((f) => f.siteId !== 0);
      if (builder && builder.phase === BuildPhase.ToSite) seen.add(builder.phaseTicks);
      current = run(current, runtime);
    }
    expect(seen.size, "the loaded leg should pass through several distinct timer values").toBe(3);
  });

  it("reports the finished building once", () => {
    const { runtime, state } = settled();
    const events: SimEvent[] = [];
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    for (let k = 0; k < 6000 && site(current)!.built === 0; k++) {
      current = run(current, runtime, [], events);
    }
    const finished = events.filter((e) => e.type === "buildingFinished");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ owner: 0, kind: BuildingKind.Hut });
  });

  it("spends at least one transfer per load", () => {
    // Loading and unloading are what make eight loads feel like an undertaking rather than an
    // instant purchase.
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    let loading = 0;
    for (let k = 0; k < 3000 && site(current)!.owed > 0; k++) {
      const builder = current.families.find((f) => f.siteId !== 0)!;
      if (builder.phase === BuildPhase.Loading) loading++;
      current = run(current, runtime);
    }
    expect(loading).toBeGreaterThanOrEqual(TRANSFER_TICKS);
  });

  it("stops building if its family is taken away", () => {
    // Progress is driven by the family standing there, so a site whose builder vanishes must stall
    // rather than finish itself.
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    current = until(current, runtime, (s) => site(s)!.owed === 0);
    current = run(current, runtime);
    const progressed = site(current)!.progress;
    expect(progressed).toBeGreaterThan(0);

    const abandoned: GameState = {
      ...current,
      families: current.families.map((f) => ({
        ...f,
        siteId: 0,
        phase: BuildPhase.Idle,
        phaseTicks: 0,
      })),
    };
    const later = until(abandoned, runtime, (s) => s.tick === abandoned.tick + 50);
    expect(site(later)!.progress).toBe(progressed);
    expect(site(later)!.built).toBe(0);
  });
});

describe("cancelling and demolishing", () => {
  it("refunds a cancelled site and frees its family", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    const id = site(current)!.id;
    current = run(current, runtime, [{ type: "cancelBuilding", owner: 0, buildingId: id }]);
    expect(site(current)).toBeUndefined();
    expect(spendableWood(current.buildings, 1)).toBe(CARRIED_WOOD);
    expect(current.families.every((f) => f.siteId === 0)).toBe(true);
  });

  it("will not cancel something already built", () => {
    // Cancelling refunds; demolishing does not. Letting a finished building be cancelled would make
    // every building a full refund on demand.
    const { runtime, state } = settled();
    const events: SimEvent[] = [];
    run(state, runtime, [{ type: "cancelBuilding", owner: 0, buildingId: camp(state).id }], events);
    expect(events.at(-1)).toMatchObject({ reason: "already-built" });
  });

  it("never demolishes the settlement's core", () => {
    const { runtime, state } = settled();
    const events: SimEvent[] = [];
    const after = run(
      state,
      runtime,
      [{ type: "demolishBuilding", owner: 0, buildingId: camp(state).id }],
      events,
    );
    expect(after.buildings).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ reason: "core-not-upgradable" });
  });

  it("spills a demolished store's contents into the settlement, without refunding its cost", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [
      place(near(state, CLEAR).x, near(state, CLEAR).z, BuildingKind.LogStorage),
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.LogStorage && b.built === 1),
    );
    const shed = current.buildings.find((b) => b.kind === BuildingKind.LogStorage)!;
    // Put something in it, then pull it down.
    const stocked: GameState = {
      ...current,
      buildings: current.buildings.map((b) =>
        b.id === shed.id ? { ...b, stock: b.stock.map((n, g) => (g === Good.Wood ? 4 : n)) } : b,
      ),
    };
    const woodBefore = spendableWood(stocked.buildings, 1);
    const after = run(stocked, runtime, [
      { type: "demolishBuilding", owner: 0, buildingId: shed.id },
    ]);
    expect(after.buildings.some((b) => b.id === shed.id)).toBe(false);
    // The four logs survived; the three it cost to build did not come back.
    expect(spendableWood(after.buildings, 1)).toBe(woodBefore);
  });
});

describe("construction in the checksum and the snapshot", () => {
  it("changes the checksum when a site is placed", () => {
    const { runtime, state } = settled();
    const before = checksumState(state, ctx, SIM_VERSION);
    const after = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    expect(checksumState(after, ctx, SIM_VERSION)).not.toBe(before);
  });

  it("round-trips a site mid-haul, exactly", () => {
    // The rejoin path. A builder halfway through its third trip has to come back on the same tick of
    // the same phase, or the two peers finish the building at different times.
    const { runtime, state } = settled();
    let current = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);
    current = until(current, runtime, (s) => site(s)!.owed === 2);
    current = run(current, runtime);

    const restored = fromSnapshot(toSnapshot(current));
    expect(restored.buildings).toEqual(current.buildings);
    expect(restored.families).toEqual(current.families);
    expect(checksumState(restored, ctx, SIM_VERSION)).toBe(
      checksumState(current, ctx, SIM_VERSION),
    );
  });

  it("finishes at the same tick after a round trip as without one", () => {
    const { runtime, state } = settled();
    const placed = run(state, runtime, [place(near(state, CLEAR).x, near(state, CLEAR).z)]);

    const straight = until(placed, runtimeFor(ctx), (s) => site(s)!.built === 1);
    const viaSnapshot = until(
      fromSnapshot(toSnapshot(placed)),
      runtimeFor(ctx),
      (s) => site(s)!.built === 1,
    );
    expect(viaSnapshot.tick).toBe(straight.tick);
    expect(checksumState(viaSnapshot, ctx, SIM_VERSION)).toBe(
      checksumState(straight, ctx, SIM_VERSION),
    );
  });
});
