/**
 * Reading and moving a settlement's goods.
 *
 * ## There is no pool
 *
 * A settlement's "resource pool" is not stored anywhere. It is the sum over that settlement's
 * buildings, filtered by the acceptance table, computed when something asks. That keeps invariant 5
 * — nothing derivable is stored — and it buys something concrete: the storage limits and the
 * Warehouse-only food rule become ONE rule each instead of a rule plus a cached total that can
 * disagree with it.
 *
 * The asymmetry it makes cheap to express is the one the game is built on:
 *
 * - **Wood is spendable from anywhere.** A log in a Log storage is as good as a log in the Camp, so
 *   construction draws on the whole settlement.
 * - **Food is only edible from a Warehouse or the core.** Food in a Collector hut is not yet food
 *   anybody can be fed with. That is what the Transporter exists for, and it is why a settlement can
 *   go hungry beside a full fishing shed.
 *
 * Everything here is `+ - * /` and comparisons (invariant 4), and none of it allocates per call
 * beyond what it returns.
 */

import { CAPACITY, accepts, distributesFood, type BuildingKindId } from "./buildings";
import { Good, JobKind, type GoodId, type JobId } from "./goods";
import type { Building } from "../types";

/** Total units of every good a building is holding. */
export function heldTotal(building: Building): number {
  let total = 0;
  for (let good = 0; good < building.stock.length; good++) total += building.stock[good]!;
  return total;
}

/** Room left in a building, counting every good together. */
export function roomIn(building: Building): number {
  const room = CAPACITY[building.kind] - heldTotal(building);
  return room > 0 ? room : 0;
}

/**
 * How much of `good` from `from` a building would take right now.
 *
 * Both halves matter and they fail differently: a Granary refuses food outright, and a full Granary
 * refuses grain it would otherwise want. A caller that checks only one of them produces goods that
 * vanish.
 */
export function acceptableAmount(building: Building, good: GoodId, from: JobId): number {
  if (building.built !== 1) return 0;
  if (!accepts(building.kind, good, from)) return 0;
  return roomIn(building);
}

/**
 * Everything a settlement holds, summed per good.
 *
 * `out` is reused by the caller when this runs per tick; omit it and a fresh array comes back.
 */
export function settlementStock(
  buildings: readonly Building[],
  settlementId: number,
  out?: number[],
): number[] {
  const totals = out ?? [0, 0, 0, 0];
  for (let good = 0; good < totals.length; good++) totals[good] = 0;
  for (const building of buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    for (let good = 0; good < totals.length; good++) totals[good]! += building.stock[good]!;
  }
  return totals;
}

/** Wood a settlement can spend on construction — from any of its stores. */
export function spendableWood(buildings: readonly Building[], settlementId: number): number {
  let total = 0;
  for (const building of buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    total += building.stock[Good.Wood]!;
  }
  return total;
}

/** Food a settlement can actually eat — only what a Warehouse or its core is holding. */
export function edibleFood(buildings: readonly Building[], settlementId: number): number {
  let total = 0;
  for (const building of buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    if (!distributesFood(building.kind)) continue;
    total += building.stock[Good.Food]!;
  }
  return total;
}

/**
 * The building a settlement should draw wood from, or -1.
 *
 * Index into `buildings`, not an id: every caller then mutates in place without a second search.
 *
 * "Nearest holding enough, else nearest holding any" — measured against the SITE, because the point
 * of choosing is to give the hauler the shortest walk. Ties break by building id so two peers agree;
 * distance alone would be decided by array order, which is stable but not obviously so.
 */
export function nearestWoodSource(
  buildings: readonly Building[],
  settlementId: number,
  x: number,
  z: number,
  wanted: number,
): number {
  let best = -1;
  let bestDistance = 0;
  let bestEnough = false;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    const held = building.stock[Good.Wood]!;
    if (held <= 0) continue;
    const dx = building.x - x;
    const dz = building.z - z;
    const distance = dx * dx + dz * dz;
    const enough = held >= wanted;
    // A store with the whole order beats a nearer one that would only part-fill it, so a hauler is
    // not sent back and forth between two sheds for one building.
    if (best >= 0) {
      if (bestEnough && !enough) continue;
      if (bestEnough === enough && distance >= bestDistance) continue;
    }
    best = index;
    bestDistance = distance;
    bestEnough = enough;
  }
  return best;
}

/**
 * Take up to `wanted` wood out of a settlement, nearest store first.
 *
 * Mutates the `stock` arrays it draws from, so the caller must have copied them — `apply` does.
 * Returns how much it actually got, which is less than `wanted` only if `validate` let through a
 * command it should not have.
 */
export function takeWood(
  buildings: Building[],
  settlementId: number,
  x: number,
  z: number,
  wanted: number,
): { taken: number; sourceId: number } {
  let remaining = wanted;
  let sourceId = 0;
  while (remaining > 0) {
    const index = nearestWoodSource(buildings, settlementId, x, z, remaining);
    if (index < 0) break;
    const building = buildings[index]!;
    const held = building.stock[Good.Wood]!;
    const take = held < remaining ? held : remaining;
    const stock = building.stock.slice();
    stock[Good.Wood] = held - take;
    buildings[index] = { ...building, stock };
    remaining -= take;
    // The FIRST store drawn from is where the hauler walks, which is the one closest to the site.
    if (sourceId === 0) sourceId = building.id;
  }
  return { taken: wanted - remaining, sourceId };
}

/**
 * Put `amount` of `good` into a settlement, best store first, and return what would not fit.
 *
 * Used by refunds and by the settlers' own supplies. Prefers a store that specifically wants the
 * good over a general one, so a refunded log lands in the Log storage rather than filling a
 * Warehouse slot that food will need.
 */
export function giveGood(
  buildings: Building[],
  settlementId: number,
  good: GoodId,
  from: JobId,
  amount: number,
): number {
  let remaining = amount;
  for (const pass of [0, 1] as const) {
    for (let index = 0; index < buildings.length && remaining > 0; index++) {
      const building = buildings[index]!;
      if (building.settlementId !== settlementId) continue;
      // A specialist store on the first pass, a general one on the second. `accepts` with a bogus
      // origin is how "would this take it from anyone?" is asked without a second table.
      const general = accepts(building.kind, good, JobKind.None);
      if (pass === 0 ? general : !general) continue;
      const room = acceptableAmount(building, good, from);
      if (room <= 0) continue;
      const put = room < remaining ? room : remaining;
      const stock = building.stock.slice();
      stock[good]! += put;
      buildings[index] = { ...building, stock };
      remaining -= put;
    }
  }
  return remaining;
}

/** Families a settlement can house, over its built living quarters and its core. */
export function housingOf(
  buildings: readonly Building[],
  settlementId: number,
  housing: Record<BuildingKindId, number>,
): number {
  let total = 0;
  for (const building of buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    total += housing[building.kind];
  }
  return total;
}
