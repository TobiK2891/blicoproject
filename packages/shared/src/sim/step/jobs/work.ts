/**
 * What happens when the work is finished, and when the load is handed over.
 *
 * The two moments a cycle changes the world. Everything between them is a timer.
 */

import { CARRY_PER_TRIP } from "../../config";
import { JOB_PRODUCES, JobKind, type GoodId } from "../../econ/goods";
import { acceptableAmount } from "../../econ/stock";
import { CARRYING_NONE, WorkPhase } from "../../jobs/types";
import { buildingById, zoneById } from "../../jobs/assign";
import { fellsTrees, FieldStage, growsCrop, plantsTrees, ZONE_JOB } from "../../zones/types";
import { felledSetFor, fellTree, nextFelling, treeKey } from "../../zones/trees";
import { plantCell, plantedSetFor, unplantCell } from "../../zones/planting";
import type { SimRuntime } from "../../runtime";
import type { Family, GameState } from "../../types";
import type { SimEvent } from "../step";
import { reap, sow } from "../fields";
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
    const planted = plantedSetFor(state, runtime);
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
      state.planted = unplantCell(state.planted, taken.plantedCell);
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
    state.planted = plantCell(state.planted, family.workCell);
  } else if (growsCrop(zone.kind)) {
    // The two-stage field. A trip to bare earth SOWS and brings nothing home; a trip to a ripe field
    // reaps and carries the grain. `advanceFields` does the waiting in between, so the farmer is never
    // the thing holding a clock.
    if (zone.stage === FieldStage.Ripe) {
      writeZone(state, w, zone.id, reap);
    } else {
      writeZone(state, w, zone.id, sow);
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
