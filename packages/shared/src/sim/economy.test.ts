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
  FAMILIES_PER_PARTY,
  FAMILY_COST_FOOD,
  FAMILY_COST_WOOL,
  FOOD_INTERVAL_TICKS,
  RIPEN_TICKS,
} from "./config";
import { runtimeFor } from "./runtime";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { BuildingKind } from "./econ/buildings";
import { Good, JobKind } from "./econ/goods";
import { Stall } from "./jobs/types";
import { FieldStage, ZoneKind } from "./zones/types";
import { ZONE_SUBDIV } from "./zones/grid";
import { isHungry } from "./step/upkeep";
import type { Command, RejectReason, ZoneRect } from "./commands/types";
import type { Building, GameState, Zone } from "./types";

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
  function withField() {
    const { runtime, state } = settled();
    const core = coreCell(state);
    const current = run(state, runtime, [
      paint(ZoneKind.Agriculture, [{ i: core.i + 8, j: core.j - 4, w: 6, h: 6 }]),
    ]);
    const zone = current.zones[0]!;
    expect(zone).toBeDefined();
    return { runtime, state: current, zoneId: zone.id };
  }

  it("starts bare", () => {
    const { state, zoneId } = withField();
    expect(zoneOf(state, zoneId).stage).toBe(FieldStage.Unsown);
  });

  it("is sown by the farmer's first trip, and brings nothing home", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const sown = until(assigned, runtime, (s) => zoneOf(s, zoneId).stage === FieldStage.Sown);
    expect(zoneOf(sown, zoneId).stageTicks).toBe(RIPEN_TICKS);
    // No grain anywhere: sowing produces nothing, which is the whole reason the field is two-stage.
    for (const building of sown.buildings) expect(building.stock[Good.Grain]).toBe(0);
  });

  it("ripens on its own clock, with nobody assigned", () => {
    // The property that makes reassigning a farmer non-destructive. A field that froze without one
    // would punish a player for moving a family and explain nothing.
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    let current = until(assigned, runtime, (s) => zoneOf(s, zoneId).stage === FieldStage.Sown);
    current = run(current, runtime, [assign(1, JobKind.None)]);
    current = until(current, runtime, (s) => zoneOf(s, zoneId).stage === FieldStage.Ripe, 2000);
    expect(zoneOf(current, zoneId).stage).toBe(FieldStage.Ripe);
    expect(zoneOf(current, zoneId).stageTicks).toBe(0);
  });

  it("takes exactly the ripening time it says it does", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const sown = until(assigned, runtime, (s) => zoneOf(s, zoneId).stage === FieldStage.Sown);
    let current = sown;
    for (let k = 0; k < RIPEN_TICKS - 1; k++) current = run(current, runtime);
    expect(zoneOf(current, zoneId).stage).toBe(FieldStage.Sown);
    current = run(current, runtime);
    expect(zoneOf(current, zoneId).stage).toBe(FieldStage.Ripe);
  });

  it("stalls its farmer while the crop is growing, and says why", () => {
    const { runtime, state, zoneId } = withField();
    const assigned = run(state, runtime, [assign(1, JobKind.Farmer, zoneId)]);
    const waiting = until(assigned, runtime, (s) => s.families[0]!.stall === Stall.Ripening, 4000);
    expect(zoneOf(waiting, zoneId).stage).toBe(FieldStage.Sown);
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
    expect(zoneOf(current, zoneId).stage).toBe(FieldStage.Unsown);
    expect(current.buildings.find((b) => b.id === granary.id)!.stock[Good.Grain]).toBe(1);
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
