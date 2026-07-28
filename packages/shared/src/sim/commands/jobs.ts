/**
 * Validation for the two family commands: give a family a job, or move it into a different house.
 *
 * `setJob` is the one command in this phase that runs a path query, and it is charged against the same
 * per-tick expansion budget a move order is. That is deliberate: the budget bounds a TICK's search
 * work, and a command that could search outside it would make the bound a suggestion.
 */

import { TICK_RATE } from "../config";
import { JOB_KEYS, JobKind, type JobId } from "../econ/goods";
import { accepts, BuildingKind, HOUSING } from "../econ/buildings";
import { Control, type GameState, type PlayerState } from "../types";
import { CARRYING_NONE, Stall, WorkPhase } from "../jobs/types";
import { JOB_ZONE } from "../zones/types";
import {
  legTicksBetween,
  storeForJob,
  buildingById,
  crowdingOf,
  NO_STORE,
  zoneById,
} from "../jobs/assign";
import { pickFarmCell, pickWorkCell, takenCells, takenParcels } from "../jobs/pick";
import { JOB_PRODUCES } from "../econ/goods";
import { growsCrop } from "../zones/types";
import { zoneCellAt, zoneCellWorld } from "../zones/grid";
import type { SimRuntime } from "../runtime";
import type { Command, Plan, RejectReason } from "./types";

function playerOf(state: GameState, slot: number): PlayerState | undefined {
  for (const player of state.players) if (player.slot === slot) return player;
  return undefined;
}

function familyIndexOf(state: GameState, id: number): number {
  for (let index = 0; index < state.families.length; index++) {
    if (state.families[index]!.id === id) return index;
  }
  return -1;
}

/**
 * Why a family cannot take this job, or null.
 *
 * Exported so the UI asks exactly the question the validator will, the way `placeProblem` already does
 * for buildings — a menu that offers a job the simulation refuses leaves the player unable to tell
 * which of the two is wrong.
 */
export function jobProblem(
  state: GameState,
  /** `id` so the crowding check can exclude the family being assigned. */
  family: { id: number; siteId: number; settlementId: number },
  job: number,
  zoneId: number,
  targetId: number,
): RejectReason | null {
  if (!Number.isInteger(job) || job < 0 || job >= JOB_KEYS.length) return "unknown-job";
  // `Carried` and `Builder` are origins, not assignments: one is the settlers' own supplies and the
  // other is what a family hauling to a site already is. Neither can be chosen.
  if (job === JobKind.Carried || job === JobKind.Builder) return "unknown-job";
  // A family at a site is occupied for the whole build. Taking it off would abandon a half-built
  // house, which `cancelBuilding` exists to do deliberately.
  if (family.siteId !== 0) return "family-is-building";

  if (job === JobKind.None) return null;

  const needsZone = JOB_ZONE[job as JobId];
  if (needsZone !== null) {
    const zone = zoneById(state.zones, zoneId);
    if (!zone || zone.settlementId !== family.settlementId) return "no-such-zone";
    if (zone.kind !== needsZone) return "wrong-zone-kind";
    if (zone.cells.length === 0) return "no-such-zone";
    // How many may work this ground. Two rules behind one call: gathering ground holds one worker per fixed
    // AREA pooled across the settlement's zones of the kind (`kindCrowding`), and a field holds one farmer
    // per PARCEL of its own (`crowdingOf`). Both report the same refusal, because from the player's side
    // they are the same sentence: this ground is full, paint more.
    const crowding = crowdingOf(state, family.settlementId, needsZone, zoneId, family.id);
    if (crowding.workers >= crowding.cap) return "zone-crowded";
    // The store the player picked for this job's output, if they picked one. A preference, so the only thing
    // refused here is a store that could never take the good at all — a full one falls through to the
    // nearest with room at delivery time (`storeForJob`), which is what keeps the choice from becoming a
    // trap the player set for themselves ten minutes ago.
    return storeProblem(state, family, job as JobId, targetId);
  }

  if (job === JobKind.Transporter) {
    const source = buildingById(state.buildings, targetId);
    if (!source || source.settlementId !== family.settlementId) return "no-such-building";
    if (source.built !== 1) return "already-built";
    return null;
  }

  if (job === JobKind.Baker) {
    // A Bakery is a Baker's zone: it is where the work happens, and it is the player's choice the same
    // way a wood is a lumberjack's. Named through `targetId` for the same reason a transporter's shed is
    // — the command has one field for "the building this job is about".
    const bakery = buildingById(state.buildings, targetId);
    if (!bakery || bakery.settlementId !== family.settlementId) return "no-such-building";
    if (bakery.kind !== BuildingKind.Bakery) return "wrong-workplace";
    if (bakery.built !== 1) return "already-built";
    return null;
  }

  // Nothing left: every job in the table is handled above. Refused rather than silently accepted, so a
  // client built against a newer table cannot park a family in a job nothing advances.
  return "unknown-job";
}

/**
 * Why this family cannot be told to deliver to this store, or null.
 *
 * `NO_STORE` — which is what every family starts with — always passes: it means "the nearest that will take
 * it", which is the behaviour there was before the choice existed.
 *
 * What is checked is only whether the building could EVER take the good from this job, because that is the
 * only part of the answer that does not change. Room is deliberately not checked: a store with none today
 * may have room in a minute, and refusing the command would make the player set the preference again once
 * the granary emptied. Exported so the panel greys the same buildings the validator would refuse.
 */
export function storeProblem(
  state: GameState,
  family: { settlementId: number },
  job: JobId,
  storeId: number,
): RejectReason | null {
  if (storeId === NO_STORE) return null;
  const good = JOB_PRODUCES[job];
  // A job that produces nothing has nowhere to send it. A Forester walks home empty-handed by design, so
  // naming a store for one is a command that could only ever be a mistake.
  if (good === null) return "wrong-store";
  const store = buildingById(state.buildings, storeId);
  if (!store || store.settlementId !== family.settlementId) return "no-such-building";
  if (store.built !== 1) return "already-built";
  // The acceptance TABLE, not `acceptableAmount` — which also asks whether there is room, and room is
  // exactly the part that must not be checked here. Storage is keyed on (good, producing job), so a
  // collector hut takes food from a Forager and refuses the same food from a Fisher.
  if (!accepts(store.kind, good, job)) return "wrong-store";
  return null;
}

export function validateSetJob(
  state: GameState,
  command: Extract<Command, { type: "setJob" }>,
  runtime: SimRuntime,
  budget: { expansions: number },
): Plan {
  const player = playerOf(state, command.owner);
  if (!player) return { ok: false, reason: "no-such-unit", command };
  if (player.control !== Control.Human) return { ok: false, reason: "not-controlled", command };

  const index = familyIndexOf(state, command.familyId);
  if (index < 0) return { ok: false, reason: "no-such-family", command };
  const family = state.families[index]!;
  if (family.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const bad = jobProblem(state, family, command.job, command.zoneId, command.targetId);
  if (bad) return { ok: false, reason: bad, command };

  if (command.job === JobKind.None) {
    return { ok: true, command, unitIndices: [], assignment: { familyIndex: index } };
  }

  const job = command.job as JobId;
  // Work out the cell and the store here, because "can this job be done" and "where would it be done"
  // are one question — and `apply` must not be able to discover on arrival that there is nowhere to work.
  let workCell = 0;
  let targetId = command.targetId;
  let fromX = 0;
  let fromZ = 0;
  let toX = 0;
  let toZ = 0;

  if (job === JobKind.Transporter || job === JobKind.Baker) {
    // Both jobs work AT a building rather than on ground, so its own cell is the work cell and the leg
    // measured is the one they repeat: shed → core for a transporter, bakery → core for a baker, because
    // in both cases the destination is chosen on arrival and the core is where it usually is.
    const workplace = buildingById(state.buildings, command.targetId)!;
    workCell = cellOf(runtime, workplace.x, workplace.z);
    fromX = workplace.x;
    fromZ = workplace.z;
    const core = coreOf(state, family.settlementId);
    toX = core.x;
    toZ = core.z;
  } else {
    const zone = zoneById(state.zones, command.zoneId)!;
    // Two nearest-searches, in this order, because each needs the other's answer to be meaningful:
    // the store is chosen for its distance to the ZONE, and then the cell within the zone is chosen for
    // its distance to that store. Doing it the other way round would pick a cell before knowing which
    // way the carry runs.
    //
    // `command.targetId` is the player's chosen store for a producing zone job, so it enters here — which
    // is what makes the choice cost what it should. The leg time below is measured against whatever this
    // returns, so picking a warehouse across the settlement lengthens every cycle. Applying a preference
    // anywhere later would have left `travelTicks` measured against the old store, and a distant store
    // would then have been free (ADR 0035).
    const seed = worldOf(runtime, zone.cells[0]!);
    const store = storeForJob(state, family.settlementId, job, seed.x, seed.z, command.targetId);
    // A Forester produces nothing and so has no store; it walks home instead, and a family with no
    // home at all is refused rather than given a job it cannot start.
    const anchor =
      store >= 0 ? state.buildings[store]! : buildingById(state.buildings, family.homeId);
    if (!anchor) return { ok: false, reason: "no-housing", command };
    // Avoiding the cells this zone's other families hold, so a second worker starts somewhere else rather
    // than inside the first — and on a field, avoiding whole PARCELS, because two farmers sharing fifty
    // cells would take turns sowing what the other had just sown.
    workCell = growsCrop(zone.kind)
      ? pickFarmCell(
          runtime.ctx,
          zone,
          takenCells(state, zone.id, family.id),
          new Set(takenParcels(state, zone, family.id).keys()),
          anchor.x,
          anchor.z,
        )
      : pickWorkCell(runtime.ctx, zone, takenCells(state, zone.id, family.id), anchor.x, anchor.z);
    if (workCell < 0) return { ok: false, reason: "no-such-zone", command };
    targetId = anchor.id;
    fromX = anchor.x;
    fromZ = anchor.z;
    const work = worldOf(runtime, workCell);
    toX = work.x;
    toZ = work.z;
  }

  const travelTicks = legTicksBetween(runtime, budget, fromX, fromZ, toX, toZ, TICK_RATE);

  return {
    ok: true,
    command,
    unitIndices: [],
    assignment: { familyIndex: index, workCell, targetId, travelTicks },
  };
}

/**
 * Why this family cannot move into this building, or null.
 *
 * Extracted so the UI asks the question the validator will — `jobProblem`'s arrangement, and the reason it
 * exists: a Relocate button that offered a full hut would leave the player unable to tell whether the
 * building or the command was wrong.
 */
export function relocateProblem(
  state: GameState,
  family: { homeId: number; settlementId: number },
  homeId: number,
): RejectReason | null {
  const home = buildingById(state.buildings, homeId);
  if (!home || home.settlementId !== family.settlementId) return "no-such-building";
  if (home.built !== 1) return "already-built";
  if (HOUSING[home.kind] <= 0) return "no-housing";
  // Count who already lives there. The family moving does not free its own place until it has left, so
  // moving into the house it is already in is a no-op rather than a refusal.
  if (home.id !== family.homeId) {
    let occupied = 0;
    for (const other of state.families) if (other.homeId === home.id) occupied++;
    if (occupied >= HOUSING[home.kind]) return "no-housing";
  }
  return null;
}

export function validateRelocateFamily(
  state: GameState,
  command: Extract<Command, { type: "relocateFamily" }>,
): Plan {
  const index = familyIndexOf(state, command.familyId);
  if (index < 0) return { ok: false, reason: "no-such-family", command };
  const family = state.families[index]!;
  if (family.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const bad = relocateProblem(state, family, command.homeId);
  if (bad) return { ok: false, reason: bad, command };

  return { ok: true, command, unitIndices: [], assignment: { familyIndex: index } };
}

/** World position of a ZONE cell — the grid a zone's cells are indexed in. */
function worldOf(runtime: SimRuntime, cell: number): { x: number; z: number } {
  return zoneCellWorld(runtime.ctx, cell);
}

/** ZONE cell containing a world position. A `workCell` is always a zone cell, never a nav cell. */
function cellOf(runtime: SimRuntime, x: number, z: number): number {
  return zoneCellAt(runtime.ctx, x, z);
}

function coreOf(state: GameState, settlementId: number): { x: number; z: number } {
  for (const settlement of state.settlements) {
    if (settlement.id !== settlementId) continue;
    const core = buildingById(state.buildings, settlement.coreId);
    if (core) return { x: core.x, z: core.z };
    return { x: settlement.pad.x, z: settlement.pad.z };
  }
  return { x: 0, z: 0 };
}

/** Apply a validated assignment. Total — every decision was made above. */
export function applySetJob(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "setJob" }>,
): void {
  const assignment = plan.assignment;
  if (!assignment) return;
  const families = state.families.slice();
  const family = families[assignment.familyIndex]!;
  families[assignment.familyIndex] = {
    ...family,
    job: command.job as JobId,
    zoneId: command.job === JobKind.None ? 0 : command.zoneId,
    targetId: assignment.targetId ?? 0,
    // The building this job is ABOUT, which is `command.targetId` for all three of the jobs that have one:
    // the shed a transporter empties, the bakery a baker works in, and the store a gatherer's output should
    // go to. Zero when the player named nothing — and for a gatherer that means "the nearest that will take
    // it", which is what every family starts with.
    sourceId: command.job === JobKind.None ? 0 : command.targetId,
    workCell: assignment.workCell ?? 0,
    travelTicks: assignment.travelTicks ?? 1,
    // Always restarts from idle, and drops whatever it was holding into nothing. A family reassigned
    // mid-carry losing one good is a fair price for not having to model a sack in limbo.
    carrying: CARRYING_NONE,
    workPhase: WorkPhase.Idle,
    workTicks: 0,
    stall: Stall.None,
  };
  state.families = families;
}

export function applyRelocateFamily(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  command: Extract<Command, { type: "relocateFamily" }>,
): void {
  const assignment = plan.assignment;
  if (!assignment) return;
  const families = state.families.slice();
  const family = families[assignment.familyIndex]!;
  families[assignment.familyIndex] = { ...family, homeId: command.homeId };
  state.families = families;
}
