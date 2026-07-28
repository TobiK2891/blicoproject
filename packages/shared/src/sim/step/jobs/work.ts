/**
 * What happens when the work is finished, and when the load is handed over.
 *
 * The two moments a cycle changes the world. Everything between them is a timer.
 */

import { CARRY_PER_TRIP, TICK_RATE } from "../../config";
import { JOB_PRODUCES, JobKind, type GoodId } from "../../econ/goods";
import { acceptableAmount } from "../../econ/stock";
import { CARRYING_NONE, WorkPhase } from "../../jobs/types";
import { buildingById, hopTicks, zoneById } from "../../jobs/assign";
import { pickPlantingCell, takenCells } from "../../jobs/pick";
import { fellsTrees, FieldStage, growsCrop, plantsTrees, ZONE_JOB } from "../../zones/types";
import { felledSetFor, fellTree, nextFelling, treeKey } from "../../zones/trees";
import { grownPlanted, plantCell, plantedSetFor, unplantCell } from "../../zones/planting";
import { parcelOfCell, reapParcel, sowParcel, stageOf } from "../../zones/parcels";
import type { SimRuntime } from "../../runtime";
import type { Family, GameState, Zone } from "../../types";
import type { SimEvent } from "../step";
import {
  currentBuildings,
  currentZones,
  Stall,
  stall,
  writeBuilding,
  writeFamily,
  writeZone,
  type Writer,
} from "./writer";
import { carryAmount, finishBake } from "./bakery";
import { cellX, cellZ } from "./where";
import { pickTransportLoad } from "./begin";

/** The work is done. Produce something, fell or plant or sow, then head back. */
export function finishWork(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
  events?: SimEvent[],
): void {
  const toStore = (carrying: GoodId | typeof CARRYING_NONE): void => {
    writeFamily(state, w, index, {
      ...family,
      carrying,
      workPhase: WorkPhase.ToStore,
      workTicks: family.travelTicks,
      stall: Stall.None,
    });
  };

  if (family.job === JobKind.Transporter) {
    finishTransport(state, w, index, family);
    return;
  }
  if (family.job === JobKind.Baker) {
    finishBake(state, w, index, family);
    return;
  }

  const zone = zoneById(currentZones(state, w), family.zoneId);
  if (!zone) {
    stall(state, w, index, family, Stall.NoZone);
    return;
  }

  if (fellsTrees(zone.kind)) {
    // The grown cells only, matching `begin.ts`: a sapling is not wood yet (`TREE_GROW_TICKS`).
    const planted = grownPlanted(state, state.grownTicks);
    const felled = felledSetFor(state, runtime);
    const store = buildingById(currentBuildings(state, w), family.targetId);
    const toX = store?.x ?? cellX(runtime, family.workCell);
    const toZ = store?.z ?? cellZ(runtime, family.workCell);

    // The tree in the cell this family actually walked to, first. It picked that cell because a tree stood
    // in it, so taking that one is what makes the tree that vanishes the tree the worker is standing at —
    // and only if another lumberjack got there first does it fall back to the zone at large.
    const here = nextFelling(
      runtime.ctx,
      runtime.trees,
      felled,
      planted,
      [family.workCell],
      toX,
      toZ,
    );
    const taken =
      here ?? nextFelling(runtime.ctx, runtime.trees, felled, planted, zone.cells, toX, toZ);
    if (!taken) {
      stall(state, w, index, family, Stall.NoTrees);
      return;
    }
    // Two sets rather than two mechanisms: a natural tree is added to `felled`, a planted one removed from
    // `planted`. Both are things that exist rather than counters, which is what lets the tree be chosen by
    // GEOGRAPHY — nearest the store — instead of by an order that would have to stay fixed.
    if ("natural" in taken) {
      state.felled = fellTree(state.felled, treeKey(taken.natural.chunkKey, taken.natural.index));
    } else {
      const left = unplantCell(state.planted, state.plantedTick, taken.plantedCell);
      state.planted = left.cells;
      state.plantedTick = left.ticks;
    }
    events?.push({ type: "treeFelled", tick: state.tick, owner: family.owner, zoneId: zone.id });
  } else if (plantsTrees(zone.kind)) {
    // The cell the forester actually walked to. `tryBegin` chose a free one, but a second forester on the
    // same zone may have taken it in the meantime — so it is re-checked here rather than assumed.
    const planted = plantedSetFor(state, runtime);
    if (planted.has(family.workCell)) {
      stall(state, w, index, family, Stall.NoSpace);
      return;
    }
    const grown = plantCell(state.planted, state.plantedTick, family.workCell, state.grownTicks);
    state.planted = grown.cells;
    state.plantedTick = grown.ticks;
    plantAgain(state, runtime, w, index, family, zone);
    return;
  } else if (growsCrop(zone.kind)) {
    // The two-stage crop, on the ONE parcel this family works. A trip to bare earth sows and brings nothing
    // home; a trip to a ripe parcel reaps and carries the grain. Nothing does the waiting in between — the
    // parcel stores the tick it comes ripe on, so the farmer is never the thing holding a clock and neither
    // is a per-tick pass.
    const parcel = parcelOfCell(zone.cells, family.workCell);
    if (parcel < 0) {
      // The field was repainted under this worker while it walked. `NoSpace` rather than `NoZone`, because
      // the zone is plainly still there and "its zone is gone" would be a false report; `tryBegin` picks a
      // fresh parcel on the next tick.
      stall(state, w, index, family, Stall.NoSpace);
      return;
    }
    if (stageOf(zone, parcel, state.grownTicks) === FieldStage.Ripe) {
      writeZone(state, w, zone.id, (z) => reapParcel(z, parcel));
    } else {
      const now = state.grownTicks;
      writeZone(state, w, zone.id, (z) => sowParcel(z, parcel, now));
      toStore(CARRYING_NONE);
      return;
    }
  }

  // Read off the ZONE rather than the family: the two agree by construction, and taking it from the zone
  // is what makes a mismatched pair impossible rather than merely unlikely. A Forester's job produces
  // nothing, which is the empty-handed walk home.
  const produced = JOB_PRODUCES[ZONE_JOB[zone.kind]];
  toStore(produced === null ? CARRYING_NONE : produced);
}

/**
 * A forester straight on to the next hole, with no walk home in between.
 *
 * ## Why this job has no return leg
 *
 * Every other job's cycle is out, work, back, deposit — because every other job produces something that
 * has to go somewhere. A forester produces nothing: it leaves its work in the ground. So the walk home
 * was pure overhead, and it was expensive overhead — a 90 m nursery made the round trip about ninety
 * seconds, which put the planting rate at two thirds of a tree a minute. Skipping it gives thirty seconds
 * of planting plus a step of a cell or two, which is the two a minute the design asks for. The nursery
 * grows outward from the settlement side (`pickPlantingCell`), so the step stays short as it fills.
 *
 * A Farmer's sowing trip deliberately keeps its walk home even though it also delivers nothing, and the
 * asymmetry is the point: after sowing there is nothing to do at the field for a minute while the crop
 * ripens, so standing in it would be a worker visibly idle in a place it cannot work.
 *
 * A full nursery stalls with `NoSpace` rather than walking home, which is also the honest report: the
 * family has nowhere to plant, and it will resume the moment the player brushes more ground or a
 * lumberjack clears a cell.
 */
function plantAgain(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
  zone: Zone,
): void {
  // Nearest to the forester, not to the settlement — this is the one place those differ and it is worth
  // being explicit about. `tryBegin` picks the FIRST hole nearest the store, so a plantation still starts on
  // the settlement side and grows outward. But once the family is standing in the zone, "nearest the store"
  // means the next hole is anywhere on an arc at the same distance from home, so a 48 m nursery had the
  // forester crossing it end to end between plantings: measured, that was 12 s of walking against 24 s of
  // work, and it was what held the rate at 1.7 a minute instead of 2. It carries nothing home, so the store
  // has no claim on where it works next.
  const next = pickPlantingCell(
    runtime.ctx,
    zone,
    plantedSetFor(state, runtime),
    takenCells(state, zone.id, family.id),
    cellX(runtime, family.workCell),
    cellZ(runtime, family.workCell),
  );
  if (next < 0) {
    stall(state, w, index, family, Stall.NoSpace);
    return;
  }
  writeFamily(state, w, index, {
    ...family,
    workCell: next,
    workPhase: WorkPhase.ToWork,
    // The step between two holes, not the leg from home: `travelTicks` is the assignment-time walk out and
    // using it here would have a forester take half a minute to move eight metres.
    workTicks: hopTicks(runtime.ctx, family.workCell, next, TICK_RATE),
    carrying: CARRYING_NONE,
    stall: Stall.None,
  });
}

/** A transporter at the shed: lift a load and aim at where it is going. */
function finishTransport(state: GameState, w: Writer, index: number, family: Family): void {
  const buildings = currentBuildings(state, w);
  let sourceIndex = -1;
  for (let k = 0; k < buildings.length; k++) {
    if (buildings[k]!.id === family.sourceId) sourceIndex = k;
  }
  const source = sourceIndex >= 0 ? buildings[sourceIndex]! : undefined;
  if (!source) {
    stall(state, w, index, family, Stall.NoSource);
    return;
  }
  const load = pickTransportLoad(state, family, source);
  if (!load) {
    stall(state, w, index, family, Stall.NoGoods);
    return;
  }
  // Taken out of the shed NOW, not on arrival. Otherwise two transporters could both count the same
  // sack, and the settlement would gain a good out of nothing.
  const stock = source.stock.slice();
  stock[load.good] = stock[load.good]! - CARRY_PER_TRIP;
  writeBuilding(state, w, sourceIndex, { ...source, stock });
  // The destination, aimed at HERE — this is the moment the shed stops being the target.
  const delivery = currentBuildings(state, w)[load.deliveryIndex];
  writeFamily(state, w, index, {
    ...family,
    targetId: delivery?.id ?? family.targetId,
    carrying: load.good,
    workPhase: WorkPhase.ToStore,
    workTicks: family.travelTicks,
    stall: Stall.None,
  });
}

/** At the store. Hand the load over, or keep it and stall. */
export function finishDeposit(state: GameState, w: Writer, index: number, family: Family): void {
  const restart = (): void => {
    writeFamily(state, w, index, {
      ...family,
      carrying: CARRYING_NONE,
      workPhase: WorkPhase.Idle,
      workTicks: 0,
      stall: Stall.None,
    });
  };

  // A Forester carries nothing, and neither does a farmer coming back from sowing. The walk home is the
  // whole of the return.
  if (family.carrying === CARRYING_NONE) {
    restart();
    return;
  }

  const buildings = currentBuildings(state, w);
  const from = family.job;
  let targetIndex = -1;
  for (let k = 0; k < buildings.length; k++) {
    if (buildings[k]!.id === family.targetId) targetIndex = k;
  }
  const target = targetIndex >= 0 ? buildings[targetIndex]! : undefined;
  const amount = carryAmount(from);
  if (!target || acceptableAmount(target, family.carrying, from) < amount) {
    // Filled up, or demolished, while this family was walking. It keeps the load — dropping it would
    // make a full warehouse silently eat the settlement's output.
    stall(state, w, index, family, Stall.StoreFull);
    return;
  }
  const stock = target.stock.slice();
  stock[family.carrying] = stock[family.carrying]! + amount;
  writeBuilding(state, w, targetIndex, { ...target, stock });
  restart();
}
