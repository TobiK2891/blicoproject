/**
 * Buying people: a family, an explorer, and the party of five that founds the next settlement.
 *
 * ## Why a settler party costs supplies as well as families
 *
 * The plan lists only the five idle families. That is not enough on its own, and the gap is a real
 * exploit rather than a theoretical one: `foundSettlement` puts `CARRIED_WOOD` and `CARRIED_FOOD` into
 * the new Camp out of nothing, so a settlement that could buy a party from five idle families would be a
 * wood press — buy, found, collect ten wood and ten food, repeat. So the party is charged exactly what it
 * will put down. Stated here rather than absorbed silently, because it is a rule the plan does not have.
 *
 * The five families are consumed, not moved: they leave with the party and arrive as the party's own five.
 * That is why the count is exactly `FAMILIES_PER_PARTY` and not a number of its own — one number for "how
 * many families a party is" keeps the two ends of the trip agreeing.
 *
 * ## Why housing is the real cost of a family
 *
 * Food and wool are cheap. What actually limits population is a roof, which is what makes building huts
 * the thing a growing settlement does — and it is why `buyFamily` checks free housing rather than total
 * housing: a Camp with five families in it has no room, however much food is in the store.
 */

import {
  CARRIED_FOOD,
  CARRIED_WOOD,
  EXPLORER_COST_FOOD,
  EXPLORER_COST_WOOL,
  FAMILIES_PER_PARTY,
  FAMILY_COST_FOOD,
  FAMILY_COST_WOOL,
  MAX_SETTLEMENTS_PER_PLAYER,
} from "../config";
import { distributesFood, HOUSING, isCore } from "../econ/buildings";
import { Good, JobKind } from "../econ/goods";
import { edibleFood, housingOf, settlementStock } from "../econ/stock";
import { BuildPhase, Control, UnitKind, EMPTY_PATH } from "../types";
import { CARRYING_NONE, Stall, WorkPhase } from "../jobs/types";
import type { Building, Family, GameState, PlayerState, Settlement } from "../types";
import type { Command, Plan, RejectReason } from "./types";

function playerOf(state: GameState, slot: number): PlayerState | undefined {
  for (const player of state.players) if (player.slot === slot) return player;
  return undefined;
}

function settlementOf(state: GameState, id: number): Settlement | undefined {
  for (const settlement of state.settlements) if (settlement.id === id) return settlement;
  return undefined;
}

function buildingById(state: GameState, id: number): Building | undefined {
  for (const building of state.buildings) if (building.id === id) return building;
  return undefined;
}

/** Families of this settlement that could leave with a party: no job, no site. */
export function idleFamilies(state: GameState, settlementId: number): number[] {
  const out: number[] = [];
  for (let index = 0; index < state.families.length; index++) {
    const family = state.families[index]!;
    if (family.settlementId !== settlementId) continue;
    if (family.job !== JobKind.None || family.siteId !== 0) continue;
    out.push(index);
  }
  return out;
}

/**
 * Why a new family cannot be bought, or null.
 *
 * Exported so the settlement panel disables its button and says which of the three reasons it is — the
 * same argument `placeProblem` and `upgradeProblem` make, and the reason a control that can only fail is
 * worse than no control.
 */
export function familyProblem(state: GameState, settlement: Settlement): RejectReason | null {
  const stock = settlementStock(state.buildings, settlement.id);
  // Food from a Warehouse or the core only — a family cannot be fed out of a fishing shed, so it cannot
  // be raised out of one either. `edibleFood` is the single predicate both rules read.
  if (edibleFood(state.buildings, settlement.id) < FAMILY_COST_FOOD) return "not-enough-food";
  if (stock[Good.Wool]! < FAMILY_COST_WOOL) return "not-enough-wool";

  const housing = housingOf(state.buildings, settlement.id, HOUSING);
  let families = 0;
  for (const family of state.families) if (family.settlementId === settlement.id) families++;
  if (families >= housing) return "no-housing";
  return null;
}

/**
 * Why an explorer cannot be recruited, or null.
 *
 * Three costs in the order they are cheapest to check, and the family is one of them: see
 * `EXPLORER_COST_FOOD` for why a scout comes out of a household rather than only out of the stores.
 * One idle family, not five — an explorer is one person, where a party is five.
 */
export function explorerProblem(state: GameState, settlement: Settlement): RejectReason | null {
  if (edibleFood(state.buildings, settlement.id) < EXPLORER_COST_FOOD) return "not-enough-food";
  const stock = settlementStock(state.buildings, settlement.id);
  if (stock[Good.Wool]! < EXPLORER_COST_WOOL) return "not-enough-wool";
  if (idleFamilies(state, settlement.id).length < 1) return "no-idle-family";
  return null;
}

/** Why a settler party cannot be bought, or null. */
export function settlersProblem(
  state: GameState,
  player: PlayerState,
  settlement: Settlement,
): RejectReason | null {
  if (player.padCount >= MAX_SETTLEMENTS_PER_PLAYER) return "settlement-limit";
  if (idleFamilies(state, settlement.id).length < FAMILIES_PER_PARTY) return "no-idle-family";
  const stock = settlementStock(state.buildings, settlement.id);
  if (stock[Good.Wood]! < CARRIED_WOOD) return "not-enough-wood";
  if (edibleFood(state.buildings, settlement.id) < CARRIED_FOOD) return "not-enough-food";
  return null;
}

export function validateBuyFamily(
  state: GameState,
  command: Extract<Command, { type: "buyFamily" }>,
): Plan {
  const player = playerOf(state, command.owner);
  if (!player) return { ok: false, reason: "no-such-unit", command };
  if (player.control !== Control.Human) return { ok: false, reason: "not-controlled", command };
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return { ok: false, reason: "no-such-settlement", command };
  if (settlement.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const problem = familyProblem(state, settlement);
  if (problem) return { ok: false, reason: problem, command };
  return { ok: true, command, unitIndices: [] };
}

export function validateBuySettlers(
  state: GameState,
  command: Extract<Command, { type: "buySettlers" }>,
): Plan {
  const player = playerOf(state, command.owner);
  if (!player) return { ok: false, reason: "no-such-unit", command };
  if (player.control !== Control.Human) return { ok: false, reason: "not-controlled", command };
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return { ok: false, reason: "no-such-settlement", command };
  if (settlement.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const problem = settlersProblem(state, player, settlement);
  if (problem) return { ok: false, reason: problem, command };
  // The five that leave, resolved here so `apply` cannot pick a different five — and so it cannot
  // discover halfway through that one of them took a job in the meantime.
  return {
    ok: true,
    command,
    unitIndices: [],
    party: idleFamilies(state, settlement.id).slice(0, FAMILIES_PER_PARTY),
  };
}

export function validateBuyExplorer(
  state: GameState,
  command: Extract<Command, { type: "buyExplorer" }>,
): Plan {
  const player = playerOf(state, command.owner);
  if (!player) return { ok: false, reason: "no-such-unit", command };
  if (player.control !== Control.Human) return { ok: false, reason: "not-controlled", command };
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return { ok: false, reason: "no-such-settlement", command };
  if (settlement.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const problem = explorerProblem(state, settlement);
  if (problem) return { ok: false, reason: problem, command };
  // WHICH family leaves is decided here, for the reason `buySettlers` gives: `apply` must not be able
  // to pick a different one, or to discover on arrival that the one it wanted has taken a job.
  return {
    ok: true,
    command,
    unitIndices: [],
    party: idleFamilies(state, settlement.id).slice(0, 1),
  };
}

export function applyBuyExplorer(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "buyExplorer" }>,
): void {
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return;
  const leaving = new Set(plan.party ?? []);
  if (leaving.size === 0) return;

  const buildings = state.buildings.slice();
  takeFood(buildings, settlement.id, EXPLORER_COST_FOOD);
  takeAnywhere(buildings, settlement.id, Good.Wool, EXPLORER_COST_WOOL);
  state.buildings = buildings;

  const remaining: Family[] = [];
  for (let index = 0; index < state.families.length; index++) {
    if (leaving.has(index)) continue;
    remaining.push(state.families[index]!);
  }
  state.families = remaining;

  const core = buildingById(state, settlement.coreId);
  state.units = [
    ...state.units,
    {
      id: state.nextUnitId++,
      owner: command.owner,
      kind: UnitKind.Explorer,
      // At the core, like a party: separation moves it clear on the next tick, so there is no offset
      // invented here that would then disagree with what separation wants.
      x: core?.x ?? settlement.pad.x,
      z: core?.z ?? settlement.pad.z,
      path: EMPTY_PATH,
      pathSeg: 0,
    },
  ];
}

export function applyBuyFamily(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "buyFamily" }>,
): void {
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return;
  const buildings = state.buildings.slice();
  takeFood(buildings, settlement.id, FAMILY_COST_FOOD);
  takeAnywhere(buildings, settlement.id, Good.Wool, FAMILY_COST_WOOL);
  state.buildings = buildings;

  state.families = [
    ...state.families,
    {
      id: state.nextFamilyId++,
      owner: command.owner,
      settlementId: settlement.id,
      homeId: freeHome(state, buildings, settlement.id),
      siteId: 0,
      phase: BuildPhase.Idle,
      phaseTicks: 0,
      job: JobKind.None,
      zoneId: 0,
      targetId: 0,
      sourceId: 0,
      carrying: CARRYING_NONE,
      workCell: 0,
      travelTicks: 1,
      workPhase: WorkPhase.Idle,
      workTicks: 0,
      stall: Stall.None,
      // Fed on arrival. A family that turned up already hungry would be a purchase that immediately
      // reports a problem, which reads as the purchase having failed.
      fedTick: state.grownTicks,
    },
  ];
  void plan;
}

export function applyBuySettlers(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "buySettlers" }>,
): void {
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement) return;
  const leaving = new Set(plan.party ?? []);
  if (leaving.size === 0) return;

  const buildings = state.buildings.slice();
  takeAnywhere(buildings, settlement.id, Good.Wood, CARRIED_WOOD);
  takeFood(buildings, settlement.id, CARRIED_FOOD);
  state.buildings = buildings;

  // The five leave. Filtered rather than spliced by index, so the ascending-index assumption the plan
  // makes cannot become load-bearing here as well.
  const remaining: Family[] = [];
  for (let index = 0; index < state.families.length; index++) {
    if (leaving.has(index)) continue;
    remaining.push(state.families[index]!);
  }
  state.families = remaining;

  const core = buildingById(state, settlement.coreId);
  state.units = [
    ...state.units,
    {
      id: state.nextUnitId++,
      owner: command.owner,
      kind: UnitKind.Settlers,
      // At the core, which is where a party forms. Separation moves it off the building on the next tick,
      // so there is no need to invent an offset here that would then disagree with what separation wants.
      x: core?.x ?? settlement.pad.x,
      z: core?.z ?? settlement.pad.z,
      path: EMPTY_PATH,
      pathSeg: 0,
    },
  ];
}

/** Take food from where it can be EATEN, fullest store first. */
function takeFood(buildings: Building[], settlementId: number, wanted: number): void {
  let remaining = wanted;
  while (remaining > 0) {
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
    if (best < 0) return;
    const building = buildings[best]!;
    const take = bestHeld < remaining ? bestHeld : remaining;
    const stock = building.stock.slice();
    stock[Good.Food] = bestHeld - take;
    buildings[best] = { ...building, stock };
    remaining -= take;
  }
}

/** Take a good from anywhere in the settlement, fullest store first. */
function takeAnywhere(
  buildings: Building[],
  settlementId: number,
  good: number,
  wanted: number,
): void {
  let remaining = wanted;
  while (remaining > 0) {
    let best = -1;
    let bestHeld = 0;
    for (let index = 0; index < buildings.length; index++) {
      const building = buildings[index]!;
      if (building.settlementId !== settlementId || building.built !== 1) continue;
      const held = building.stock[good]!;
      if (held <= 0 || held <= bestHeld) continue;
      best = index;
      bestHeld = held;
    }
    if (best < 0) return;
    const building = buildings[best]!;
    const take = bestHeld < remaining ? bestHeld : remaining;
    const stock = building.stock.slice();
    stock[good] = bestHeld - take;
    buildings[best] = { ...building, stock };
    remaining -= take;
  }
}

/**
 * A building with a free place to live, preferring a hut over the Camp.
 *
 * The Camp last, so a new family moves into the housing a player built for it and the Camp's five places
 * stay available for the upgrade condition — which counts huts, not occupancy.
 */
function freeHome(state: GameState, buildings: readonly Building[], settlementId: number): number {
  const occupied = new Map<number, number>();
  for (const family of state.families) {
    if (family.settlementId !== settlementId) continue;
    occupied.set(family.homeId, (occupied.get(family.homeId) ?? 0) + 1);
  }
  let fallback = 0;
  for (const building of buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    const room = HOUSING[building.kind];
    if (room <= 0 || (occupied.get(building.id) ?? 0) >= room) continue;
    if (isCore(building.kind)) {
      fallback = building.id;
      continue;
    }
    return building.id;
  }
  return fallback;
}
