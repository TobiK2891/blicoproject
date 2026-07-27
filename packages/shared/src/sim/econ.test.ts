/**
 * The economy's rules: what a store will take, what a settlement can spend, what it can eat.
 *
 * The asymmetry between the last two is the whole design, and it is the thing most likely to be
 * "simplified" by someone who has not read why:
 *
 * - **wood is spendable from anywhere**, so construction draws on the whole settlement;
 * - **food is edible only from a Warehouse or the core**, so food in a Collector hut is not yet food
 *   anybody can be fed with.
 *
 * That second rule is what gives the Transporter job a reason to exist, and it is why a settlement
 * can go hungry beside a full fishing shed. Collapse it and the transport chain becomes pointless.
 */

import { describe, expect, it } from "vitest";
import {
  BuildingKind,
  CAPACITY,
  COST_WOOD,
  HOUSING,
  PLACEABLE_KINDS,
  accepts,
  distributesFood,
  footprintOf,
  isCore,
  radiusOf,
  type BuildingKindId,
} from "./econ/buildings";
import {
  GOOD_COUNT,
  GOOD_KEYS,
  Good,
  JOB_KEYS,
  JobKind,
  emptyStock,
  type GoodId,
} from "./econ/goods";
import {
  acceptableAmount,
  edibleFood,
  giveGood,
  heldTotal,
  nearestWoodSource,
  roomIn,
  settlementStock,
  spendableWood,
  takeWood,
} from "./econ/stock";
import { GOOD_SLOTS } from "../protocol/limits";
import type { Building } from "./types";

const KINDS = Object.values(BuildingKind) as BuildingKindId[];

let nextId = 1;
function store(kind: BuildingKindId, stock: Partial<Record<number, number>> = {}, x = 0): Building {
  const filled = emptyStock();
  for (const [good, amount] of Object.entries(stock)) filled[Number(good)] = amount!;
  return {
    id: nextId++,
    owner: 0,
    settlementId: 1,
    kind,
    x,
    z: 0,
    rot: 0,
    built: 1,
    owed: 0,
    sourceId: 0,
    progress: 0,
    stock: filled,
  };
}

describe("the goods table", () => {
  it("has a key and a wire slot for every good", () => {
    expect(GOOD_KEYS).toHaveLength(GOOD_COUNT);
    expect(new Set(GOOD_KEYS).size).toBe(GOOD_COUNT);
    // The wire bound is deliberately looser so adding a good is not a protocol change — but it has
    // to actually cover the goods that exist, or a snapshot would be truncated in transit.
    expect(GOOD_COUNT).toBeLessThanOrEqual(GOOD_SLOTS);
  });

  it("has a key for every job", () => {
    expect(JOB_KEYS).toHaveLength(Object.keys(JobKind).length);
  });

  it("starts every stock array at the right length", () => {
    expect(emptyStock()).toHaveLength(GOOD_COUNT);
    expect(emptyStock().every((amount) => amount === 0)).toBe(true);
  });
});

describe("the building table", () => {
  it("gives every kind a role, a capacity, a housing figure and a cost", () => {
    for (const kind of KINDS) {
      expect(CAPACITY[kind], `capacity ${kind}`).toBeGreaterThanOrEqual(0);
      expect(HOUSING[kind], `housing ${kind}`).toBeGreaterThanOrEqual(0);
      expect(COST_WOOD[kind], `cost ${kind}`).toBeGreaterThanOrEqual(0);
      expect(footprintOf(kind)).toBeGreaterThan(0);
      expect(radiusOf(kind)).toBeGreaterThan(0);
    }
  });

  it("never offers a settlement core in the build menu", () => {
    // A Camp arrives with the founding and a Centre only ever replaces one. Placing either from the
    // menu would give a player a second core, and a settlement with two cores has no defined
    // behaviour anywhere.
    for (const kind of PLACEABLE_KINDS) expect(isCore(kind)).toBe(false);
    expect(PLACEABLE_KINDS).not.toContain(BuildingKind.Camp);
    expect(PLACEABLE_KINDS).not.toContain(BuildingKind.Centre);
  });

  it("keeps the Camp's storage across the upgrade and drops its housing", () => {
    // The whole meaning of the upgrade, and the reason it demands that everyone be housed first.
    expect(HOUSING[BuildingKind.Camp]).toBeGreaterThan(0);
    expect(HOUSING[BuildingKind.Centre]).toBe(0);
    expect(CAPACITY[BuildingKind.Centre]).toBe(CAPACITY[BuildingKind.Camp]);
  });

  it("makes the Warehouse the biggest store and the priciest building", () => {
    for (const kind of KINDS) {
      if (kind === BuildingKind.Warehouse) continue;
      expect(CAPACITY[kind]).toBeLessThanOrEqual(CAPACITY[BuildingKind.Warehouse]);
    }
    for (const kind of PLACEABLE_KINDS) {
      if (kind === BuildingKind.Warehouse) continue;
      expect(COST_WOOD[kind]).toBeLessThanOrEqual(COST_WOOD[BuildingKind.Warehouse]);
    }
  });
});

describe("what a store accepts", () => {
  it("separates the two food sheds by who filled them", () => {
    // THE rule that makes them different buildings. Both hold food; neither will take the other's.
    expect(accepts(BuildingKind.CollectorHut, Good.Food, JobKind.Forager)).toBe(true);
    expect(accepts(BuildingKind.CollectorHut, Good.Food, JobKind.Fisher)).toBe(false);
    expect(accepts(BuildingKind.FishingHut, Good.Food, JobKind.Fisher)).toBe(true);
    expect(accepts(BuildingKind.FishingHut, Good.Food, JobKind.Forager)).toBe(false);
  });

  it("refuses a good a specialist store has no business holding", () => {
    expect(accepts(BuildingKind.Granary, Good.Wood, JobKind.Lumberjack)).toBe(false);
    expect(accepts(BuildingKind.LogStorage, Good.Food, JobKind.Fisher)).toBe(false);
    expect(accepts(BuildingKind.ShepherdHut, Good.Wool, JobKind.Shepherd)).toBe(true);
  });

  it("takes anything from anyone in a Warehouse and in the core", () => {
    for (const kind of [BuildingKind.Warehouse, BuildingKind.Camp, BuildingKind.Centre] as const) {
      for (let good = 0; good < GOOD_COUNT; good++) {
        expect(accepts(kind, good as GoodId, JobKind.Transporter), `${kind}/${good}`).toBe(true);
      }
    }
  });

  it("stores nothing at all in a hut or a bakery", () => {
    for (let good = 0; good < GOOD_COUNT; good++) {
      expect(accepts(BuildingKind.Hut, good as GoodId, JobKind.Carried)).toBe(false);
      expect(accepts(BuildingKind.Bakery, good as GoodId, JobKind.Baker)).toBe(false);
    }
    expect(CAPACITY[BuildingKind.Hut]).toBe(0);
    expect(CAPACITY[BuildingKind.Bakery]).toBe(0);
  });

  it("admits the settlers' own supplies wherever the good itself is admitted", () => {
    // Otherwise a founding party could not put its wood down in the Camp it just built.
    expect(accepts(BuildingKind.Camp, Good.Wood, JobKind.Carried)).toBe(true);
    expect(accepts(BuildingKind.LogStorage, Good.Wood, JobKind.Carried)).toBe(true);
    expect(accepts(BuildingKind.Granary, Good.Wood, JobKind.Carried)).toBe(false);
  });

  it("refuses everything to a building that is not finished yet", () => {
    // A site is a hole in the ground with three logs beside it, not a warehouse.
    const site = { ...store(BuildingKind.Warehouse), built: 0 as const };
    expect(acceptableAmount(site, Good.Wood, JobKind.Lumberjack)).toBe(0);
  });

  it("refuses a good it wants when it is full", () => {
    const full = store(BuildingKind.Granary, { [Good.Grain]: CAPACITY[BuildingKind.Granary] });
    expect(accepts(BuildingKind.Granary, Good.Grain, JobKind.Farmer)).toBe(true);
    expect(acceptableAmount(full, Good.Grain, JobKind.Farmer)).toBe(0);
    expect(roomIn(full)).toBe(0);
  });

  it("counts capacity across ALL goods, not per good", () => {
    // A Warehouse holding 100 logs is full, even though it has never seen a fish.
    const mixed = store(BuildingKind.Warehouse, { [Good.Wood]: 60, [Good.Food]: 40 });
    expect(heldTotal(mixed)).toBe(100);
    expect(roomIn(mixed)).toBe(0);
    expect(acceptableAmount(mixed, Good.Wool, JobKind.Shepherd)).toBe(0);
  });
});

describe("what a settlement can spend and eat", () => {
  it("spends wood from any store", () => {
    const buildings = [
      store(BuildingKind.Camp, { [Good.Wood]: 4 }),
      store(BuildingKind.LogStorage, { [Good.Wood]: 6 }),
      store(BuildingKind.Warehouse, { [Good.Wood]: 5 }),
    ];
    expect(spendableWood(buildings, 1)).toBe(15);
  });

  it("eats ONLY from a Warehouse or the core", () => {
    // The rule the Transporter exists for. Twelve food in the settlement, four of it edible.
    const buildings = [
      store(BuildingKind.CollectorHut, { [Good.Food]: 5 }),
      store(BuildingKind.FishingHut, { [Good.Food]: 3 }),
      store(BuildingKind.Camp, { [Good.Food]: 4 }),
    ];
    expect(settlementStock(buildings, 1)[Good.Food]).toBe(12);
    expect(edibleFood(buildings, 1)).toBe(4);
  });

  it("says which kinds can feed anyone", () => {
    expect(distributesFood(BuildingKind.Warehouse)).toBe(true);
    expect(distributesFood(BuildingKind.Camp)).toBe(true);
    expect(distributesFood(BuildingKind.Centre)).toBe(true);
    expect(distributesFood(BuildingKind.CollectorHut)).toBe(false);
    expect(distributesFood(BuildingKind.FishingHut)).toBe(false);
  });

  it("ignores another settlement's stores entirely", () => {
    const mine = store(BuildingKind.Camp, { [Good.Wood]: 9 });
    const theirs = { ...store(BuildingKind.Camp, { [Good.Wood]: 99 }), settlementId: 2 };
    expect(spendableWood([mine, theirs], 1)).toBe(9);
  });
});

describe("taking wood out", () => {
  it("prefers a store that can fill the whole order over a nearer one that cannot", () => {
    // Otherwise a hauler is sent back and forth between two sheds for one building.
    const near = store(BuildingKind.LogStorage, { [Good.Wood]: 1 }, 10);
    const far = store(BuildingKind.Warehouse, { [Good.Wood]: 20 }, 200);
    expect(nearestWoodSource([near, far], 1, 0, 0, 3)).toBe(1);
    // …but for an order it CAN fill, the near one wins.
    expect(nearestWoodSource([near, far], 1, 0, 0, 1)).toBe(0);
  });

  it("spreads across stores when no single one has enough", () => {
    const buildings = [
      store(BuildingKind.LogStorage, { [Good.Wood]: 2 }, 10),
      store(BuildingKind.Camp, { [Good.Wood]: 5 }, 50),
    ];
    const { taken, sourceId } = takeWood(buildings, 1, 0, 0, 6);
    expect(taken).toBe(6);
    expect(spendableWood(buildings, 1)).toBe(1);
    // The hauler walks from the FIRST store drawn on, which is the nearest.
    expect(sourceId).toBe(buildings[0]!.id);
  });

  it("takes only what is there", () => {
    const buildings = [store(BuildingKind.Camp, { [Good.Wood]: 2 })];
    expect(takeWood(buildings, 1, 0, 0, 5).taken).toBe(2);
    expect(spendableWood(buildings, 1)).toBe(0);
  });

  it("does not mutate the arrays it was handed", () => {
    // `apply` relies on this: `step` clones the containers, and each element is copied on write.
    const original = store(BuildingKind.Camp, { [Good.Wood]: 5 });
    const stock = original.stock;
    const buildings = [original];
    takeWood(buildings, 1, 0, 0, 3);
    expect(stock[Good.Wood]).toBe(5);
    expect(buildings[0]!.stock[Good.Wood]).toBe(2);
  });
});

describe("putting goods back", () => {
  it("fills a specialist store before a general one", () => {
    // A refunded log belongs in the Log storage, not in a Warehouse slot that food will need.
    const buildings = [
      store(BuildingKind.Warehouse, {}, 0),
      store(BuildingKind.LogStorage, {}, 500),
    ];
    expect(giveGood(buildings, 1, Good.Wood, JobKind.Carried, 4)).toBe(0);
    expect(buildings[1]!.stock[Good.Wood]).toBe(4);
    expect(buildings[0]!.stock[Good.Wood]).toBe(0);
  });

  it("overflows into a general store when the specialist is full", () => {
    const buildings = [
      store(BuildingKind.Warehouse, {}, 0),
      store(BuildingKind.LogStorage, { [Good.Wood]: 19 }, 500),
    ];
    expect(giveGood(buildings, 1, Good.Wood, JobKind.Carried, 4)).toBe(0);
    expect(buildings[1]!.stock[Good.Wood]).toBe(20);
    expect(buildings[0]!.stock[Good.Wood]).toBe(3);
  });

  it("reports what would not fit rather than inventing room", () => {
    // A short refund is honest: the wood came out of a store somebody has since filled.
    const buildings = [store(BuildingKind.LogStorage, { [Good.Wood]: 18 })];
    expect(giveGood(buildings, 1, Good.Wood, JobKind.Carried, 5)).toBe(3);
    expect(buildings[0]!.stock[Good.Wood]).toBe(20);
  });

  it("cannot put a good anywhere that would refuse it", () => {
    const buildings = [store(BuildingKind.Granary), store(BuildingKind.Hut)];
    expect(giveGood(buildings, 1, Good.Wood, JobKind.Lumberjack, 3)).toBe(3);
    expect(heldTotal(buildings[0]!)).toBe(0);
  });
});
