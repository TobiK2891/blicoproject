/**
 * The loop closing: a field ripens, a shepherd shears, a bakery bakes, people eat, and a settlement grows.
 *
 * Driven through `step` wherever a real cycle fits inside a test's patience, for the reason `jobs.test.ts`
 * gives: a test that sets `workPhase` by hand passes while the cycle is unreachable. The two places that
 * do reach into state are `fedTick` — the ten-minute upkeep clock, which is an INPUT to the rule rather
 * than the rule — and a store's stock, where the alternative is running four gathering cycles to arrange
 * a precondition that has nothing to do with what is being tested.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import {
  BAKED_FOOD_PER_GRAIN,
  CARRIED_FOOD,
  CARRIED_WOOD,
  DEFAULT_GAME_CONFIG,
  EXPLORER_COST_FOOD,
  EXPLORER_COST_WOOL,
  EXPLORER_SPEED,
  FAMILIES_PER_PARTY,
  FAMILY_COST_FOOD,
  FAMILY_COST_WOOL,
  FOOD_INTERVAL_TICKS,
  RIPEN_TICKS,
  SETTLER_SPEED,
  TICK_RATE,
} from "./config";
import { runtimeFor } from "./runtime";
import { fromSnapshot, toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { BuildingKind } from "./econ/buildings";
import { Good, JobKind } from "./econ/goods";
import { Stall } from "./jobs/types";
import { FieldStage, ZoneKind } from "./zones/types";
import { cropTally, parcelCount, parcelOfCell, stageOf, ticksToRipe } from "./zones/parcels";
import { ZONE_SUBDIV } from "./zones/grid";
import { isHungry } from "./step/upkeep";
import { jobProblem } from "./commands/jobs";
import type { Command, RejectReason, ZoneRect } from "./commands/types";
import { UnitKind, type Building, type GameState, type Zone } from "./types";

const SIZE = 129;

/**
 * Flat open grass with no trees at all.
 *
 * Grass rather than forest, and bare rather than wooded, because that is the ground the two new zones
 * need: a Meadow is steppe (Grass only) and a field is fertile ground with NO tree within reach. The
 * lumberjack tests use the opposite fixture for the opposite reason.
 */
function fixture(): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(60);
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 909,
    field,
    walkable: new Uint8Array(SIZE * SIZE).fill(1),
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [{ x: 64 * CELL_SIZE, z: 64 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "e".repeat(64));
}

const ctx = fixture();
type Runtime = ReturnType<typeof runtimeFor>;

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

function run(state: GameState, runtime: Runtime, commands: Command[] = [], events?: SimEvent[]) {
  return step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);
}

function until(
  state: GameState,
  runtime: Runtime,
  done: (s: GameState) => boolean,
  limit = 9000,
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
const kindOf = (s: GameState, kind: number): Building | undefined =>
  s.buildings.find((b) => b.kind === kind);

/** The Camp's ZONE cell — every rect below is in 8 m units relative to it. */
function coreCell(state: GameState): { i: number; j: number } {
  const core = camp(state);
  const cell = CELL_SIZE / ZONE_SUBDIV;
  return { i: Math.round(core.x / cell), j: Math.round(core.z / cell) };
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

/** Place a kind next to the Camp and fast-forward the construction it needs. */
function withBuilding(
  state: GameState,
  runtime: Runtime,
  kind: number,
  offsetX: number,
): GameState {
  let current = run(state, runtime, [
    {
      type: "placeBuilding",
      owner: 0,
      settlementId: 1,
      kind,
      x: camp(state).x + offsetX,
      z: camp(state).z,
      rot: 0,
    },
  ]);
  return until(current, runtime, (s) => s.buildings.some((b) => b.kind === kind && b.built === 1));
}

/** Put goods straight into a store. A precondition, not the thing under test. */
function stock(state: GameState, buildingId: number, good: number, amount: number): GameState {
  return {
    ...state,
    buildings: state.buildings.map((b) => {
      if (b.id !== buildingId) return b;
      const next = b.stock.slice();
      next[good] = amount;
      return { ...b, stock: next };
    }),
  };
}

const zoneOf = (s: GameState, id: number): Zone => s.zones.find((z) => z.id === id)!;

/* ------------------------------------------------------------------ the field */

describe("a field", () => {
  /**
   * A 36-cell field: one parcel, so every assertion below is about a whole field AND about a single strip
   * at once. That is deliberate — these tests pin the behaviour a field had before parcels existed, and it
   * has to survive unchanged for a field only one farmer can work.
   */
  function withField() {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const current = run(state, runtime, [
      paint(ZoneKind.Agriculture, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zone = current.zones[0]!;
    expect(zone).toBeDefined();
    expect(parcelCount(zone.cells.length)).toBe(1);
    return { runtime, state: current, zoneId: zone.id };
  }

  /** What is growing in the field's only parcel, on the world clock. */
  const cropOf = (s: GameState, id: number): number => stageOf(zoneOf(s, id), 0, s.grownTicks);

  it("starts bare", () => {
    const { state, zoneId } = withField();
    expect(cropOf(state, zoneId)).toBe(FieldStage.Unsown);
  });

  it("is sown by the farmer's first trip, and brings nothing home", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const sown = until(assigned, runtime, (s) => cropOf(s, zoneId) === FieldStage.Sown);
    expect(ticksToRipe(zoneOf(sown, zoneId), 0, sown.grownTicks)).toBe(RIPEN_TICKS);
    // No grain anywhere: sowing produces nothing, which is the whole reason the field is two-stage.
    for (const building of sown.buildings) expect(building.stock[Good.Grain]).toBe(0);
  });

  it("ripens on its own clock, with nobody assigned", () => {
    // The property that makes reassigning a farmer non-destructive. A field that froze without one
    // would punish a player for moving a family and explain nothing. It survives the ripening pass being
    // deleted, because a deadline needs nothing to advance it.
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    let current = until(assigned, runtime, (s) => cropOf(s, zoneId) === FieldStage.Sown);
    current = run(current, runtime, [assign(1, JobKind.None)]);
    current = until(current, runtime, (s) => cropOf(s, zoneId) === FieldStage.Ripe, 2000);
    expect(cropOf(current, zoneId)).toBe(FieldStage.Ripe);
    expect(ticksToRipe(zoneOf(current, zoneId), 0, current.grownTicks)).toBe(0);
  });

  it("takes exactly the ripening time it says it does", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const sown = until(assigned, runtime, (s) => cropOf(s, zoneId) === FieldStage.Sown);
    let current = sown;
    for (let k = 0; k < RIPEN_TICKS - 1; k++) current = run(current, runtime);
    expect(cropOf(current, zoneId)).toBe(FieldStage.Sown);
    current = run(current, runtime);
    expect(cropOf(current, zoneId)).toBe(FieldStage.Ripe);
  });

  it("stalls its farmer while the crop is growing, and says why", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const waiting = until(assigned, runtime, (s) => s.families[0]!.stall === Stall.Ripening, 4000);
    expect(cropOf(waiting, zoneId)).toBe(FieldStage.Sown);
  });

  it("yields one grain when reaped, and goes bare again", () => {
    const { runtime, state, zoneId } = withField();
    let current = withBuilding(state, runtime, BuildingKind.Granary, 28);
    current = run(current, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const granary = kindOf(current, BuildingKind.Granary)!;
    current = until(
      current,
      runtime,
      (s) => (s.buildings.find((b) => b.id === granary.id)?.stock[Good.Grain] ?? 0) > 0,
    );
    expect(cropOf(current, zoneId)).toBe(FieldStage.Unsown);
    expect(current.buildings.find((b) => b.id === granary.id)!.stock[Good.Grain]).toBe(1);
  });

  /* ---------------------------------------------------------------- several farmers on one field */

  /**
   * A field wide enough for three parcels — 150 cells, so 50 each.
   *
   * The whole reason parcels exist. Before them, a second farmer on one field raced the first: it arrived to
   * find the crop sown, stalled, and when the field ripened the two took turns reaping and re-sowing the
   * same ground. Two farmers produced what one produced.
   */
  function withBigField() {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const current = run(state, runtime, [
      paint(ZoneKind.Agriculture, [{ i: core.i + 8, j: core.j - 8, w: 10, h: 15 }]),
    ]);
    const zone = current.zones[0]!;
    expect(parcelCount(zone.cells.length)).toBe(3);
    return { runtime, state: current, zoneId: zone.id };
  }

  it("supports one farmer per parcel and refuses the fourth", () => {
    const { state, zoneId } = withBigField();
    const family = { id: 99, siteId: 0, settlementId: 1 };
    expect(jobProblem(state, family, JobKind.Farmer, zoneId, 0)).toBeNull();
    // Three families on it already, and the cap is three.
    const crowded: GameState = {
      ...state,
      families: state.families.map((f, k) =>
        k < 3 ? { ...f, job: JobKind.Farmer, zoneId, workCell: state.zones[0]!.cells[k * 50]! } : f,
      ),
    };
    expect(jobProblem(crowded, family, JobKind.Farmer, zoneId, 0)).toBe("zone-crowded");
  });

  it("does not pool its cap across fields, because a parcel lives in one zone", () => {
    // Three small fields are three parcels, not `floor(90 / 50)`. Pooling — which is right for gathering
    // ground, ADR 0030 — would let a second farmer onto a one-parcel field on the strength of another
    // field's spare ground, and the two would then sow the same fifty cells.
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = state;
    // Spaced with gaps between them, because a stroke that TOUCHES an existing zone of the same kind
    // extends it (ADR 0030) — which is the rule that made "one field zone per parcel" unusable and is worth
    // tripping over here rather than in a design document.
    for (const dj of [-12, -4, 4]) {
      current = run(current, runtime, [
        paint(ZoneKind.Agriculture, [{ i: core.i + 10, j: core.j + dj, w: 6, h: 5 }]),
      ]);
    }
    const fields = current.zones.filter((z) => z.kind === ZoneKind.Agriculture);
    expect(fields).toHaveLength(3);
    for (const zone of fields) expect(parcelCount(zone.cells.length)).toBe(1);
    // One family on each is legal; a second on any of them is not.
    let assigned = current;
    for (let k = 0; k < 3; k++) {
      assigned = run(assigned, runtime, [assign(k + 1, JobKind.Farmer, fields[k]!.id)]);
    }
    expect(assigned.families.filter((f) => f.job === JobKind.Farmer)).toHaveLength(3);
    expect(
      jobProblem(
        assigned,
        { id: 99, siteId: 0, settlementId: 1 },
        JobKind.Farmer,
        fields[0]!.id,
        0,
      ),
    ).toBe("zone-crowded");
  });

  it("gives two farmers different parcels, and they run on different clocks", () => {
    const { runtime, state, zoneId } = withBigField();
    let current = withBuilding(state, runtime, BuildingKind.Granary, 28);
    current = run(current, runtime, [
      assign(1, JobKind.Farmer, zoneId),
      assign(2, JobKind.Farmer, zoneId),
    ]);
    const parcelsOf = (s: GameState): number[] => {
      const zone = zoneOf(s, zoneId);
      return s.families
        .filter((f) => f.job === JobKind.Farmer)
        .map((f) => parcelOfCell(zone.cells, f.workCell));
    };
    // Different parcels from the moment they are assigned — not merely different cells.
    const held = parcelsOf(current);
    expect(held).toHaveLength(2);
    expect(new Set(held).size).toBe(2);

    // Both parcels get sown, and because they were sown at different moments they are never in step: the
    // assertion is that TWO strips carry a crop at once, which the old whole-field stage could not express.
    const bothSown = until(
      current,
      runtime,
      (s) => cropTally(zoneOf(s, zoneId), s.grownTicks).growing === 2,
      6000,
    );
    expect(cropTally(zoneOf(bothSown, zoneId), bothSown.grownTicks).bare).toBe(1);
  });

  it("yields grain per farmer rather than per field", () => {
    // The number the whole change exists for. Two farmers on one field used to produce what one produced;
    // now the field pays twice, because each strip runs its own cycle.
    const { runtime, state, zoneId } = withBigField();
    let one = withBuilding(state, runtime, BuildingKind.Granary, 28);
    one = run(one, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    let two = withBuilding(state, runtime, BuildingKind.Granary, 28);
    two = run(two, runtime, [assign(1, JobKind.Farmer, zoneId), assign(2, JobKind.Farmer, zoneId)]);
    const RUN = 6000;
    const grainOf = (s: GameState): number =>
      s.buildings.reduce((sum, b) => sum + b.stock[Good.Grain]!, 0);
    for (let k = 0; k < RUN; k++) {
      one = run(one, runtime);
      two = run(two, runtime);
    }
    expect(grainOf(one)).toBeGreaterThan(0);
    expect(grainOf(two)).toBeGreaterThan(grainOf(one));
  });

  it("keeps a strip's crop when the field is painted wider", () => {
    // The price of cutting strips out of the cell list, bounded: a boundary can move, but a parcel a player
    // is watching keeps its crop because `fitParcels` keeps entries by INDEX.
    const { runtime, state, zoneId } = withBigField();
    let current = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    current = until(current, runtime, (s) => zoneOf(s, zoneId).ripeAt.some((r) => r > 0), 4000);
    const before = zoneOf(current, zoneId).ripeAt.slice();
    const core = coreCell(current);
    // Fifty more cells, so the count really moves from three parcels to four — the point is that the three
    // that existed keep their crop, which a smaller stroke would not have shown.
    current = run(current, runtime, [
      paint(ZoneKind.Agriculture, [{ i: core.i + 8, j: core.j + 7, w: 10, h: 5 }]),
    ]);
    const after = zoneOf(current, zoneId).ripeAt;
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it("stops ripening while the match is paused", () => {
    // The world clock's whole reason for existing. On the relay tick a crop would come ripe with nothing
    // moving, which is a pause that stops only the things that happen to be behind the guard.
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    let current = until(assigned, runtime, (s) => cropOf(s, zoneId) === FieldStage.Sown);
    current = run(current, runtime, [{ type: "pauseMatch", owner: 0 }]);
    const frozen = current.grownTicks;
    for (let k = 0; k < RIPEN_TICKS * 2; k++) current = run(current, runtime);
    expect(current.tick).toBeGreaterThan(frozen + RIPEN_TICKS);
    expect(current.grownTicks).toBe(frozen);
    expect(cropOf(current, zoneId)).toBe(FieldStage.Sown);
  });
});

/* ------------------------------------------------------------------ the shepherd */

describe("a shepherd", () => {
  it("fills a shepherd hut with wool from a meadow", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = withBuilding(state, runtime, BuildingKind.ShepherdHut, 28);
    current = run(current, runtime, [
      paint(ZoneKind.Meadow, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zone = current.zones[0]!;
    current = run(current, runtime, [assign(1, JobKind.Shepherd, zone.id)]);
    const hut = kindOf(current, BuildingKind.ShepherdHut)!;
    current = until(
      current,
      runtime,
      (s) => (s.buildings.find((b) => b.id === hut.id)?.stock[Good.Wool] ?? 0) > 0,
    );
    expect(current.buildings.find((b) => b.id === hut.id)!.stock[Good.Wool]).toBe(1);
  });

  it("cannot be put on a meadow that is not one", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const painted = run(state, runtime, [
      paint(ZoneKind.Agriculture, [{ i: core.i + 8, j: core.j - 4, w: 4, h: 4 }]),
    ]);
    const zone = painted.zones[0]!;
    const { reason } = reasonOf(painted, runtime, [assign(1, JobKind.Shepherd, zone.id)]);
    expect(reason).toBe("wrong-zone-kind");
  });
});

/* ------------------------------------------------------------------ the bakery */

describe("a bakery", () => {
  function withBakery() {
    const { runtime, state } = settled();
    const current = withBuilding(state, runtime, BuildingKind.Bakery, 32);
    return { runtime, state: current, bakery: kindOf(current, BuildingKind.Bakery)! };
  }

  it("turns one grain into three loaves the settlement can eat", () => {
    // The mechanic, not the number: baked grain feeds more people than raw grain, which is the entire
    // reason to build the thing.
    const { runtime, state, bakery } = withBakery();
    let current = stock(state, camp(state).id, Good.Grain, 4);
    const foodBefore = camp(current).stock[Good.Food]!;
    current = run(current, runtime, [assign(1, JobKind.Baker, 0, bakery.id)]);
    current = until(current, runtime, (s) => camp(s).stock[Good.Food]! > foodBefore);
    expect(camp(current).stock[Good.Food]).toBe(foodBefore + BAKED_FOOD_PER_GRAIN);
    expect(camp(current).stock[Good.Grain]).toBe(3);
  });

  it("stalls with no grain rather than walking a pointless round trip", () => {
    const { runtime, state, bakery } = withBakery();
    // The founding party's supplies are food and wood; there is no grain anywhere.
    const assigned = run(state, runtime, [assign(1, JobKind.Baker, 0, bakery.id)]);
    const stalled = until(assigned, runtime, (s) => s.families[0]!.stall === Stall.NoGrain, 400);
    expect(stalled.families[0]!.job).toBe(JobKind.Baker);
  });

  it("refuses a baker pointed at something that is not a bakery", () => {
    const { runtime, state } = settled();
    const { reason } = reasonOf(state, runtime, [assign(1, JobKind.Baker, 0, camp(state).id)]);
    expect(reason).toBe("wrong-workplace");
  });

  it("stalls its baker when the bakery is demolished mid-cycle", () => {
    const { runtime, state, bakery } = withBakery();
    let current = stock(state, camp(state).id, Good.Grain, 2);
    current = run(current, runtime, [assign(1, JobKind.Baker, 0, bakery.id)]);
    current = run(current, runtime, [
      { type: "demolishBuilding", owner: 0, buildingId: bakery.id },
    ]);
    const stalled = until(
      current,
      runtime,
      (s) => s.families[0]!.stall === Stall.NoWorkplace,
      2000,
    );
    expect(stalled.buildings.some((b) => b.id === bakery.id)).toBe(false);
  });
});

/* ------------------------------------------------------------------ eating */

describe("food upkeep", () => {
  /** Wind a family's meal clock back so it comes due on the next tick. */
  function overdue(state: GameState): GameState {
    return {
      ...state,
      families: state.families.map((f) => ({ ...f, fedTick: state.tick - FOOD_INTERVAL_TICKS })),
    };
  }

  it("feeds a family one food from the camp when it comes due", () => {
    const { runtime, state } = settled();
    const before = camp(state).stock[Good.Food]!;
    expect(before).toBeGreaterThan(0);
    const next = run(overdue(state), runtime);
    expect(camp(next).stock[Good.Food]).toBe(before - FAMILIES_PER_PARTY);
    for (const family of next.families) expect(isHungry(family, next.tick)).toBe(false);
  });

  it("waits the whole interval again rather than owing back meals", () => {
    const { runtime, state } = settled();
    const fed = run(overdue(state), runtime);
    const before = camp(fed).stock[Good.Food]!;
    let current = fed;
    for (let k = 0; k < 200; k++) current = run(current, runtime);
    expect(camp(current).stock[Good.Food]).toBe(before);
  });

  it("will not eat out of a store the settlement cannot distribute from", () => {
    // THE rule that gives the transporter a reason to exist: food in a collector's hut is not food
    // anybody can be fed with, so a settlement can go hungry beside a full shed.
    const { runtime, state } = settled();
    let current = withBuilding(state, runtime, BuildingKind.CollectorHut, 24);
    const hut = kindOf(current, BuildingKind.CollectorHut)!;
    current = stock(current, hut.id, Good.Food, 20);
    current = stock(current, camp(current).id, Good.Food, 0);
    current = run(overdue(current), runtime);
    expect(current.buildings.find((b) => b.id === hut.id)!.stock[Good.Food]).toBe(20);
    for (const family of current.families) expect(isHungry(family, current.tick)).toBe(true);
  });

  it("leaves a hungry family working, because nobody starves here", () => {
    const { runtime, state } = settled();
    const core = coreCell(state);
    let current = withBuilding(state, runtime, BuildingKind.ShepherdHut, 28);
    current = run(current, runtime, [
      paint(ZoneKind.Meadow, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zone = current.zones[0]!;
    current = run(current, runtime, [assign(1, JobKind.Shepherd, zone.id)]);
    current = stock(current, camp(current).id, Good.Food, 0);
    current = overdue(current);
    const hut = kindOf(current, BuildingKind.ShepherdHut)!;
    current = until(
      current,
      runtime,
      (s) => (s.buildings.find((b) => b.id === hut.id)?.stock[Good.Wool] ?? 0) > 0,
    );
    expect(isHungry(current.families[0]!, current.tick)).toBe(true);
    expect(current.families[0]!.stall).toBe(Stall.None);
  });

  it("feeds a family the moment food arrives, with no memory of how long it waited", () => {
    const { runtime, state } = settled();
    let current = stock(state, camp(state).id, Good.Food, 0);
    current = run(overdue(current), runtime);
    expect(isHungry(current.families[0]!, current.tick)).toBe(true);
    current = stock(current, camp(current).id, Good.Food, 5);
    current = run(current, runtime);
    expect(isHungry(current.families[0]!, current.tick)).toBe(false);
    expect(camp(current).stock[Good.Food]).toBe(0);
  });
});

/* ------------------------------------------------------------------ growth */

describe("buying a family", () => {
  it("is refused with no free roof, however full the store", () => {
    const { runtime, state } = settled();
    // The Camp houses exactly the five that founded it.
    let current = stock(state, camp(state).id, Good.Food, 40);
    current = stock(current, camp(current).id, Good.Wool, 40);
    const { reason } = reasonOf(current, runtime, [
      { type: "buyFamily", owner: 0, settlementId: 1 },
    ]);
    expect(reason).toBe("no-housing");
  });

  it("raises one into a hut, and charges food and wool", () => {
    const { runtime, state } = settled();
    let current = withBuilding(state, runtime, BuildingKind.Hut, 20);
    current = stock(current, camp(current).id, Good.Food, 20);
    current = stock(current, camp(current).id, Good.Wool, 10);
    const before = current.families.length;
    current = run(current, runtime, [{ type: "buyFamily", owner: 0, settlementId: 1 }]);
    expect(current.families.length).toBe(before + 1);
    expect(camp(current).stock[Good.Food]).toBe(20 - FAMILY_COST_FOOD);
    expect(camp(current).stock[Good.Wool]).toBe(10 - FAMILY_COST_WOOL);
    // Into the hut, not the Camp: a family moves into the housing that was built for it.
    const hut = kindOf(current, BuildingKind.Hut)!;
    expect(current.families[before]!.homeId).toBe(hut.id);
    expect(current.families[before]!.job).toBe(JobKind.None);
  });

  it("is refused for wool alone, and for food alone", () => {
    const { runtime, state } = settled();
    let current = withBuilding(state, runtime, BuildingKind.Hut, 20);
    current = stock(current, camp(current).id, Good.Food, 40);
    current = stock(current, camp(current).id, Good.Wool, 0);
    expect(
      reasonOf(current, runtime, [{ type: "buyFamily", owner: 0, settlementId: 1 }]).reason,
    ).toBe("not-enough-wool");

    current = stock(current, camp(current).id, Good.Food, 0);
    current = stock(current, camp(current).id, Good.Wool, 40);
    expect(
      reasonOf(current, runtime, [{ type: "buyFamily", owner: 0, settlementId: 1 }]).reason,
    ).toBe("not-enough-food");
  });

  it("arrives fed, so a purchase does not immediately report a problem", () => {
    const { runtime, state } = settled();
    let current = withBuilding(state, runtime, BuildingKind.Hut, 20);
    current = stock(current, camp(current).id, Good.Food, 20);
    current = stock(current, camp(current).id, Good.Wool, 10);
    const before = current.families.length;
    current = run(current, runtime, [{ type: "buyFamily", owner: 0, settlementId: 1 }]);
    expect(isHungry(current.families[before]!, current.tick)).toBe(false);
  });
});

describe("buying settlers", () => {
  /** Enough supplies and idle families for a party. The five founders are idle already. */
  function ready() {
    const { runtime, state } = settled();
    let current = stock(state, camp(state).id, Good.Wood, CARRIED_WOOD + 5);
    current = stock(current, camp(current).id, Good.Food, CARRIED_FOOD + 5);
    return { runtime, state: current };
  }

  it("consumes exactly five idle families and puts a party on the map", () => {
    const { runtime, state } = ready();
    const families = state.families.length;
    const units = state.units.length;
    const next = run(state, runtime, [{ type: "buySettlers", owner: 0, settlementId: 1 }]);
    expect(next.families.length).toBe(families - FAMILIES_PER_PARTY);
    expect(next.units.length).toBe(units + 1);
  });

  it("charges the supplies the party will put down", () => {
    // Without this the command is a wood press: buy, found, collect the carried supplies, repeat. The
    // plan does not list the cost; `commands/growth.ts` says why it is not optional.
    const { runtime, state } = ready();
    const wood = camp(state).stock[Good.Wood]!;
    const food = camp(state).stock[Good.Food]!;
    const next = run(state, runtime, [{ type: "buySettlers", owner: 0, settlementId: 1 }]);
    expect(camp(next).stock[Good.Wood]).toBe(wood - CARRIED_WOOD);
    expect(camp(next).stock[Good.Food]).toBe(food - CARRIED_FOOD);
  });

  it("is refused when a family is at work", () => {
    const { runtime, state } = ready();
    const core = coreCell(state);
    let current = withBuilding(state, runtime, BuildingKind.ShepherdHut, 28);
    current = stock(current, camp(current).id, Good.Wood, CARRIED_WOOD + 5);
    current = stock(current, camp(current).id, Good.Food, CARRIED_FOOD + 5);
    current = run(current, runtime, [
      paint(ZoneKind.Meadow, [{ i: core.i + 8, j: core.j - 4, w: 4, h: 4 }]),
    ]);
    const zone = current.zones[0]!;
    current = run(current, runtime, [assign(1, JobKind.Shepherd, zone.id)]);
    const { reason } = reasonOf(current, runtime, [
      { type: "buySettlers", owner: 0, settlementId: 1 },
    ]);
    expect(reason).toBe("no-idle-family");
  });

  it("is refused without the supplies", () => {
    const { runtime, state } = settled();
    const current = stock(state, camp(state).id, Good.Wood, 0);
    expect(
      reasonOf(current, runtime, [{ type: "buySettlers", owner: 0, settlementId: 1 }]).reason,
    ).toBe("not-enough-wood");
  });

  it("makes a party that can found the next settlement", () => {
    // The loop actually closing, end to end: supplies buy a party, the party walks, the party founds.
    const { runtime, state } = ready();
    let current = run(state, runtime, [{ type: "buySettlers", owner: 0, settlementId: 1 }]);
    const party = current.units[current.units.length - 1]!;
    // Far enough out that the separation rule allows a second settlement.
    current = run(current, runtime, [
      {
        type: "moveUnits",
        owner: 0,
        unitIds: [party.id],
        x: camp(current).x + 620,
        z: camp(current).z,
        queue: false,
      },
    ]);
    current = until(
      current,
      runtime,
      (s) => {
        const unit = s.units.find((u) => u.id === party.id);
        return unit !== undefined && unit.path.length <= unit.pathSeg;
      },
      20_000,
    );
    current = run(current, runtime, [{ type: "foundSettlement", owner: 0, unitId: party.id }]);
    expect(current.settlements.length).toBe(2);
    // And the new settlement arrives with its own five families and its own Camp.
    const second = current.settlements[1]!;
    expect(current.families.filter((f) => f.settlementId === second.id)).toHaveLength(
      FAMILIES_PER_PARTY,
    );
  });
});

describe("recruiting an explorer", () => {
  /** Enough food and wool for one explorer, and five idle families to take one from. */
  function ready() {
    const { runtime, state } = settled();
    let current = stock(state, camp(state).id, Good.Food, EXPLORER_COST_FOOD + 5);
    current = stock(current, camp(current).id, Good.Wool, EXPLORER_COST_WOOL + 5);
    return { runtime, state: current };
  }

  const recruit = (): Command => ({ type: "buyExplorer", owner: 0, settlementId: 1 });

  it("takes the goods and one household, and puts one unit on the map", () => {
    const { runtime, state } = ready();
    const food = camp(state).stock[Good.Food]!;
    const wool = camp(state).stock[Good.Wool]!;
    const next = run(state, runtime, [recruit()]);
    expect(next.units.length).toBe(state.units.length + 1);
    // One family, not five: an explorer is one person. This is the number that would silently become
    // five if the party's constant were reused here.
    expect(next.families.length).toBe(state.families.length - 1);
    expect(camp(next).stock[Good.Food]).toBe(food - EXPLORER_COST_FOOD);
    expect(camp(next).stock[Good.Wool]).toBe(wool - EXPLORER_COST_WOOL);
    expect(next.units[next.units.length - 1]!.kind).toBe(UnitKind.Explorer);
  });

  it("is refused without the wool, and without a household to spare", () => {
    const { runtime, state } = ready();
    const broke = stock(state, camp(state).id, Good.Wool, 0);
    expect(reasonOf(broke, runtime, [recruit()]).reason).toBe("not-enough-wool");

    // Every family at work: the same refusal a settler party gets, for the same reason.
    const core = coreCell(state);
    let busy = withBuilding(state, runtime, BuildingKind.ShepherdHut, 28);
    busy = stock(busy, camp(busy).id, Good.Food, EXPLORER_COST_FOOD + 5);
    busy = stock(busy, camp(busy).id, Good.Wool, EXPLORER_COST_WOOL + 5);
    busy = run(busy, runtime, [
      paint(ZoneKind.Meadow, [{ i: core.i + 8, j: core.j - 4, w: 4, h: 4 }]),
    ]);
    const meadow = busy.zones[0]!;
    for (const id of [1, 2, 3, 4, 5]) {
      busy = run(busy, runtime, [assign(id, JobKind.Shepherd, meadow.id)]);
    }
    expect(reasonOf(busy, runtime, [recruit()]).reason).toBe("no-idle-family");
  });

  it("walks twice as far as a settler party in the same time", () => {
    // The whole point of the unit, asserted as distance covered rather than as the constant: a stat table
    // read for the wrong kind is exactly the mistake that would leave an explorer walking at 4 m/s.
    //
    // Two states rather than a race in one, because a settlement cannot hold both at once: founding
    // CONSUMES the party, so the party has to be measured before there is anywhere to recruit from. Same
    // fixture, same heading, same movement code — which is what the comparison is about.
    const seconds = 10;
    const walkFor = (state: GameState, runtime: Runtime, unitId: number) => {
      let current = run(state, runtime, [
        { type: "moveUnits", owner: 0, unitIds: [unitId], x: 400, z: 640, queue: false },
      ]);
      const from = current.units.find((u) => u.id === unitId)!;
      const start = { x: from.x, z: from.z };
      for (let k = 0; k < seconds * TICK_RATE; k++) {
        current = step(current, [], DEFAULT_GAME_CONFIG, runtime);
      }
      const now = current.units.find((u) => u.id === unitId)!;
      const dx = now.x - start.x;
      const dz = now.z - start.z;
      return Math.sqrt(dx * dx + dz * dz);
    };

    const partyRuntime = runtimeFor(ctx);
    const byParty = walkFor(createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]), partyRuntime, 1);

    const { runtime, state } = ready();
    const recruited = run(state, runtime, [recruit()]);
    const explorer = recruited.units[recruited.units.length - 1]!;
    const byExplorer = walkFor(recruited, runtime, explorer.id);

    // Within a metre of each stat, and a clear factor of two apart.
    expect(byParty).toBeGreaterThan(SETTLER_SPEED * seconds - 2);
    expect(byParty).toBeLessThan(SETTLER_SPEED * seconds + 2);
    expect(byExplorer).toBeGreaterThan(EXPLORER_SPEED * seconds - 2);
    expect(byExplorer / byParty).toBeGreaterThan(1.8);
  });

  it("survives a snapshot round trip as an explorer, not as a party", () => {
    // The decoder used to hardcode `Settlers` — reasonably, when that was the only kind. Left alone it
    // would have restored every rejoining client's explorer as a settler party: half the speed, and able
    // to found. A round trip is the only place that shows up.
    const { runtime, state } = ready();
    const current = run(state, runtime, [recruit()]);
    const restored = fromSnapshot(toSnapshot(current), SIZE);
    expect(restored.units.map((u) => u.kind)).toEqual(current.units.map((u) => u.kind));
    expect(restored.units[restored.units.length - 1]!.kind).toBe(UnitKind.Explorer);
  });

  it("cannot found a settlement", () => {
    // The refusal is on the KIND. Without it an explorer would found for five food and five wool, which
    // is a third of what a settler party costs and skips the party entirely.
    const { runtime, state } = ready();
    let current = run(state, runtime, [recruit()]);
    const explorer = current.units[current.units.length - 1]!;
    current = run(current, runtime, [
      {
        type: "moveUnits",
        owner: 0,
        unitIds: [explorer.id],
        x: camp(current).x + 620,
        z: camp(current).z,
        queue: false,
      },
    ]);
    current = until(
      current,
      runtime,
      (s) => {
        const unit = s.units.find((u) => u.id === explorer.id);
        return unit !== undefined && unit.path.length <= unit.pathSeg;
      },
      20_000,
    );
    expect(
      reasonOf(current, runtime, [{ type: "foundSettlement", owner: 0, unitId: explorer.id }])
        .reason,
    ).toBe("wrong-unit-kind");
    expect(current.settlements).toHaveLength(1);
  });
});
