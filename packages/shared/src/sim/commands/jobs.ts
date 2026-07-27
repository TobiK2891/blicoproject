/**
 * Validation for the two family commands: give a family a job, or move it into a different house.
 *
 * `setJob` is the one command in this phase that runs a path query, and it is charged against the same
 * per-tick expansion budget a move order is. That is deliberate: the budget bounds a TICK's search
 * work, and a command that could search outside it would make the bound a suggestion.
 */

import { TICK_RATE } from "../config";
import { JOB_KEYS, JobKind, type JobId } from "../econ/goods";
import { BuildingKind, HOUSING } from "../econ/buildings";
import { Control, type GameState, type PlayerState } from "../types";
import { CARRYING_NONE, Stall, WorkPhase } from "../jobs/types";
import { JOB_ZONE } from "../zones/types";
import {
  legTicksBetween,
  pickWorkCell,
  storeForJob,
  buildingById,
  takenCells,
  kindCrowding,
  zoneById,
} from "../jobs/assign";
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
    // Gathering ground holds one worker per fixed area — see `CELLS_PER_WORKER` for why only those two
    // kinds, and `kindCrowding` for why the area is the settlement's whole holding of the kind rather than
    // this one zone. Asking per zone made a shoreline painted in three strokes support fewer fishers than
    // the same water painted in one.
    const crowding = kindCrowding(state, family.settlementId, needsZone, family.id);
    if (crowding.workers >= crowding.cap) return "zone-crowded";
    return null;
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
    const seed = worldOf(runtime, zone.cells[0]!);
    const store = storeForJob(state, family.settlementId, job, seed.x, seed.z);
    // A Forester produces nothing and so has no store; it walks home instead, and a family with no
    // home at all is refused rather than given a job it cannot start.
    const anchor =
      store >= 0 ? state.buildings[store]! : buildingById(state.buildings, family.homeId);
    if (!anchor) return { ok: false, reason: "no-housing", command };
    // Avoiding the cells this zone's other families hold, so a second worker starts somewhere else rather
    // than inside the first.
    workCell = pickWorkCell(
      runtime.ctx,
      zone,
      takenCells(state, zone.id, family.id),
      anchor.x,
      anchor.z,
    );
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

export function validateRelocateFamily(
  state: GameState,
  command: Extract<Command, { type: "relocateFamily" }>,
): Plan {
  const index = familyIndexOf(state, command.familyId);
  if (index < 0) return { ok: false, reason: "no-such-family", command };
  const family = state.families[index]!;
  if (family.owner !== command.owner) return { ok: false, reason: "not-owner", command };

  const home = buildingById(state.buildings, command.homeId);
  if (!home || home.settlementId !== family.settlementId)
    return { ok: false, reason: "no-such-building", command };
  if (home.built !== 1) return { ok: false, reason: "already-built", command };
  if (HOUSING[home.kind] <= 0) return { ok: false, reason: "no-housing", command };

  // Count who already lives there. The family moving does not free its own place until it has left, so
  // moving into the house it is already in is a no-op rather than a refusal.
  if (home.id !== family.homeId) {
    let occupied = 0;
    for (const other of state.families) if (other.homeId === home.id) occupied++;
    if (occupied >= HOUSING[home.kind]) return { ok: false, reason: "no-housing", command };
  }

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
    // The workplace, for the two jobs whose origin is a building the player picked rather than a zone:
    // the shed a transporter empties, and the bakery a baker works in. Zero for everyone else.
    sourceId:
      command.job === JobKind.Transporter || command.job === JobKind.Baker ? command.targetId : 0,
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
