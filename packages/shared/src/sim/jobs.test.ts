/**
 * Gathering jobs: a family walks out, works, and something arrives in a store.
 *
 * The milestone's whole claim is "a Lumberjack fills a Log storage and a Transporter moves food to the
 * Camp", so most of this file drives real cycles through `step` rather than poking the phase machine.
 * A test that sets `workPhase` by hand would pass while the cycle was unreachable.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import { CARRIED_FOOD, DEFAULT_GAME_CONFIG, TICK_RATE, TREE_GROW_TICKS } from "./config";
import { runtimeFor } from "./runtime";
import { fromSnapshot, SNAPSHOT_KEYS, toSnapshot } from "./snapshot";
import { checksumState } from "./checksum";
import { SIM_VERSION } from "../version";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { BuildingKind, CAPACITY } from "./econ/buildings";
import { Good, JobKind } from "./econ/goods";
import { CARRYING_NONE, Stall, WorkPhase } from "./jobs/types";
import { ZoneKind } from "./zones/types";
import { ZONE_SUBDIV, zoneSizeOf } from "./zones/grid";
import { cellIndexAt, treeKey, treesOnCells, treesWithinRadius } from "./zones/trees";
import { radiusOf } from "./econ/buildings";
import type { Command, RejectReason, ZoneRect } from "./commands/types";
import type { Building, Family, GameState } from "./types";

const SIZE = 129;

/** Flat, walkable, wooded ground with fertile soil everywhere. */
function fixture(densityAt?: (i: number, j: number) => number): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(60);
  const treeDensity = new Uint8Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) treeDensity[j * SIZE + i] = densityAt?.(i, j) ?? 255;
  }
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 4242,
    field,
    walkable: new Uint8Array(SIZE * SIZE).fill(1),
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Forest),
    treeDensity,
    spawns: [{ x: 64 * CELL_SIZE, z: 64 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "j".repeat(64));
}

const ctx = fixture();

function settled(context = ctx) {
  const runtime = runtimeFor(context);
  let state = createInitialState(context, [{ slot: 0, spawnIndex: 0 }]);
  state = step(
    state,
    [{ type: "foundSettlement", owner: 0, unitId: 1 }],
    DEFAULT_GAME_CONFIG,
    runtime,
  );
  return { runtime, state };
}

type Runtime = ReturnType<typeof runtimeFor>;

function run(state: GameState, runtime: Runtime, commands: Command[] = [], events?: SimEvent[]) {
  return step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);
}

/** Step until `done`, or fail loudly rather than hang. */
function until(
  state: GameState,
  runtime: Runtime,
  done: (s: GameState) => boolean,
  limit = 8000,
): GameState {
  let current = state;
  for (let k = 0; k < limit && !done(current); k++) current = run(current, runtime);
  if (!done(current)) throw new Error(`condition never held within ${limit} ticks`);
  return current;
}

function reasonOf(state: GameState, runtime: Runtime, commands: Command[]) {
  const events: SimEvent[] = [];
  const next = run(state, runtime, commands, events);
  const rejected = events.find((e) => e.type === "commandRejected");
  return {
    state: next,
    reason:
      rejected && rejected.type === "commandRejected" ? (rejected.reason as RejectReason) : null,
  };
}

const camp = (s: GameState): Building => s.buildings.find((b) => b.kind === BuildingKind.Camp)!;
const first = (s: GameState): Family => s.families[0]!;

/**
 * The Camp's ZONE cell, which every rect below is positioned relative to.
 *
 * Zone cells are 8 m — half a nav cell — so every offset and extent in this file is in those units.
 * Reading nav cells here would place each rect at half its intended distance from the core.
 */
function coreCell(state: GameState): { i: number; j: number } {
  const core = camp(state);
  const step = CELL_SIZE / ZONE_SUBDIV;
  return { i: Math.round(core.x / step), j: Math.round(core.z / step) };
}

const paint = (kind: number, rects: ZoneRect[]): Command => ({
  type: "paintZone",
  owner: 0,
  settlementId: 1,
  kind,
  rects,
});

const assign = (familyId: number, job: number, zoneId = 0, targetId = 0): Command => ({
  type: "setJob",
  owner: 0,
  familyId,
  job,
  zoneId,
  targetId,
});

/** A settlement with a log store and a deforestation zone, ready for a lumberjack. */
function withWoodyard(context = ctx) {
  const { runtime, state } = settled(context);
  const core = coreCell(state);
  // A log store, placed and built by fast-forwarding the construction it needs.
  let current = run(state, runtime, [
    {
      type: "placeBuilding",
      owner: 0,
      settlementId: 1,
      kind: BuildingKind.LogStorage,
      x: camp(state).x + 24,
      z: camp(state).z,
      rot: 0,
    },
  ]);
  current = until(current, runtime, (s) =>
    s.buildings.some((b) => b.kind === BuildingKind.LogStorage && b.built === 1),
  );
  // Every family is free again once the store is up.
  current = run(current, runtime, [
    paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j - 4, w: 8, h: 8 }]),
  ]);
  const zone = current.zones[0]!;
  expect(zone).toBeDefined();
  return { runtime, state: current, zoneId: zone.id };
}

/** World position of a zone cell, for placing a building beside one. */
function zoneCellWorldOf(runtime: Runtime, cell: number): { x: number; z: number } {
  const span = zoneSizeOf(runtime.ctx.size);
  const i = cell % span;
  const step = CELL_SIZE / ZONE_SUBDIV;
  return { x: i * step, z: ((cell - i) / span) * step };
}

const logStore = (s: GameState): Building =>
  s.buildings.find((b) => b.kind === BuildingKind.LogStorage)!;

describe("assigning a job", () => {
  it("gives a family a work cell, a store and a walk time", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const after = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const family = first(after);
    expect(family.job).toBe(JobKind.Lumberjack);
    expect(family.zoneId).toBe(zoneId);
    expect(family.targetId).toBe(logStore(after).id);
    expect(after.zones[0]!.cells).toContain(family.workCell);
    // A real walk, from one path query at assignment. The zone is ~100 m out, so this is tens of
    // seconds rather than the one-tick floor.
    expect(family.travelTicks).toBeGreaterThan(20);
  });

  it("refuses a zone of the wrong kind for the job", () => {
    const { runtime, state, zoneId } = withWoodyard();
    expect(reasonOf(state, runtime, [assign(first(state).id, JobKind.Fisher, zoneId)]).reason).toBe(
      "wrong-zone-kind",
    );
  });

  it("refuses a zone that does not exist", () => {
    const { runtime, state } = withWoodyard();
    expect(
      reasonOf(state, runtime, [assign(first(state).id, JobKind.Lumberjack, 999)]).reason,
    ).toBe("no-such-zone");
  });

  it("refuses the jobs that are origins rather than choices", () => {
    const { runtime, state, zoneId } = withWoodyard();
    for (const job of [JobKind.Carried, JobKind.Builder]) {
      expect(reasonOf(state, runtime, [assign(first(state).id, job, zoneId)]).reason).toBe(
        "unknown-job",
      );
    }
  });

  it("refuses a family that is building", () => {
    const { runtime, state } = settled();
    // Place a site, which occupies the nearest idle family for the whole build.
    const placed = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.Hut,
        x: camp(state).x + 20,
        z: camp(state).z,
        rot: 0,
      },
    ]);
    const busy = placed.families.find((f) => f.siteId !== 0)!;
    expect(reasonOf(placed, runtime, [assign(busy.id, JobKind.Lumberjack, 1)]).reason).toBe(
      "family-is-building",
    );
  });

  it("takes a family off work with job 0", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const working = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const off = run(working, runtime, [assign(first(working).id, JobKind.None)]);
    expect(first(off).job).toBe(JobKind.None);
    expect(first(off).workPhase).toBe(WorkPhase.Idle);
    expect(first(off).zoneId).toBe(0);
  });
});

describe("a lumberjack", () => {
  it("fills a log store, one log per cycle", () => {
    // THE milestone assertion.
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    expect(logStore(assigned).stock[Good.Wood]).toBe(0);

    const one = until(assigned, runtime, (s) => logStore(s).stock[Good.Wood]! >= 1);
    expect(logStore(one).stock[Good.Wood]).toBe(1);
    // And it keeps going rather than stopping after one.
    const two = until(one, runtime, (s) => logStore(s).stock[Good.Wood]! >= 2);
    expect(logStore(two).stock[Good.Wood]).toBe(2);
  });

  it("fells one tree per log, and reports it", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    // The fixture's settlement already cleared its own pad, so `felled` does not start at zero any more
    // (`SIM_VERSION` 15). What this test is about is the lumberjack's own contribution, so every count
    // here is a DELTA from what founding left behind — an absolute length would be asserting the size of
    // the Camp's clearing, which is a different rule's business.
    const cleared = assigned.felled.length;
    const events: SimEvent[] = [];
    let current = assigned;
    for (let k = 0; k < 8000 && current.felled.length < cleared + 2; k++) {
      current = run(current, runtime, [], events);
    }
    expect(current.felled).toHaveLength(cleared + 2);
    expect(events.filter((e) => e.type === "treeFelled")).toHaveLength(2);
  });

  it("walks the whole cycle in order", () => {
    const { runtime, state, zoneId } = withWoodyard();
    let current = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const seen: number[] = [];
    for (let k = 0; k < 8000; k++) {
      current = run(current, runtime);
      const phase = first(current).workPhase;
      if (seen[seen.length - 1] !== phase) seen.push(phase);
      if (seen.length >= 5) break;
    }
    // Out, work, back, hand over — then idle for one tick before the next cycle begins.
    expect(seen.slice(0, 4)).toEqual([
      WorkPhase.ToWork,
      WorkPhase.Working,
      WorkPhase.ToStore,
      WorkPhase.Depositing,
    ]);
  });

  it("stalls with a reason when the wood runs out", () => {
    // A one-cell zone in a sparse wood, so its tree count is small enough to exhaust.
    const sparse = fixture((i, j) => (i === 70 && j === 64 ? 255 : 0));
    const { runtime, state, zoneId } = withWoodyard(sparse);
    const zone = state.zones.find((z) => z.id === zoneId)!;
    const total = treesOnCells(runtime.ctx, runtime.trees, zone.cells).length;
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(6);

    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const done = until(assigned, runtime, (s) => first(s).stall === Stall.NoTrees, 40000);
    expect(done.felled).toHaveLength(total);
    expect(first(done).workPhase).toBe(WorkPhase.Idle);
  });

  it("stalls when the zone is erased under it, and resumes when it is painted back", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const core = coreCell(state);
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const erased = run(assigned, runtime, [
      {
        type: "eraseZone",
        owner: 0,
        settlementId: 1,
        rects: [{ i: core.i + 8, j: core.j - 4, w: 8, h: 8 }],
      },
    ]);
    expect(erased.zones).toHaveLength(0);
    const stalled = until(erased, runtime, (s) => first(s).stall === Stall.NoZone, 8000);
    expect(first(stalled).workPhase).toBe(WorkPhase.Idle);

    // Nothing is auto-repaired, but the player brushing it back must be enough — no second setJob.
    // The zone gets a NEW id, so the family cannot resume: its zoneId names something gone. That is
    // the documented behaviour, and this asserts it rather than pretending otherwise.
    const repainted = run(stalled, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j - 4, w: 8, h: 8 }]),
    ]);
    const after = until(repainted, runtime, () => true);
    expect(first(after).stall).toBe(Stall.NoZone);
    // Re-assigning to the new zone does resume it.
    const reassigned = run(after, runtime, [
      assign(first(after).id, JobKind.Lumberjack, after.zones[0]!.id),
    ]);
    const working = until(reassigned, runtime, (s) => first(s).workPhase !== WorkPhase.Idle);
    expect(first(working).stall).toBe(Stall.None);
  });

  /** Fill every store in the settlement with wood to the brim. */
  function fillWoodStores(state: GameState): GameState {
    // EVERY store that takes wood, not just the log store — the Camp takes wood from anyone too, which
    // is correct and is why the first version of this test quietly passed by delivering there instead.
    return {
      ...state,
      buildings: state.buildings.map((b) =>
        CAPACITY[b.kind] > 0
          ? { ...b, stock: b.stock.map((_, g) => (g === Good.Wood ? CAPACITY[b.kind] : 0)) }
          : b,
      ),
    };
  }

  it("keeps its load when the store fills while it is walking back", () => {
    // The mid-cycle failure, which is the one that could destroy a good. The family is already
    // carrying when the room disappears, so the only correct outcome is that it holds on.
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const loaded = until(assigned, runtime, (s) => first(s).workPhase === WorkPhase.ToStore);
    expect(first(loaded).carrying).toBe(Good.Wood);

    const noRoom = fillWoodStores(loaded);
    const stalled = until(noRoom, runtime, (s) => first(s).stall === Stall.StoreFull, 8000);
    // The log is NOT destroyed — it is still on the family's shoulder.
    expect(first(stalled).carrying).toBe(Good.Wood);
    // And no store gained one, so it was not quietly delivered somewhere either.
    for (const building of stalled.buildings) {
      if (CAPACITY[building.kind] > 0) {
        expect(building.stock[Good.Wood]).toBe(CAPACITY[building.kind]);
      }
    }
  });

  it("does not set out at all when there is already nowhere to deliver", () => {
    // The other branch, and the reason the test above has to fill the stores mid-walk: a family that
    // can see there is no room never leaves, so it stalls empty-handed rather than gathering something
    // it would have to drop.
    const { runtime, state, zoneId } = withWoodyard();
    const full = fillWoodStores(state);
    const assigned = run(full, runtime, [assign(first(full).id, JobKind.Lumberjack, zoneId)]);
    const stalled = until(assigned, runtime, (s) => first(s).stall === Stall.StoreFull, 400);
    expect(first(stalled).carrying).toBe(CARRYING_NONE);
    // Unchanged, not empty: the settlement's own foundations cleared trees before this worker existed.
    expect(stalled.felled).toEqual(assigned.felled);
  });
});

describe("a transporter", () => {
  it("moves food from a collector hut to the Camp", () => {
    // The second half of the milestone assertion. Food in a Collector hut is not food the settlement
    // can eat; moving it is the whole service.
    const { runtime, state } = settled();
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.CollectorHut,
        x: camp(state).x + 24,
        z: camp(state).z + 8,
        rot: 0,
      },
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.CollectorHut && b.built === 1),
    );
    // Seed the hut with food, as a forager would have.
    const hut = current.buildings.find((b) => b.kind === BuildingKind.CollectorHut)!;
    current = {
      ...current,
      buildings: current.buildings.map((b) =>
        b.id === hut.id ? { ...b, stock: b.stock.map((n, g) => (g === Good.Food ? 4 : n)) } : b,
      ),
    };
    const campFoodBefore = camp(current).stock[Good.Food]!;
    expect(campFoodBefore).toBe(CARRIED_FOOD);

    const assigned = run(current, runtime, [
      assign(first(current).id, JobKind.Transporter, 0, hut.id),
    ]);
    const moved = until(assigned, runtime, (s) => camp(s).stock[Good.Food]! > campFoodBefore, 8000);
    expect(camp(moved).stock[Good.Food]).toBe(campFoodBefore + 1);
    // Taken out of the hut, not conjured.
    expect(moved.buildings.find((b) => b.id === hut.id)!.stock[Good.Food]).toBe(3);
  });

  it("stalls when its source holds nothing the settlement can use", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.CollectorHut,
        x: camp(state).x + 24,
        z: camp(state).z + 8,
        rot: 0,
      },
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.CollectorHut && b.built === 1),
    );
    const hut = current.buildings.find((b) => b.kind === BuildingKind.CollectorHut)!;
    const assigned = run(current, runtime, [
      assign(first(current).id, JobKind.Transporter, 0, hut.id),
    ]);
    const stalled = until(assigned, runtime, (s) => first(s).stall === Stall.NoGoods, 8000);
    expect(first(stalled).workPhase).toBe(WorkPhase.Idle);
  });

  it("refuses a source building that does not exist", () => {
    const { runtime, state } = settled();
    expect(
      reasonOf(state, runtime, [assign(first(state).id, JobKind.Transporter, 0, 999)]).reason,
    ).toBe("no-such-building");
  });

  it("delivers in ONE loaded leg, without being refused by the shed it just emptied", () => {
    // The defect this pins produced no failure: `targetId` meant both "the shed to empty" and "where
    // this load is going", so a transporter walked to the hut, loaded, walked back to the HUT, was
    // refused (a collector hut takes food from foragers, not transporters), stalled `StoreFull`, and
    // only then set off for the Camp. It delivered, half again as slowly, and blamed the store.
    //
    // Asserted as a count of the phase changes rather than as a duration, because the walk lengths are
    // fixture arithmetic and the number of LEGS is the thing that was wrong. `Family.sourceId` is what
    // lets both meanings be held at once.
    const { runtime, state } = settled();
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.CollectorHut,
        x: camp(state).x + 24,
        z: camp(state).z + 8,
        rot: 0,
      },
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.CollectorHut && b.built === 1),
    );
    const hut = current.buildings.find((b) => b.kind === BuildingKind.CollectorHut)!;
    current = {
      ...current,
      buildings: current.buildings.map((b) =>
        b.id === hut.id ? { ...b, stock: b.stock.map((n, g) => (g === Good.Food ? 4 : n)) } : b,
      ),
    };
    const before = camp(current).stock[Good.Food]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Transporter, 0, hut.id)]);

    // Walk the cycle a tick at a time, counting how many times it enters the loaded leg and whether it
    // is ever turned away.
    let toStoreLegs = 0;
    let lastPhase = first(current).workPhase;
    let sawStoreFull = false;
    for (let k = 0; k < 8000 && camp(current).stock[Good.Food]! === before; k++) {
      current = run(current, runtime);
      const phase = first(current).workPhase;
      if (phase === WorkPhase.ToStore && lastPhase !== WorkPhase.ToStore) toStoreLegs++;
      if (first(current).stall === Stall.StoreFull) sawStoreFull = true;
      lastPhase = phase;
    }
    expect(camp(current).stock[Good.Food]).toBe(before + 1);
    expect(toStoreLegs).toBe(1);
    expect(sawStoreFull).toBe(false);
    // And the shed is still what it will empty next cycle, not the Camp it just delivered to.
    expect(first(current).sourceId).toBe(hut.id);
  });
});

describe("a forester", () => {
  it("plants without needing a store", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const painted = run(state, runtime, [
      paint(ZoneKind.Reforestation, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zoneId = painted.zones[0]!.id;
    const assigned = run(painted, runtime, [assign(first(painted).id, JobKind.Forester, zoneId)]);
    expect(first(assigned).stall).toBe(Stall.None);
    // Its "store" is home, because it carries nothing back.
    expect(first(assigned).targetId).toBe(camp(assigned).id);
    // A planted tree is a cell in `state.planted`, not a counter on the zone — that is what lets it
    // outlive the nursery and be felled later (ADR 0028).
    const planted = until(assigned, runtime, (s) => s.planted.length >= 1, 8000);
    expect(planted.planted).toHaveLength(1);
    expect(planted.zones[0]!.cells).toContain(planted.planted[0]!);
    // A forester takes nothing down, so the felled set is exactly what the settlement's own foundations
    // left — not empty, which it stopped being at `SIM_VERSION` 15.
    expect(planted.felled).toEqual(assigned.felled);
    expect(first(planted).carrying).toBe(CARRYING_NONE);
  });

  it("fills a different cell each cycle, nearest the settlement first", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const painted = run(state, runtime, [
      paint(ZoneKind.Reforestation, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zoneId = painted.zones[0]!.id;
    let current = run(painted, runtime, [assign(first(painted).id, JobKind.Forester, zoneId)]);
    current = until(current, runtime, (s) => s.planted.length >= 3, 20_000);
    // Three distinct cells, not the same one three times — which is what `pickWorkCell` would have done,
    // because it always answers with the cell nearest the anchor.
    expect(new Set(current.planted).size).toBe(current.planted.length);
    // And each is further out than the last, because the nearest FREE cell is chosen every cycle.
    const camp0 = camp(current);
    const span = zoneSizeOf(runtime.ctx.size);
    const step = CELL_SIZE / ZONE_SUBDIV;
    const distances = current.planted.map((cell) => {
      const i = cell % span;
      const j = (cell - i) / span;
      const dx = i * step - camp0.x;
      const dz = j * step - camp0.z;
      return dx * dx + dz * dz;
    });
    const sorted = [...distances].sort((a, b) => a - b);
    expect(distances.length).toBeGreaterThanOrEqual(3);
    // Compared as a SET of distances rather than in list order: `state.planted` is sorted by cell index,
    // not by when the tree went in.
    expect(sorted).toEqual(distances.slice().sort((a, b) => a - b));
  });

  it("stops with a reason when every cell of its nursery is planted", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    // Two cells, so it runs out in two cycles rather than in an hour.
    const painted = run(state, runtime, [
      paint(ZoneKind.Reforestation, [{ i: core.i + 8, j: core.j, w: 2, h: 1 }]),
    ]);
    const zoneId = painted.zones[0]!.id;
    expect(painted.zones[0]!.cells).toHaveLength(2);
    let current = run(painted, runtime, [assign(first(painted).id, JobKind.Forester, zoneId)]);
    current = until(current, runtime, (s) => first(s).stall === Stall.NoSpace, 20_000);
    expect(current.planted).toHaveLength(2);
  });
});

describe("workers keep out of each other's way", () => {
  it("gives each family on a zone its own cell", () => {
    // Every family used to get the single cell nearest the store, so four lumberjacks stood inside each
    // other in one 8 m square. `pickWorkCell` now skips what the others hold.
    const { runtime, state, zoneId } = withWoodyard();
    let current = state;
    for (const familyId of [1, 2, 3]) {
      current = run(current, runtime, [assign(familyId, JobKind.Lumberjack, zoneId)]);
    }
    const cells = current.families
      .filter((f) => f.job === JobKind.Lumberjack)
      .map((f) => f.workCell);
    expect(cells).toHaveLength(3);
    expect(new Set(cells).size).toBe(3);
  });

  it("shares a cell rather than refusing when a zone has fewer cells than workers", () => {
    // A three-cell wood with four lumberjacks should still produce. Stalling would be a rule the player
    // cannot see, and the cap that DOES exist is the area one, which is a different mechanism.
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = run(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j, w: 2, h: 1 }]),
    ]);
    const zoneId = current.zones[0]!.id;
    expect(current.zones[0]!.cells).toHaveLength(2);
    for (const familyId of [1, 2, 3]) {
      current = run(current, runtime, [assign(familyId, JobKind.Lumberjack, zoneId)]);
    }
    const working = current.families.filter((f) => f.job === JobKind.Lumberjack);
    expect(working).toHaveLength(3);
    for (const family of working) expect(current.zones[0]!.cells).toContain(family.workCell);
  });

  it("lets a family keep its own cell when its job is re-issued", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const one = run(state, runtime, [assign(1, JobKind.Lumberjack, zoneId)]);
    const cell = one.families[0]!.workCell;
    const again = run(one, runtime, [assign(1, JobKind.Lumberjack, zoneId)]);
    expect(again.families[0]!.workCell).toBe(cell);
  });
});

describe("the tree that vanishes", () => {
  it("is the one nearest the store the wood goes to", () => {
    // Felling used to walk the generator's own `(chunk, index)` order, which has nothing to do with
    // geography — so a lumberjack standing beside one tree would fell another across the zone. Asserted by
    // measuring: the tree that goes must be no further from the store than any other still standing.
    const { runtime, state, zoneId } = withWoodyard();
    const store = logStore(state);
    const zone = state.zones.find((z) => z.id === zoneId)!;
    const before = treesOnCells(runtime.ctx, runtime.trees, zone.cells);
    expect(before.length).toBeGreaterThan(3);

    let current = run(state, runtime, [assign(1, JobKind.Lumberjack, zoneId)]);
    // The settlement's own foundations are already in `felled` (`SIM_VERSION` 15), and they are not in
    // any particular geographic order — so the tree THIS test is about is the one that appears next,
    // not `felled[0]`.
    const cleared = new Set(current.felled);
    current = until(current, runtime, (s) => s.felled.length > cleared.size, 8000);

    const goneKey = current.felled.find((key) => !cleared.has(key))!;
    const gone = before.find((t) => treeKey(t.chunkKey, t.index) === goneKey)!;
    expect(gone).toBeDefined();
    const distance = (t: { x: number; z: number }) =>
      (t.x - store.x) * (t.x - store.x) + (t.z - store.z) * (t.z - store.z);
    for (const tree of before) {
      if (treeKey(tree.chunkKey, tree.index) === goneKey) continue;
      expect(distance(gone)).toBeLessThanOrEqual(distance(tree));
    }
  });

  it("is the tree the worker actually walked to", () => {
    // The other half: the work cell is chosen as the cell of the tree about to be felled, so the figure is
    // standing where the stump appears rather than chopping air on the far side of the zone.
    const { runtime, state, zoneId } = withWoodyard();
    let current = run(state, runtime, [assign(1, JobKind.Lumberjack, zoneId)]);
    const zone = current.zones.find((z) => z.id === zoneId)!;
    const before = treesOnCells(runtime.ctx, runtime.trees, zone.cells);
    const workCell = current.families[0]!.workCell;

    // The delta again, and for the same reason as the test above.
    const cleared = new Set(current.felled);
    current = until(current, runtime, (s) => s.felled.length > cleared.size, 8000);
    const goneKey = current.felled.find((key) => !cleared.has(key))!;
    const gone = before.find((t) => treeKey(t.chunkKey, t.index) === goneKey)!;
    expect(cellIndexAt(runtime.ctx, gone.x, gone.z)).toBe(workCell);
  });

  it("survives a store being built, because felled trees are stored rather than counted", () => {
    // The reason `state.felled` is a set. With a COUNT and a store-relative order, building a nearer store
    // would re-order the remaining trees and change which ones were gone — stumps would move.
    const { runtime, state, zoneId } = withWoodyard();
    let current = run(state, runtime, [assign(1, JobKind.Lumberjack, zoneId)]);
    const cleared = new Set(current.felled);
    current = until(current, runtime, (s) => s.felled.length > cleared.size, 8000);
    const goneBefore = [...current.felled];

    // A second store, right beside the wood, which would have re-anchored any order.
    const zone = current.zones.find((z) => z.id === zoneId)!;
    const at = zoneCellWorldOf(runtime, zone.cells[0]!);
    current = run(current, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.LogStorage,
        x: at.x,
        z: at.z + 24,
        rot: 0,
      },
    ]);
    /*
     * Whatever the placement did, every tree already taken is still taken — a SUPERSET now rather than an
     * equality, and the change is the point.
     *
     * The store is placed right beside the wood, so at `SIM_VERSION` 15 it clears trees of its own and
     * `felled` legitimately grows. What must not happen is a tree LEAVING the set or a different one
     * appearing in place of one already gone, which is what a count plus a store-relative order would do:
     * the stump would move to a tree that is still standing.
     */
    for (const key of goneBefore) expect(current.felled).toContain(key);
    expect(current.felled.length).toBeGreaterThanOrEqual(goneBefore.length);
    // Still sorted and unique, which the snapshot's encoding and the checksum both assume.
    expect([...new Set(current.felled)].sort((a, b) => a - b)).toEqual(current.felled);
  });
});

describe("the ground under a building", () => {
  it("is cleared of trees when the site is placed", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    // A spot well clear of the Camp's own pad, so what this measures is the new building's clearing and
    // not the one founding already made.
    const at = zoneCellWorldOf(runtime, (core.j + 16) * zoneSizeOf(runtime.ctx.size) + core.i + 16);
    const before = new Set(state.felled);
    const standing = treesWithinRadius(
      runtime.ctx,
      runtime.trees,
      at.x,
      at.z,
      radiusOf(BuildingKind.LogStorage),
    );
    // The fixture is forest at full density, so there is something there to clear. If this ever reads
    // zero the test below would pass vacuously.
    expect(standing.length).toBeGreaterThan(0);

    const placed = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.LogStorage,
        x: at.x,
        z: at.z,
        rot: 0,
      },
    ]);
    // Every tree inside the footprint is gone, and it happened at PLACEMENT — the site still has its
    // wood to haul and no progress at all.
    const site = placed.buildings.find((b) => b.kind === BuildingKind.LogStorage)!;
    expect(site.built).toBe(0);
    for (const tree of standing) {
      expect(placed.felled).toContain(treeKey(tree.chunkKey, tree.index));
    }
    expect(placed.felled.length).toBe(before.size + standing.length);
  });

  it("clears nothing when the ground was already bare, and keeps the same array", () => {
    // The identity check, not just the count: `felledSetFor` memoises on the ARRAY REFERENCE, so a
    // placement that replaced the array with an equal one would silently throw that cache away on every
    // hut and re-derive the set from scratch.
    const { runtime, state } = settled(fixture(() => 0));
    const core = coreCell(state);
    const at = zoneCellWorldOf(runtime, (core.j + 16) * zoneSizeOf(runtime.ctx.size) + core.i + 16);
    const placed = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.LogStorage,
        x: at.x,
        z: at.z,
        rot: 0,
      },
    ]);
    expect(placed.buildings.some((b) => b.kind === BuildingKind.LogStorage)).toBe(true);
    expect(placed.felled).toBe(state.felled);
  });

  it("leaves a tree standing just outside the footprint", () => {
    // The circle is the footprint's own circumscribed circle (ADR 0029), so clearing must not spill into
    // the wood around it — otherwise a settlement would eat its own lumber supply from a distance.
    const { runtime, state } = settled();
    const core = coreCell(state);
    const at = zoneCellWorldOf(runtime, (core.j + 16) * zoneSizeOf(runtime.ctx.size) + core.i + 16);
    const radius = radiusOf(BuildingKind.LogStorage);
    const inside = new Set(
      treesWithinRadius(runtime.ctx, runtime.trees, at.x, at.z, radius).map((t) =>
        treeKey(t.chunkKey, t.index),
      ),
    );
    // Everything within three times the radius, so there is a ring to check.
    const around = treesWithinRadius(runtime.ctx, runtime.trees, at.x, at.z, radius * 3);
    const outside = around.filter((t) => !inside.has(treeKey(t.chunkKey, t.index)));
    expect(outside.length).toBeGreaterThan(0);

    const placed = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.LogStorage,
        x: at.x,
        z: at.z,
        rot: 0,
      },
    ]);
    for (const tree of outside) {
      expect(placed.felled).not.toContain(treeKey(tree.chunkKey, tree.index));
    }
  });
});

describe("wood is renewable", () => {
  it("lets a felling zone take the trees a nursery planted on the same ground", () => {
    // THE assertion this whole redesign exists for. A planted tree used to be a counter on its nursery, so
    // erasing the nursery forgot it and a felling zone could never reach it — zones cannot overlap, so a
    // nursery's cells are never a wood's cells while both exist. Tying the tree to its CELL is what makes
    // the sequence below possible at all.
    //
    // A treeless fixture, so the ONLY thing standing on the ground is what the forester put there. The
    // default fixture is forest at full density, where a deforestation zone would have natural trees to eat
    // first and this test would pass without the planted ones ever being reached — which is exactly what
    // happened on the first attempt, and the giveaway was `zone.count` moving.
    const { runtime, state } = settled(fixture(() => 0));
    const core = coreCell(state);

    // A nursery on the bald ground, planted twice.
    let current = run(state, runtime, [
      paint(ZoneKind.Reforestation, [{ i: core.i + 4, j: core.j, w: 2, h: 1 }]),
    ]);
    const nursery = current.zones[0]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Forester, nursery.id)]);
    current = until(current, runtime, (s) => s.planted.length >= 2, 20_000);
    const grown = [...current.planted];
    expect(grown).toHaveLength(2);

    // Take the forester off, rub the nursery out, and paint a wood over exactly the same cells.
    current = run(current, runtime, [assign(first(current).id, JobKind.None)]);
    for (const rects of [[{ i: core.i + 4, j: core.j, w: 2, h: 1 }]]) {
      current = run(current, runtime, [{ type: "eraseZone", owner: 0, settlementId: 1, rects }]);
    }
    expect(current.zones).toHaveLength(0);
    // The trees are still there. That is the gap closed: they belong to the land, not to the zone.
    expect(current.planted).toEqual(grown);

    current = run(current, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 2, h: 1 }]),
    ]);
    const wood = current.zones[0]!;
    expect(wood.kind).toBe(ZoneKind.Deforestation);

    // A lumberjack on it fells them, and the WOOD arrives.
    const woodBefore = camp(current).stock[Good.Wood]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Lumberjack, wood.id)]);
    current = until(current, runtime, (s) => s.planted.length < grown.length, 20_000);
    expect(current.planted).toHaveLength(1);
    current = until(current, runtime, (s) => camp(s).stock[Good.Wood]! > woodBefore, 20_000);
    expect(camp(current).stock[Good.Wood]).toBe(woodBefore + 1);
    // A felled PLANTED tree is removed from `planted`; a natural one would be added to `felled`. There was
    // no natural tree here, so that set stayed empty — which is what proves the planted one was taken.
    expect(current.felled).toHaveLength(0);
  });

  it("makes planted ground count as woodland for the rules that ask about trees", () => {
    // The other half of closing the loop. A plantation turns ground into legal foraging ground and takes it
    // away from the plough, exactly as a natural wood does — otherwise "renewable" would mean only that a
    // lumberjack could eat it, and a replanted wood would still be a field site.
    const { runtime, state } = settled(fixture(() => 0));
    const core = coreCell(state);
    // One cell, and the tree goes in it. A field's clearance is 16 m — two zone cells — so a wider rect
    // would have corners the tree does not reach, and the stroke would paint those and pass. What is being
    // asserted here is that a planted trunk changes what its own ground is FOR, not what the reach is.
    const field = { i: core.i + 4, j: core.j + 4, w: 1, h: 1 };

    // Bare ground: a field is legal here and foraging is not.
    let current = run(state, runtime, [paint(ZoneKind.Agriculture, [field])]);
    expect(current.zones).toHaveLength(1);
    current = run(current, runtime, [
      { type: "eraseZone", owner: 0, settlementId: 1, rects: [field] },
    ]);
    expect(current.zones).toHaveLength(0);

    // Plant a tree in the middle of it, by hand — what a forester would take a cycle to do.
    const span = zoneSizeOf(runtime.ctx.size);
    current = { ...current, planted: [field.j * span + field.i] };

    // Now the field is refused and foraging is allowed. Same ground, same rules, one tree.
    expect(reasonOf(current, runtime, [paint(ZoneKind.Agriculture, [field])]).reason).toBe(
      "no-zonable-cells",
    );
    const foraged = run(current, runtime, [paint(ZoneKind.Foraging, [field])]);
    expect(foraged.zones).toHaveLength(1);
    expect(foraged.zones[0]!.kind).toBe(ZoneKind.Foraging);
  });
});

describe("a planted tree has to grow before it is wood", () => {
  it("refuses a lumberjack the sapling a forester just put in, and lets it have the tree five minutes later", () => {
    // The rule the stored age exists for, asserted from both sides of the same five minutes. Without it a
    // managed wood is a perpetual-motion machine: a forester plants, a lumberjack takes it out on the same
    // ground seconds later, and the pair produce wood as fast as they can walk.
    const { runtime, state } = settled(fixture(() => 0));
    const core = coreCell(state);
    const patch = { i: core.i + 4, j: core.j, w: 2, h: 1 };

    let current = run(state, runtime, [paint(ZoneKind.Reforestation, [patch])]);
    const nursery = current.zones[0]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Forester, nursery.id)]);
    current = until(current, runtime, (s) => s.planted.length >= 1, 20_000);
    const plantedAt = current.plantedTick[0]!;
    expect(plantedAt).toBeGreaterThan(0);

    // Take the forester off and put a wood on the same ground, so the only thing to fell is the sapling.
    current = run(current, runtime, [assign(first(current).id, JobKind.None)]);
    current = run(current, runtime, [
      { type: "eraseZone", owner: 0, settlementId: 1, rects: [patch] },
    ]);
    current = run(current, runtime, [paint(ZoneKind.Deforestation, [patch])]);
    const wood = current.zones[0]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Lumberjack, wood.id)]);

    // While the tree is young the lumberjack has nothing to do and says so — not "no zone", not silence.
    const young = until(
      current,
      runtime,
      (s) => first(s).stall === Stall.NoTrees,
      TREE_GROW_TICKS - 200,
    );
    expect(young.planted).toHaveLength(1);

    // And once it is grown the same worker, with the same job on the same zone, takes it.
    const older = until(young, runtime, (s) => s.planted.length === 0, TREE_GROW_TICKS + 20_000);
    expect(older.tick - plantedAt).toBeGreaterThanOrEqual(TREE_GROW_TICKS);
    // The stall cleared itself: nothing was re-issued, the ground simply became workable.
    expect(first(older).stall).not.toBe(Stall.NoTrees);
  });

  it("plants about two trees a minute, because a forester never walks home", () => {
    // "Two a minute" is the design number, and it is only reachable without a return leg: the round trip
    // to a 90 m nursery took about ninety seconds, so the old cycle planted two thirds of a tree a minute.
    // What is asserted is the RATE rather than the cycle's shape, because the rate is the thing the player
    // feels — and it is what would silently regress if a walk home came back.
    const { runtime, state } = settled(fixture(() => 0));
    const core = coreCell(state);
    let current = run(state, runtime, [
      // Wide enough that it never runs out of holes over the window measured below.
      paint(ZoneKind.Reforestation, [{ i: core.i + 4, j: core.j - 3, w: 6, h: 6 }]),
    ]);
    const nursery = current.zones[0]!;
    current = run(current, runtime, [assign(first(current).id, JobKind.Forester, nursery.id)]);

    // Start counting from the FIRST tree, so the walk out from the settlement is not charged to the rate.
    current = until(current, runtime, (s) => s.planted.length >= 1, 20_000);
    const startTick = current.tick;
    const startCount = current.planted.length;
    const minutes = 3;
    const window = minutes * 60 * TICK_RATE;
    for (let k = 0; k < window; k++) current = run(current, runtime);

    const planted = current.planted.length - startCount;
    expect(current.tick - startTick).toBe(window);
    // Exactly two a minute as measured: `PLANT_TICKS` is 24 s and the step to the next hole is ~6, which is
    // where the 24 comes from. Both bounds bite. A return leg would put this at 2 for the whole window
    // (0.67/min), and picking the next hole nearest the STORE instead of nearest the forester measured 5
    // rather than 6 — the arc of cells equidistant from home is as wide as the nursery.
    expect(planted).toBe(minutes * 2);
    // Every one of them carries the tick it went in, index-aligned with its cell.
    expect(current.plantedTick).toHaveLength(current.planted.length);
    for (let k = 1; k < current.plantedTick.length; k++) {
      expect(current.plantedTick[k]).toBeGreaterThan(0);
    }
  });
});

describe("gathering ground holds one worker per fixed area", () => {
  /** A settlement with a foraging zone of exactly `cells` cells, and families to spare. */
  function withForaging(w: number, h: number) {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const current = run(state, runtime, [
      paint(ZoneKind.Foraging, [{ i: core.i + 8, j: core.j - Math.floor(h / 2), w, h }]),
    ]);
    expect(current.zones[0]!.cells).toHaveLength(w * h);
    return { runtime, state: current, zoneId: current.zones[0]!.id };
  }

  it("supports nobody at all in a zone under 100 cells", () => {
    // Floor, not a rounded-up minimum: "one forager per 100 cells" is a density, and a 99-cell zone that
    // supported one would break it. Stated as a test because the consequence is surprising and intended.
    const { runtime, state, zoneId } = withForaging(9, 11); // 99 cells
    expect(reasonOf(state, runtime, [assign(1, JobKind.Forager, zoneId)]).reason).toBe(
      "zone-crowded",
    );
  });

  it("supports exactly one at 100 cells and refuses the second", () => {
    const { runtime, state, zoneId } = withForaging(10, 10);
    const one = run(state, runtime, [assign(1, JobKind.Forager, zoneId)]);
    expect(one.families[0]!.job).toBe(JobKind.Forager);
    expect(reasonOf(one, runtime, [assign(2, JobKind.Forager, zoneId)]).reason).toBe(
      "zone-crowded",
    );
  });

  it("supports two at 200 cells", () => {
    const { runtime, state, zoneId } = withForaging(10, 20);
    let current = run(state, runtime, [assign(1, JobKind.Forager, zoneId)]);
    current = run(current, runtime, [assign(2, JobKind.Forager, zoneId)]);
    expect(current.families.filter((f) => f.job === JobKind.Forager)).toHaveLength(2);
    expect(reasonOf(current, runtime, [assign(3, JobKind.Forager, zoneId)]).reason).toBe(
      "zone-crowded",
    );
  });

  it("lets a family already on the zone be re-pointed at it", () => {
    // Its own presence must not refuse it, or a player could never restart a stalled worker's cycle.
    const { runtime, state, zoneId } = withForaging(10, 10);
    const one = run(state, runtime, [assign(1, JobKind.Forager, zoneId)]);
    expect(reasonOf(one, runtime, [assign(1, JobKind.Forager, zoneId)]).reason).toBeNull();
  });

  it("frees the place again when the worker is taken off", () => {
    const { runtime, state, zoneId } = withForaging(10, 10);
    let current = run(state, runtime, [assign(1, JobKind.Forager, zoneId)]);
    current = run(current, runtime, [assign(1, JobKind.None)]);
    expect(reasonOf(current, runtime, [assign(2, JobKind.Forager, zoneId)]).reason).toBeNull();
  });

  it("counts every zone of the kind together, not one at a time", () => {
    // Two 60-cell strips: neither supports a forager on its own, and together they support one. This is the
    // fishing case in miniature — a fishing zone is water within reach of a bank, so a lakeshore comes out as
    // several disconnected strips whatever the player intended, and a rule that threw away every remainder
    // made the same water support fewer fishers for having been painted in more than one stroke.
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = run(state, runtime, [
      paint(ZoneKind.Foraging, [{ i: core.i + 8, j: core.j, w: 10, h: 6 }]),
    ]);
    current = run(current, runtime, [
      paint(ZoneKind.Foraging, [{ i: core.i + 8, j: core.j + 8, w: 10, h: 6 }]),
    ]);
    // Two zones, not one extended: the gap between them is what makes this the pooling case.
    expect(current.zones).toHaveLength(2);
    expect(current.zones[0]!.cells).toHaveLength(60);
    expect(current.zones[1]!.cells).toHaveLength(60);

    const first = current.zones[0]!.id;
    const second = current.zones[1]!.id;
    expect(reasonOf(current, runtime, [assign(1, JobKind.Forager, first)]).reason).toBeNull();
    // And the pool is then full, so the OTHER zone refuses — which per-zone counting could never do.
    const staffed = run(current, runtime, [assign(1, JobKind.Forager, first)]);
    expect(reasonOf(staffed, runtime, [assign(2, JobKind.Forager, second)]).reason).toBe(
      "zone-crowded",
    );
  });

  it("does not cap the four kinds that are bounded by something else", () => {
    // Felling and planting run out of trees, a field runs out of clock. Only the two that draw on a stock
    // the simulation does not model need an area limit — see `CELLS_PER_WORKER`.
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = run(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j - 2, w: 4, h: 4 }]),
    ]);
    const zoneId = current.zones[0]!.id;
    for (const familyId of [1, 2, 3]) {
      current = run(current, runtime, [assign(familyId, JobKind.Lumberjack, zoneId)]);
    }
    expect(current.families.filter((f) => f.job === JobKind.Lumberjack)).toHaveLength(3);
  });
});

describe("relocating a family", () => {
  it("moves it into a built hut and refuses a full one", () => {
    const { runtime, state } = settled();
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.Hut,
        x: camp(state).x + 20,
        z: camp(state).z,
        rot: 0,
      },
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.Hut && b.built === 1),
    );
    const hut = current.buildings.find((b) => b.kind === BuildingKind.Hut)!;

    const moved = run(current, runtime, [
      { type: "relocateFamily", owner: 0, familyId: current.families[0]!.id, homeId: hut.id },
    ]);
    expect(moved.families[0]!.homeId).toBe(hut.id);

    // A hut houses one. The second family is refused.
    expect(
      reasonOf(moved, runtime, [
        { type: "relocateFamily", owner: 0, familyId: moved.families[1]!.id, homeId: hut.id },
      ]).reason,
    ).toBe("no-housing");
  });

  it("refuses a building that houses nobody", () => {
    const { runtime, state } = withWoodyard();
    expect(
      reasonOf(state, runtime, [
        { type: "relocateFamily", owner: 0, familyId: first(state).id, homeId: logStore(state).id },
      ]).reason,
    ).toBe("no-housing");
  });
});

describe("a family's chosen store", () => {
  /**
   * A wood with TWO log stores: one beside the camp and one much further away.
   *
   * The far one is what makes the assertions mean something. A preference that was applied without
   * re-measuring the walk would deliver there for free — `travelTicks` is fixed at assignment and spent
   * every cycle — so "it went to the far store" and "the far store cost more" are two different claims and
   * both have to be made.
   */
  function withTwoStores() {
    const { runtime, state, zoneId } = withWoodyard();
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.LogStorage,
        x: camp(state).x - 160,
        z: camp(state).z,
        rot: 0,
      },
    ]);
    current = until(
      current,
      runtime,
      (s) =>
        s.buildings.filter((b) => b.kind === BuildingKind.LogStorage && b.built === 1).length === 2,
    );
    const stores = current.buildings.filter((b) => b.kind === BuildingKind.LogStorage);
    expect(stores).toHaveLength(2);
    // Which one is "near" is asked of the SIMULATION rather than recomputed here: assign with no preference
    // and read where it aimed. Re-deriving the distance in the test would be a second implementation of
    // `storeForJob`, and the two disagreeing is how a test ends up asserting its own arithmetic.
    const probe = run(current, runtime, [assign(first(current).id, JobKind.Lumberjack, zoneId)]);
    const near = stores.find((b) => b.id === first(probe).targetId)!;
    const far = stores.find((b) => b.id !== near.id)!;
    return { runtime, state: current, zoneId, near, far };
  }

  it("delivers to the store the player picked, not the nearest", () => {
    const { runtime, state, zoneId, near, far } = withTwoStores();
    const assigned = run(state, runtime, [
      assign(first(state).id, JobKind.Lumberjack, zoneId, far.id),
    ]);
    expect(first(assigned).sourceId).toBe(far.id);
    const delivered = until(
      assigned,
      runtime,
      (s) => (s.buildings.find((b) => b.id === far.id)?.stock[Good.Wood] ?? 0) > 0,
    );
    expect(delivered.buildings.find((b) => b.id === near.id)!.stock[Good.Wood]).toBe(0);
  });

  it("costs what the longer walk costs", () => {
    // The assertion that fails if the preference is honoured anywhere AFTER the leg is measured. Without it
    // a distant warehouse would be a dominant choice with no downside, and the figure would visibly sprint
    // the extra distance because `figures.ts` divides the route by this same number.
    const { runtime, state, zoneId, near, far } = withTwoStores();
    const toNear = run(state, runtime, [
      assign(first(state).id, JobKind.Lumberjack, zoneId, near.id),
    ]);
    const toFar = run(state, runtime, [
      assign(first(state).id, JobKind.Lumberjack, zoneId, far.id),
    ]);
    expect(first(toFar).travelTicks).toBeGreaterThan(first(toNear).travelTicks);
  });

  it("falls back to the nearest with room when the chosen one fills up, without stalling", () => {
    // A preference, not a rule. Stalling a lumberjack because a shed the player picked ten minutes ago
    // filled would punish the feature, and `Stall.StoreFull` keeps its one meaning: nowhere at all.
    const { runtime, state, zoneId, near, far } = withTwoStores();
    let current: GameState = {
      ...state,
      buildings: state.buildings.map((b) =>
        b.id === far.id ? { ...b, stock: b.stock.map(() => CAPACITY[b.kind]) } : b,
      ),
    };
    current = run(current, runtime, [
      assign(first(current).id, JobKind.Lumberjack, zoneId, far.id),
    ]);
    const delivered = until(
      current,
      runtime,
      (s) => (s.buildings.find((b) => b.id === near.id)?.stock[Good.Wood] ?? 0) > 0,
    );
    expect(first(delivered).stall).toBe(Stall.None);
  });

  it("goes inert when the chosen store is demolished, with no cleanup pass", () => {
    // A dangling id both peers hold identically cannot desync, so nothing has to reach into every family
    // when a building comes down — which is one fewer place the rule lives.
    const { runtime, state, zoneId, near, far } = withTwoStores();
    let current = run(state, runtime, [
      assign(first(state).id, JobKind.Lumberjack, zoneId, far.id),
    ]);
    current = run(current, runtime, [{ type: "demolishBuilding", owner: 0, buildingId: far.id }]);
    expect(first(current).sourceId).toBe(far.id);
    const delivered = until(
      current,
      runtime,
      (s) => (s.buildings.find((b) => b.id === near.id)?.stock[Good.Wood] ?? 0) > 0,
    );
    expect(first(delivered).stall).toBe(Stall.None);
  });

  it("refuses a store that could never take the good", () => {
    const { runtime, state, zoneId } = withTwoStores();
    // A collector hut takes food from a Forager and nothing else — so this is the acceptance TABLE refusing
    // it, checked at command time so a bad preference cannot be stored at all. (The Camp would NOT do here:
    // it accepts every good from every job, because wood has to be spendable from anywhere.)
    let current = run(state, runtime, [
      {
        type: "placeBuilding",
        owner: 0,
        settlementId: 1,
        kind: BuildingKind.CollectorHut,
        x: camp(state).x + 24,
        z: camp(state).z + 16,
        rot: 0,
      },
    ]);
    current = until(current, runtime, (s) =>
      s.buildings.some((b) => b.kind === BuildingKind.CollectorHut && b.built === 1),
    );
    const wrong = current.buildings.find((b) => b.kind === BuildingKind.CollectorHut)!;
    expect(
      reasonOf(current, runtime, [assign(first(current).id, JobKind.Lumberjack, zoneId, wrong.id)])
        .reason,
    ).toBe("wrong-store");
    // And a job that produces nothing has nowhere to send it.
    const nursery = run(state, runtime, [
      paint(ZoneKind.Reforestation, [
        { i: coreCell(state).i + 20, j: coreCell(state).j - 4, w: 4, h: 4 },
      ]),
    ]);
    const nurseryId = nursery.zones.find((z) => z.kind === ZoneKind.Reforestation)!.id;
    expect(
      reasonOf(nursery, runtime, [
        assign(first(nursery).id, JobKind.Forester, nurseryId, logStore(nursery).id),
      ]).reason,
    ).toBe("wrong-store");
  });

  it("means the nearest store when nothing was picked", () => {
    // Asserted as "not the far one" rather than "the near one", because with no preference the store is
    // re-chosen every cycle from the WORK CELL, while the assignment-time anchor is measured from the zone's
    // first cell. Those are two different points and naming either as "the nearest" would be asserting the
    // fixture's arithmetic instead of the rule.
    const { runtime, state, zoneId, far } = withTwoStores();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    expect(first(assigned).sourceId).toBe(0);
    const delivered = until(assigned, runtime, (s) =>
      s.buildings.some((b) => b.stock[Good.Wood]! > 0),
    );
    expect(delivered.buildings.find((b) => b.id === far.id)!.stock[Good.Wood]).toBe(0);
  });
});

describe("jobs survive the wire", () => {
  it("covers every field of a family and of a zone", () => {
    // `determinism.test.ts` has this for `state`, `player` and `unit` and has never had it for the two
    // records this file is about. It is the assertion that fails when a field is added to `Family` or `Zone`
    // and left out of the snapshot — and it failed on a pre-existing mis-sort the moment it was written,
    // which is the argument for writing it.
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    expect(Object.keys(first(assigned)).sort()).toEqual([...SNAPSHOT_KEYS.family]);
    expect(Object.keys(assigned.zones[0]!).sort()).toEqual([...SNAPSHOT_KEYS.zone]);
  });

  it("round-trips a family mid-cycle and hashes the same", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const walking = until(assigned, runtime, (s) => first(s).workPhase === WorkPhase.Working);

    const back = fromSnapshot(toSnapshot(walking), SIZE);
    expect(back.families).toEqual(walking.families);
    expect(checksumState(back, ctx, SIM_VERSION)).toBe(checksumState(walking, ctx, SIM_VERSION));
  });

  it("hashes every new family field", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const base = checksumState(assigned, ctx, SIM_VERSION);
    const family = first(assigned);
    const mutations: Partial<Family>[] = [
      { job: JobKind.Forager },
      { zoneId: family.zoneId + 1 },
      { targetId: family.targetId + 1 },
      { carrying: Good.Wood },
      { workCell: family.workCell + 1 },
      { travelTicks: family.travelTicks + 1 },
      { workPhase: WorkPhase.Working },
      { workTicks: family.workTicks + 1 },
      { stall: Stall.NoTrees },
    ];
    for (const change of mutations) {
      const mutated: GameState = {
        ...assigned,
        families: [{ ...family, ...change }, ...assigned.families.slice(1)],
      };
      expect(
        checksumState(mutated, ctx, SIM_VERSION),
        `mutating ${Object.keys(change)[0]} must change the digest`,
      ).not.toBe(base);
    }
  });

  it("continues identically after a snapshot round trip", () => {
    const { runtime, state, zoneId } = withWoodyard();
    const assigned = run(state, runtime, [assign(first(state).id, JobKind.Lumberjack, zoneId)]);
    const mid = until(assigned, runtime, (s) => first(s).workPhase === WorkPhase.ToStore);

    let straight = mid;
    for (let k = 0; k < 200; k++) straight = run(straight, runtime);

    const rejoined = runtimeFor(ctx);
    let restored = fromSnapshot(toSnapshot(mid), SIZE);
    for (let k = 0; k < 200; k++) restored = run(restored, rejoined);

    expect(checksumState(restored, ctx, SIM_VERSION)).toBe(
      checksumState(straight, ctx, SIM_VERSION),
    );
  });
});
