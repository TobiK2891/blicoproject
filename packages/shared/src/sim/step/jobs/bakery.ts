/**
 * The one job that turns one good into another.
 *
 * ## Why the bakery is staffed, and what that buys
 *
 * A refinery that converted grain to bread on its own would be a building you place and forget — and the
 * whole economy is built on a family being the thing that does work. So a Baker is assigned to a Bakery
 * exactly as a Lumberjack is assigned to a wood, and its cycle has the same four phases: walk to work,
 * work, carry the bread somewhere, hand it over. The Bakery is its zone.
 *
 * ## Three loaves from one grain, and why the carry rule bends
 *
 * `CARRY_PER_TRIP` is one, because the assets carry a single sack. A baker breaks that: it brings back
 * `BAKED_FOOD_PER_GRAIN`. Rather than store an amount per family — a fourth integer for one job — the
 * amount is DERIVED from the job (`carryAmount`), which keeps it out of the state and out of the checksum.
 * The animation still shows one basket, which is a fair reading of three loaves.
 *
 * ## Where the grain comes from, and where the bread goes
 *
 * Grain from anywhere in the settlement that is holding some — a Granary, the Camp, a Warehouse — because
 * grain has exactly one use and hiding it behind a transporter trip would add a step with no decision in
 * it. The bread goes wherever food can be EATEN from, which is a Warehouse or the core: bread that landed
 * in a collector's hut would need moving again before anybody could eat it, and a bakery whose output
 * needed a transporter would be a building that makes the food problem worse.
 */

import { BAKED_FOOD_PER_GRAIN, CARRY_PER_TRIP } from "../../config";
import { BuildingKind, distributesFood, isCore } from "../../econ/buildings";
import { Good, JobKind, type JobId } from "../../econ/goods";
import { acceptableAmount } from "../../econ/stock";
import { WorkPhase } from "../../jobs/types";
import { buildingById } from "../../jobs/assign";
import type { Building, Family, GameState } from "../../types";
import { currentBuildings, Stall, stall, writeBuilding, writeFamily, type Writer } from "./writer";

/**
 * How much of its good a family hands over per trip.
 *
 * Derived from the job rather than stored, so three loaves cost no state. Every other job carries one.
 */
export function carryAmount(job: JobId): number {
  return job === JobKind.Baker ? BAKED_FOOD_PER_GRAIN : CARRY_PER_TRIP;
}

/** A baker's cycle starts by walking to the bakery. */
export function beginBake(state: GameState, w: Writer, index: number, family: Family): void {
  const buildings = currentBuildings(state, w);
  const bakery = buildingById(buildings, family.sourceId);
  if (!bakery || bakery.built !== 1 || bakery.kind !== BuildingKind.Bakery) {
    stall(state, w, index, family, Stall.NoWorkplace);
    return;
  }
  // Both checked before the walk: a baker that set out with no grain, or with nowhere for the bread,
  // would work for thirty seconds and then stand there holding it.
  if (grainSource(buildings, family.settlementId) < 0) {
    stall(state, w, index, family, Stall.NoGrain);
    return;
  }
  if (breadDestination(buildings, family.settlementId) < 0) {
    stall(state, w, index, family, Stall.StoreFull);
    return;
  }
  writeFamily(state, w, index, {
    ...family,
    workPhase: WorkPhase.ToWork,
    workTicks: family.travelTicks,
    stall: Stall.None,
  });
}

/** The baking is done: one grain out of the settlement, a basket of bread into the baker's hands. */
export function finishBake(state: GameState, w: Writer, index: number, family: Family): void {
  const buildings = currentBuildings(state, w);
  const bakery = buildingById(buildings, family.sourceId);
  if (!bakery || bakery.built !== 1) {
    stall(state, w, index, family, Stall.NoWorkplace);
    return;
  }
  const grainIndex = grainSource(buildings, family.settlementId);
  if (grainIndex < 0) {
    stall(state, w, index, family, Stall.NoGrain);
    return;
  }
  const destination = breadDestination(buildings, family.settlementId);
  if (destination < 0) {
    stall(state, w, index, family, Stall.StoreFull);
    return;
  }

  // Grain taken NOW, not on arrival — otherwise two bakers could both count the same sack and the
  // settlement would gain bread out of nothing. Exactly the reason a transporter loads at the shed.
  const source = buildings[grainIndex]!;
  const stock = source.stock.slice();
  stock[Good.Grain] = stock[Good.Grain]! - 1;
  writeBuilding(state, w, grainIndex, { ...source, stock });

  writeFamily(state, w, index, {
    ...family,
    targetId: currentBuildings(state, w)[destination]!.id,
    carrying: Good.Food,
    workPhase: WorkPhase.ToStore,
    workTicks: family.travelTicks,
    stall: Stall.None,
  });
}

/** The store to take a grain from — fullest first, so small stores stay as buffers. */
function grainSource(buildings: readonly Building[], settlementId: number): number {
  let best = -1;
  let bestHeld = 0;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    const held = building.stock[Good.Grain]!;
    if (held <= 0 || held <= bestHeld) continue;
    best = index;
    bestHeld = held;
  }
  return best;
}

/** Somewhere the bread can be EATEN from, with room for a whole basket. */
function breadDestination(buildings: readonly Building[], settlementId: number): number {
  let best = -1;
  let bestRoom = 0;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.settlementId !== settlementId) continue;
    if (!distributesFood(building.kind) && !isCore(building.kind)) continue;
    // Room for the WHOLE basket. Part-delivering would mean either losing loaves or a second trip with
    // nothing to carry, and both are worse than the baker waiting for space.
    const room = acceptableAmount(building, Good.Food, JobKind.Baker);
    if (room < BAKED_FOOD_PER_GRAIN || room <= bestRoom) continue;
    best = index;
    bestRoom = room;
  }
  return best;
}
