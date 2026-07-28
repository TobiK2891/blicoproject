/**
 * Feeding people.
 *
 * ## Why food is drawn only from a Warehouse or the core
 *
 * `econ/stock.ts` states the rule and this is what makes it matter: food in a Collector hut is not food
 * anybody can be fed with. So a settlement can go hungry beside a full fishing shed, and the answer is a
 * Transporter. That asymmetry is the entire reason the job exists, and putting the rule in ONE predicate
 * (`distributesFood`) rather than in this loop is what keeps it from drifting.
 *
 * ## A hungry family is a warning and nothing else
 *
 * No death, no work stoppage, no penalty. There is nothing to lose in this scope, so a starvation spiral
 * would be a punishment with no counterplay — and a settlement whose workers stopped because it ran out of
 * bread would deadlock: the family that would fetch food is the family that stopped.
 *
 * Hunger is therefore not stored. It is `tick - fedTick >= FOOD_INTERVAL_TICKS`, a comparison of two
 * integers the checksum already covers (invariant 5), and a family that eats simply moves its anchor.
 *
 * ## Cost
 *
 * One subtraction per family per tick in the common case, plus a scan of the settlement's stores for the
 * one family in twelve thousand ticks that is actually due. `families` and `buildings` are cloned lazily,
 * so a tick in which nobody eats allocates nothing at all.
 */

import { FOOD_INTERVAL_TICKS } from "../config";
import { distributesFood } from "../econ/buildings";
import { Good } from "../econ/goods";
import type { Building, Family, GameState } from "../types";

/** Is this family overdue a meal? The whole of what "hungry" means. */
export function isHungry(family: { fedTick: number }, tick: number): boolean {
  return tick - family.fedTick >= FOOD_INTERVAL_TICKS;
}

/** How many of a settlement's families are going hungry right now. For the panel. */
export function hungryCount(state: GameState, settlementId: number): number {
  let count = 0;
  for (const family of state.families) {
    if (family.settlementId !== settlementId) continue;
    if (isHungry(family, state.grownTicks)) count++;
  }
  return count;
}

export function consumeFood(state: GameState): void {
  if (state.families.length === 0) return;

  let families: Family[] | null = null;
  let buildings: Building[] | null = null;

  for (let index = 0; index < state.families.length; index++) {
    const family = (families ?? state.families)[index]!;
    if (!isHungry(family, state.grownTicks)) continue;

    const source = nearestFood(buildings ?? state.buildings, family.settlementId);
    // Nothing to eat. The family stays hungry and is asked again next tick, so the moment a transporter
    // arrives it is fed — no queue, no order, no memory of how long it waited.
    if (source < 0) continue;

    buildings ??= state.buildings.slice();
    const building = buildings[source]!;
    const stock = building.stock.slice();
    stock[Good.Food] = stock[Good.Food]! - 1;
    buildings[source] = { ...building, stock };

    families ??= state.families.slice();
    // Anchored on NOW rather than advanced by one interval. A family that went hungry for five minutes
    // does not owe five minutes of meals; it eats when food appears and waits the full interval again.
    families[index] = { ...family, fedTick: state.grownTicks };
  }

  if (families) state.families = families;
  if (buildings) state.buildings = buildings;
}

/**
 * The store a settlement should feed a family from, as an index, or -1.
 *
 * Fullest first, not nearest: a family is fed wherever it lives and nobody walks, so distance means
 * nothing here — while draining the biggest store first keeps the small ones as buffers for the
 * transporters filling them. The tie-break is array order, which is id order, so two peers agree.
 */
function nearestFood(buildings: readonly Building[], settlementId: number): number {
  let best = -1;
  let bestHeld = 0;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    if (!distributesFood(building.kind)) continue;
    const held = building.stock[Good.Food]!;
    if (held <= 0 || held <= bestHeld) continue;
    best = index;
    bestHeld = held;
  }
  return best;
}
