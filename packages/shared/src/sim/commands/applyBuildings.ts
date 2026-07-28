/**
 * Applying the building commands. Total, like the rest of `apply` — no rule is decided here.
 *
 * ## Reserving is spending
 *
 * Placing a site takes its wood out of storage immediately. It is not a promise to pay later, and
 * that removes a whole family of bugs at once: the wood cannot be spent twice by placing two sites,
 * and it cannot evaporate because a lumberjack emptied the shed it was going to come from. What the
 * hauler then carries is already paid for, so `owed` counts TRIPS and nothing else.
 *
 * Cancelling refunds it, and a refund can be short if the settlement's stores filled up meanwhile —
 * which is honest rather than a rounding error: the wood came out of a store that somebody else has
 * since filled, and there is nowhere to put it back.
 */

import {
  BuildingKind,
  CAPACITY,
  COST_WOOD,
  HOUSING,
  isCore,
  type BuildingKindId,
} from "../econ/buildings";
import { Good, JobKind, emptyStock, type GoodId } from "../econ/goods";
import { giveGood, takeWood } from "../econ/stock";
import { CARRIED_FOOD, CARRIED_WOOD, FAMILIES_PER_PARTY, HAUL_PER_TRIP } from "../config";
import { BuildPhase, type Building, type Family, type GameState } from "../types";
import { CARRYING_NONE, Stall, WorkPhase } from "../jobs/types";
import type { Command, Plan } from "./types";

/** A finished building of `kind`, standing and empty. */
function finished(
  id: number,
  owner: number,
  settlementId: number,
  kind: BuildingKindId,
  x: number,
  z: number,
  rot: number,
): Building {
  return {
    id,
    owner,
    settlementId,
    kind,
    x,
    z,
    rot,
    built: 1,
    owed: 0,
    sourceId: 0,
    progress: 0,
    stock: emptyStock(),
  };
}

/**
 * Found a settlement: consume the party, raise its Camp, move its families in.
 *
 * The party is REMOVED, not parked. It was fifteen figures and five families, and those families are
 * now the settlement's — so leaving the unit behind would double them, and the unit has no meaning
 * once it has arrived.
 */
export function applyFoundSettlement(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "foundSettlement" }>,
): void {
  const pad = plan.pad!;
  const coreId = state.nextBuildingId++;
  const settlementId = state.nextSettlementId++;

  // The site is cleared. `validate` worked out which trees stood on the pad, and hands back the same
  // array when none did — so this assignment is free in the common case rather than a new array per
  // founding (see `fellTrees`).
  if (plan.clearedTrees) state.felled = plan.clearedTrees;

  state.settlements = [
    ...state.settlements,
    { id: settlementId, owner: command.owner, pad, coreId },
  ];

  const camp = finished(coreId, command.owner, settlementId, BuildingKind.Camp, pad.x, pad.z, 0);
  // The supplies the party carried in. `JobKind.Carried` is a real origin in the acceptance table,
  // so this goes through the same door every other delivery does.
  camp.stock[Good.Wood] = Math.min(CARRIED_WOOD, CAPACITY[BuildingKind.Camp]);
  camp.stock[Good.Food] = Math.min(
    CARRIED_FOOD,
    CAPACITY[BuildingKind.Camp] - camp.stock[Good.Wood]!,
  );
  state.buildings = [...state.buildings, camp];

  const families: Family[] = [];
  for (let k = 0; k < FAMILIES_PER_PARTY; k++) {
    families.push({
      id: state.nextFamilyId++,
      owner: command.owner,
      settlementId,
      homeId: coreId,
      siteId: 0,
      phase: BuildPhase.Idle,
      phaseTicks: 0,
      // Unemployed. The party arrives with supplies but no instructions, which is what makes the
      // opening a decision rather than a cutscene.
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
      // Fed on arrival, so the ten-minute clock starts at the founding rather than at tick zero — a party
      // that walked for five minutes must not arrive already hungry.
      fedTick: state.grownTicks,
    });
  }
  state.families = [...state.families, ...families];

  // Remove the party. `unitIndices` is ascending, and there is exactly one — but splicing by
  // descending index is the habit that keeps this correct if that ever stops being true.
  const units = state.units.slice();
  for (let k = plan.unitIndices.length - 1; k >= 0; k--) units.splice(plan.unitIndices[k]!, 1);
  state.units = units;

  for (let k = 0; k < state.players.length; k++) {
    const player = state.players[k]!;
    if (player.slot !== command.owner) continue;
    state.players[k] = { ...player, padCount: player.padCount + 1 };
  }
}

export function applyPlaceBuilding(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "placeBuilding" }>,
): void {
  const site = plan.site!;
  // The ground is cleared when the site is placed — see the note on `clearedTrees` in the plan.
  if (plan.clearedTrees) state.felled = plan.clearedTrees;
  const buildings = state.buildings.slice();
  // Pay first, so the site's `sourceId` names a store the wood actually came out of.
  const { sourceId } = takeWood(buildings, command.settlementId, site.x, site.z, site.cost);

  const id = state.nextBuildingId++;
  buildings.push({
    id,
    owner: command.owner,
    settlementId: command.settlementId,
    kind: command.kind as BuildingKindId,
    x: site.x,
    z: site.z,
    rot: command.rot,
    built: 0,
    // Trips, rounded up: a cost that does not divide by the load still needs a last part-load.
    owed: Math.ceil(site.cost / HAUL_PER_TRIP),
    sourceId,
    progress: 0,
    stock: emptyStock(),
  });
  state.buildings = buildings;

  const families = state.families.slice();
  const family = families[site.familyIndex]!;
  families[site.familyIndex] = {
    ...family,
    siteId: id,
    phase: BuildPhase.ToSource,
    // Zero, so `advanceConstruction` computes the leg on its first tick rather than duplicating the
    // travel-time arithmetic here.
    phaseTicks: 0,
  };
  state.families = families;
}

/** Free the family working a site, whatever it was doing. */
function releaseFamilies(state: GameState, buildingId: number): void {
  let families: Family[] | null = null;
  for (let index = 0; index < state.families.length; index++) {
    const family = state.families[index]!;
    if (family.siteId !== buildingId) continue;
    families ??= state.families.slice();
    families[index] = { ...family, siteId: 0, phase: BuildPhase.Idle, phaseTicks: 0 };
  }
  if (families) state.families = families;
}

/** Re-home every family living in a building that is about to disappear. */
function rehomeFamilies(state: GameState, buildingId: number, fallbackId: number): void {
  let families: Family[] | null = null;
  for (let index = 0; index < state.families.length; index++) {
    const family = state.families[index]!;
    if (family.homeId !== buildingId) continue;
    families ??= state.families.slice();
    families[index] = { ...family, homeId: fallbackId };
  }
  if (families) state.families = families;
}

export function applyCancelBuilding(
  state: GameState,
  command: Extract<Command, { type: "cancelBuilding" }>,
): void {
  const buildings = state.buildings.slice();
  let removed: Building | null = null;
  for (let index = 0; index < buildings.length; index++) {
    if (buildings[index]!.id !== command.buildingId) continue;
    removed = buildings[index]!;
    buildings.splice(index, 1);
    break;
  }
  if (!removed) return;
  // Refund what was reserved. Short if the stores filled while the site stood — the wood has
  // nowhere to go, and inventing room for it would be the bug.
  giveGood(buildings, removed.settlementId, Good.Wood, JobKind.Carried, COST_WOOD[removed.kind]);
  state.buildings = buildings;
  releaseFamilies(state, command.buildingId);
}

export function applyDemolishBuilding(
  state: GameState,
  command: Extract<Command, { type: "demolishBuilding" }>,
): void {
  const buildings = state.buildings.slice();
  let removed: Building | null = null;
  for (let index = 0; index < buildings.length; index++) {
    if (buildings[index]!.id !== command.buildingId) continue;
    removed = buildings[index]!;
    buildings.splice(index, 1);
    break;
  }
  if (!removed) return;

  // Whatever it held spills into the settlement's other stores, and whatever does not fit is lost.
  // No refund of the building's own cost: demolishing is not cancelling.
  for (let good = 0; good < removed.stock.length; good++) {
    const amount = removed.stock[good]!;
    if (amount > 0) {
      giveGood(buildings, removed.settlementId, good as GoodId, JobKind.Carried, amount);
    }
  }
  state.buildings = buildings;
  releaseFamilies(state, command.buildingId);
  // Families living here move back to the core, which is the one building that cannot be demolished.
  if (HOUSING[removed.kind] > 0) {
    const settlement = state.settlements.find((entry) => entry.id === removed!.settlementId);
    rehomeFamilies(state, removed.id, settlement?.coreId ?? 0);
  }
}

export function applyUpgradeCentre(
  state: GameState,
  command: Extract<Command, { type: "upgradeCentre" }>,
): void {
  const settlement = state.settlements.find((entry) => entry.id === command.settlementId);
  if (!settlement) return;

  const buildings = state.buildings.slice();
  takeWood(
    buildings,
    settlement.id,
    settlement.pad.x,
    settlement.pad.z,
    COST_WOOD[BuildingKind.Centre],
  );
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.id !== settlement.coreId) continue;
    // A kind change rather than a stage field: capacity, housing and art all differ, and a
    // conditional at every capacity lookup would be a branch that could be forgotten in one place.
    buildings[index] = { ...building, kind: BuildingKind.Centre };
    break;
  }
  state.buildings = buildings;

  // The Centre houses nobody, so anyone still registered to it has to move. `validate` proved there
  // are huts enough; this puts them in.
  const core = buildings.find((building) => building.id === settlement.coreId);
  if (core && HOUSING[core.kind] === 0) rehomeIntoHuts(state, settlement.id, settlement.coreId);
}

/** Spread families with no home into the settlement's spare living quarters, lowest id first. */
function rehomeIntoHuts(state: GameState, settlementId: number, coreId: number): void {
  const room = new Map<number, number>();
  for (const building of state.buildings) {
    if (building.settlementId !== settlementId || building.built !== 1) continue;
    if (building.id === coreId || isCore(building.kind)) continue;
    const housing = HOUSING[building.kind];
    if (housing > 0) room.set(building.id, housing);
  }
  for (const family of state.families) {
    if (family.settlementId !== settlementId || family.homeId === coreId) continue;
    const left = room.get(family.homeId);
    if (left !== undefined && left > 0) room.set(family.homeId, left - 1);
  }

  const families = state.families.slice();
  for (let index = 0; index < families.length; index++) {
    const family = families[index]!;
    if (family.settlementId !== settlementId || family.homeId !== coreId) continue;
    for (const [id, left] of room) {
      if (left <= 0) continue;
      families[index] = { ...family, homeId: id };
      room.set(id, left - 1);
      break;
    }
  }
  state.families = families;
}
