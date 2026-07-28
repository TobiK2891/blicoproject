/**
 * Starting a cycle: the checks that decide whether a family can set out at all.
 *
 * ## Re-validated once, at the start
 *
 * The zone can be erased, the store can fill, the wood can run out — all while a family is walking. It
 * would be wrong to re-check every tick (a per-tick scan of every zone's cells for no benefit) and wrong
 * never to re-check (a family delivering into a demolished shed). So the checks run when a cycle BEGINS,
 * which is every ~90 seconds per family, and a mid-cycle failure is caught at the one point it matters:
 * the deposit.
 *
 * This also runs every tick for an IDLE family, which is what makes a stall clear itself the moment the
 * player fixes the cause — brushing a zone back or building a store resumes work with no command.
 *
 * ## A carried good is never destroyed
 *
 * If the store was full when a family arrived, it kept what it was holding. The first branch below finds
 * anywhere that will take it and walks there, rather than starting a fresh cycle and carrying two of
 * something. Dropping the load would be simpler and would make a full warehouse silently eat the
 * settlement's output.
 */

import { Good, JOB_PRODUCES, JobKind } from "../../econ/goods";
import { CARRYING_NONE, WorkPhase } from "../../jobs/types";
import { buildingById, deliveryForTransport, storeForJob, zoneById } from "../../jobs/assign";
import {
  freeCells,
  pickFarmCell,
  pickPlantingCell,
  pickWorkCell,
  takenCells,
  takenParcels,
} from "../../jobs/pick";
import { grownPlanted, plantedSetFor } from "../../zones/planting";
import { parcelOfCell, stageOf } from "../../zones/parcels";
import { acceptableAmount } from "../../econ/stock";
import { fellsTrees, FieldStage, growsCrop, plantsTrees } from "../../zones/types";
import { felledSetFor, nextFelling, treesLeft } from "../../zones/trees";
import { zoneCellAt } from "../../zones/grid";
import type { SimRuntime } from "../../runtime";
import type { Building, Family, GameState, Zone } from "../../types";
import type { GoodId } from "../../econ/goods";
import { currentBuildings, currentZones, Stall, stall, writeFamily, type Writer } from "./writer";
import { beginBake } from "./bakery";
import { cellX, cellZ } from "./where";

export function tryBegin(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
): void {
  const buildings = currentBuildings(state, w);

  // Holding something already: the last cycle could not deliver.
  if (family.carrying !== CARRYING_NONE) {
    const here = standingAt(state, w, runtime, family);
    const target = redeliver(state, w, family, family.carrying, here.x, here.z);
    if (target < 0) {
      stall(state, w, index, family, Stall.StoreFull);
      return;
    }
    writeFamily(state, w, index, {
      ...family,
      targetId: buildings[target]!.id,
      workPhase: WorkPhase.ToStore,
      workTicks: family.travelTicks,
      stall: Stall.None,
    });
    return;
  }

  if (family.job === JobKind.Transporter) {
    beginTransport(state, w, index, family);
    return;
  }
  if (family.job === JobKind.Baker) {
    beginBake(state, w, index, family);
    return;
  }

  const zone = zoneById(currentZones(state, w), family.zoneId);
  if (!zone || zone.cells.length === 0) {
    stall(state, w, index, family, Stall.NoZone);
    return;
  }
  // Felling needs something left to fell — natural or planted. Checked here rather than at the end of the
  // work phase so a player is told the wood is gone instead of watching a lumberjack walk out and come
  // back empty.
  const planted = plantedSetFor(state, runtime);
  const felled = felledSetFor(state, runtime);
  // Two different sets on purpose. `planted` is every tree in the ground, which is what a nursery's
  // occupancy and the ground rules ask about; `fellable` is only the grown ones, which is all a lumberjack
  // may take. Handing the full set to `treesLeft` would let a wood be cut the moment it was replanted and
  // the five-minute growth would mean nothing.
  const fellable = fellsTrees(zone.kind) ? grownPlanted(state, state.grownTicks) : planted;
  if (
    fellsTrees(zone.kind) &&
    treesLeft(runtime.ctx, runtime.trees, zone.cells, felled, fellable) <= 0
  ) {
    stall(state, w, index, family, Stall.NoTrees);
    return;
  }
  // A farmer's PARCEL, resolved before anything that depends on it — which is both of the next two
  // decisions: whether there is anything to do at all, and whether this trip carries grain home.
  //
  // Anchored on the family's home rather than on its store, unlike every other job's work cell, because
  // the store cannot be chosen until the parcel is known and the parcel cannot be known until the cell is.
  // A home and a granary are both inside the settlement's levelled pad, so the two anchors differ by a few
  // metres against a walk of up to 250 m — the same argument `step/construction.ts` makes for taking its own
  // leg times from a straight line.
  let farmCell = family.workCell;
  let parcel = -1;
  if (growsCrop(zone.kind)) {
    const held = takenParcels(state, zone, family.id);
    parcel = parcelOfCell(zone.cells, farmCell);
    const mine = parcel >= 0 && (held.get(parcel) ?? family.id) >= family.id;
    if (!mine) {
      // Lower id keeps the parcel. Both families deciding to move would swap them for ever, which is why
      // this is an id comparison rather than "somebody else is here".
      const seat = homeSeat(state, buildings, family);
      farmCell = pickFarmCell(
        runtime.ctx,
        zone,
        takenCells(state, zone.id, family.id),
        new Set(held.keys()),
        seat.x,
        seat.z,
      );
      if (farmCell < 0) {
        stall(state, w, index, family, Stall.NoZone);
        return;
      }
      parcel = parcelOfCell(zone.cells, farmCell);
    }
    if (parcel < 0) {
      stall(state, w, index, family, Stall.NoZone);
      return;
    }
    // A sown parcel has nothing for its farmer to do until it ripens — HIS parcel, so a farmer waits while
    // the neighbouring strip stands ready for somebody else. Told rather than hidden: the alternative is a
    // worker standing at home for a minute with no explanation, which reads as the job being broken.
    if (stageOf(zone, parcel, state.grownTicks) === FieldStage.Sown) {
      stall(state, w, index, family, Stall.Ripening);
      return;
    }
  }

  // Somewhere for the result to go, before the walk rather than after it.
  //
  // A trip that produces nothing needs no store and walks home instead — a Forester every time, and a
  // Farmer on the trip that SOWS. That is the whole of what makes the field two-stage: the same job walks
  // out empty-handed to sow and comes back loaded to reap, and which one it is depends on the parcel.
  let targetId = family.targetId;
  if (JOB_PRODUCES[family.job] !== null && !sowingOn(zone, parcel, state.grownTicks)) {
    const store = storeForJob(
      state,
      family.settlementId,
      family.job,
      cellX(runtime, farmCell),
      cellZ(runtime, farmCell),
      family.sourceId,
    );
    if (store < 0) {
      stall(state, w, index, family, Stall.StoreFull);
      return;
    }
    targetId = buildings[store]!.id;
  } else {
    if (family.homeId === 0) {
      stall(state, w, index, family, Stall.NoHome);
      return;
    }
    targetId = family.homeId;
  }

  // Where this cycle's work happens.
  //
  // Two of the jobs re-pick it every cycle, because for them the answer MOVES:
  //
  // - A forester's last cell now has a tree in it, so it takes the nearest empty one and the plantation
  //   grows outward from the side facing the settlement. A full nursery says so.
  // - A lumberjack goes to the tree it is about to fell — the standing one nearest its store — so the tree
  //   that vanishes is the tree the figure walked to. Anything else has the worker chopping air.
  //
  // Everyone else keeps the cell chosen at assignment, and re-picks only if the zone shrank under it.
  // `taken` is the cells this zone's OTHER families hold, so two workers never stand in the same 8 m square.
  const anchor = buildingById(buildings, targetId);
  const toX = anchor?.x ?? 0;
  const toZ = anchor?.z ?? 0;
  const taken = takenCells(state, zone.id, family.id);
  let workCell = farmCell;

  if (growsCrop(zone.kind)) {
    // Already settled above, because the parcel had to be known before the store could be chosen.
  } else if (plantsTrees(zone.kind)) {
    workCell = pickPlantingCell(runtime.ctx, zone, planted, taken, toX, toZ);
    if (workCell < 0) {
      stall(state, w, index, family, Stall.NoSpace);
      return;
    }
  } else if (fellsTrees(zone.kind)) {
    const next =
      nextFelling(runtime.ctx, runtime.trees, felled, fellable, freeCells(zone, taken), toX, toZ) ??
      nextFelling(runtime.ctx, runtime.trees, felled, fellable, zone.cells, toX, toZ);
    if (!next) {
      stall(state, w, index, family, Stall.NoTrees);
      return;
    }
    workCell =
      "natural" in next
        ? zoneCellAt(runtime.ctx, next.natural.x, next.natural.z)
        : next.plantedCell;
  } else if (!zone.cells.includes(workCell) || taken.has(workCell)) {
    workCell = pickWorkCell(runtime.ctx, zone, taken, toX, toZ);
    if (workCell < 0) {
      stall(state, w, index, family, Stall.NoZone);
      return;
    }
  }

  writeFamily(state, w, index, {
    ...family,
    targetId,
    workCell,
    workPhase: WorkPhase.ToWork,
    workTicks: family.travelTicks,
    stall: Stall.None,
  });
}

/**
 * Is this trip going to SOW rather than reap?
 *
 * True for any parcel that is not ripe, which is bare earth in practice — a growing one has already stalled
 * `Ripening` by the time this is asked. `parcel < 0` means the zone is not a field at all, so every other
 * job answers no.
 *
 * Pure in its arguments now rather than looking the zone up again, because the caller has already had to
 * resolve the parcel in order to know whether the family may set out at all. Asked in `finishWork` too, and
 * the answer decides where the family walks back to: choosing a granary for a trip that brings nothing home
 * would send a farmer across the settlement to deliver an empty pair of hands.
 */
export function sowingOn(zone: Zone, parcel: number, now: number): boolean {
  if (parcel < 0 || !growsCrop(zone.kind)) return false;
  return stageOf(zone, parcel, now) !== FieldStage.Ripe;
}

/**
 * Where a family's own front door is, or its settlement's core if it has no house.
 *
 * The anchor a farmer's parcel is chosen against. Falls back to the core rather than to the origin, because
 * `(0, 0)` is the corner of the map and would make every farmer pick the parcel nearest the north-west
 * edge of its field.
 */
function homeSeat(
  state: GameState,
  buildings: readonly Building[],
  family: Family,
): { x: number; z: number } {
  const home = buildingById(buildings, family.homeId);
  if (home) return { x: home.x, z: home.z };
  for (const settlement of state.settlements) {
    if (settlement.id !== family.settlementId) continue;
    const core = buildingById(buildings, settlement.coreId);
    if (core) return { x: core.x, z: core.z };
    return { x: settlement.pad.x, z: settlement.pad.z };
  }
  return { x: 0, z: 0 };
}

/** A transporter's cycle starts by walking to the shed it has been told to empty. */
function beginTransport(state: GameState, w: Writer, index: number, family: Family): void {
  const source = buildingById(currentBuildings(state, w), family.sourceId);
  if (!source || source.built !== 1) {
    stall(state, w, index, family, Stall.NoSource);
    return;
  }
  // Refuse to set out for nothing: if the shed holds nothing the settlement could use, say so rather
  // than have the figure walk a pointless round trip every ninety seconds.
  if (!pickTransportLoad(state, family, source)) {
    stall(state, w, index, family, Stall.NoGoods);
    return;
  }
  writeFamily(state, w, index, {
    ...family,
    workPhase: WorkPhase.ToWork,
    workTicks: family.travelTicks,
    stall: Stall.None,
  });
}

/**
 * What a transporter should lift out of `source`, and where it should take it.
 *
 * Both together, because they are one decision: a good is only worth lifting if somewhere will take it,
 * and that somewhere is exactly what the walk is aimed at.
 *
 * ## The bug this shape fixes
 *
 * It used to return only the good, and the work phase then left `targetId` pointing at the SOURCE. So a
 * transporter walked to the shed, loaded, walked all the way back to the shed, was refused by it (a
 * collector hut does not accept food from a transporter), stalled `StoreFull`, and only then set off for
 * the real destination — one wasted loaded leg per cycle and a stall reason flashing in the panel every
 * ninety seconds. It delivered in the end, which is why nothing failed; it simply took half again as long
 * as it should and blamed the store for it. `Family.sourceId` exists so the two halves can both be held.
 */
export function pickTransportLoad(
  state: GameState,
  family: Family,
  source: Building,
): { good: GoodId; deliveryIndex: number } | null {
  for (const good of TRANSPORTABLE) {
    if (source.stock[good]! <= 0) continue;
    const deliveryIndex = deliveryForTransport(
      state,
      family.settlementId,
      good,
      source.x,
      source.z,
    );
    if (deliveryIndex < 0) continue;
    return { good, deliveryIndex };
  }
  return null;
}

/** Goods a transporter will move, in the order it prefers them. Food first — that is the point. */
const TRANSPORTABLE: readonly GoodId[] = [Good.Food, Good.Grain, Good.Wool, Good.Wood];

/**
 * Anywhere in the settlement that would accept `good` from this family's job right now.
 *
 * Measured from where the family is STANDING, which after a failed delivery is the store that turned it
 * away — so it walks to the next-nearest rather than back across the settlement.
 */
export function redeliver(
  state: GameState,
  w: Writer,
  family: Family,
  good: GoodId,
  refX: number,
  refZ: number,
): number {
  const buildings = currentBuildings(state, w);
  let best = -1;
  let bestDistance = 0;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.settlementId !== family.settlementId) continue;
    if (acceptableAmount(building, good, family.job) <= 0) continue;
    const dx = building.x - refX;
    const dz = building.z - refZ;
    const distance = dx * dx + dz * dz;
    if (best >= 0 && distance >= bestDistance) continue;
    best = index;
    bestDistance = distance;
  }
  return best;
}

/**
 * Where a family holding a load is standing.
 *
 * The store it tried to deliver to, if that still exists; otherwise the cell it worked. Both are positions
 * already in the state, so two peers agree without anything extra being stored.
 */
function standingAt(
  state: GameState,
  w: Writer,
  runtime: SimRuntime,
  family: Family,
): { x: number; z: number } {
  const target = buildingById(currentBuildings(state, w), family.targetId);
  if (target) return { x: target.x, z: target.z };
  return { x: cellX(runtime, family.workCell), z: cellZ(runtime, family.workCell) };
}
