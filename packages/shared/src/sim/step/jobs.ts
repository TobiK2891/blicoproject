/**
 * One tick of work: families walk out, gather, walk back and put a good down.
 *
 * ## No pathfinding, and no allocation when nothing changes
 *
 * Every family here is a record with a phase and a timer. The walk durations were worked out once at
 * assignment (`jobs/assign.ts`), so a tick with two hundred working families runs two hundred integer
 * decrements. `families`, `buildings` and `zones` are cloned lazily on the first real write, so a
 * settlement whose families are all mid-walk costs one array scan and nothing else.
 *
 * ## A cycle is re-validated once, at its start
 *
 * The zone can be erased, the store can fill, the wood can run out — all while a family is walking. It
 * would be wrong to re-check every tick (that is a per-tick scan of every zone's cells for no benefit)
 * and wrong never to re-check (a family would deliver into a demolished shed). So the checks run when a
 * cycle BEGINS, which is every ~90 seconds per family, and a mid-cycle failure is caught at the one
 * point it matters: the deposit.
 *
 * ## A carried good is never destroyed
 *
 * If the store is full when a family arrives, it keeps what it is holding and stalls. When room appears
 * it walks to whichever store now has it, rather than starting a fresh cycle. Dropping the load would
 * be simpler and would make a full warehouse silently eat the settlement's output.
 */

import { CARRY_PER_TRIP, TRANSFER_TICKS, WORK_TICKS } from "../config";
import { Good, JOB_PRODUCES, JobKind, type GoodId } from "../econ/goods";
import { acceptableAmount } from "../econ/stock";
import { CARRYING_NONE, Stall, WorkPhase, type StallId } from "../jobs/types";
import {
  buildingById,
  deliveryForTransport,
  pickWorkCell,
  storeForJob,
  zoneById,
} from "../jobs/assign";
import { fellsTrees, plantsTrees, ZONE_JOB } from "../zones/types";
import { treesLeft } from "../zones/trees";
import { zoneCellWorld } from "../zones/grid";
import type { SimRuntime } from "../runtime";
import type { Building, Family, GameState, Zone } from "../types";
import type { SimEvent } from "./step";

/** Goods a transporter will move, in the order it prefers them. Food first — that is the point. */
const TRANSPORTABLE: readonly GoodId[] = [Good.Food, Good.Grain, Good.Wool, Good.Wood];

interface Writer {
  families: Family[] | null;
  buildings: Building[] | null;
  zones: Zone[] | null;
}

export function advanceJobs(state: GameState, runtime: SimRuntime, events?: SimEvent[]): void {
  if (state.families.length === 0) return;

  const w: Writer = { families: null, buildings: null, zones: null };

  for (let index = 0; index < state.families.length; index++) {
    const family = (w.families ?? state.families)[index]!;
    // Building takes precedence and has its own machine. A family cannot hold both.
    if (family.job === JobKind.None || family.siteId !== 0) continue;

    if (family.workPhase === WorkPhase.Idle) {
      tryBegin(state, runtime, w, index, family);
      continue;
    }

    const remaining = family.workTicks - 1;
    if (remaining > 0) {
      writeFamily(state, w, index, { ...family, workTicks: remaining });
      continue;
    }
    advancePhase(state, runtime, w, index, family, events);
  }

  if (w.families) state.families = w.families;
  if (w.buildings) state.buildings = w.buildings;
  if (w.zones) state.zones = w.zones;
}

function writeFamily(state: GameState, w: Writer, index: number, next: Family): void {
  w.families ??= state.families.slice();
  w.families[index] = next;
}

function writeBuilding(state: GameState, w: Writer, index: number, next: Building): void {
  w.buildings ??= state.buildings.slice();
  w.buildings[index] = next;
}

function writeZone(state: GameState, w: Writer, id: number, change: (zone: Zone) => Zone): void {
  const source = w.zones ?? state.zones;
  for (let index = 0; index < source.length; index++) {
    if (source[index]!.id !== id) continue;
    w.zones ??= state.zones.slice();
    w.zones[index] = change(w.zones[index]!);
    return;
  }
}

/** Park a family with a reason, keeping whatever it is carrying. */
function stall(state: GameState, w: Writer, index: number, family: Family, reason: StallId): void {
  if (family.workPhase === WorkPhase.Idle && family.stall === reason) return;
  writeFamily(state, w, index, {
    ...family,
    workPhase: WorkPhase.Idle,
    workTicks: 0,
    stall: reason,
  });
}

/**
 * Try to start, or restart, a cycle.
 *
 * Runs every tick for an idle family, which is what makes a stall clear itself the moment the player
 * fixes the cause — brushing a zone back or building a store resumes work without another command.
 */
function tryBegin(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
): void {
  const buildings = w.buildings ?? state.buildings;

  // Holding something already: the last cycle could not deliver. Find anywhere that will take it and
  // walk there, rather than starting again and carrying two of something.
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

  const zone = zoneById(w.zones ?? state.zones, family.zoneId);
  if (!zone || zone.cells.length === 0) {
    stall(state, w, index, family, Stall.NoZone);
    return;
  }
  // Felling needs something left to fell. Checked here rather than at the end of the work phase so a
  // player is told the wood is gone instead of watching a lumberjack walk out and come back empty.
  if (fellsTrees(zone.kind) && treesLeft(runtime.ctx, runtime.trees, zone.cells, zone.count) <= 0) {
    stall(state, w, index, family, Stall.NoTrees);
    return;
  }

  // Somewhere for the result to go, before the walk rather than after it. A Forester makes nothing, so
  // it needs no store and walks home instead.
  let targetId = family.targetId;
  if (JOB_PRODUCES[family.job] !== null) {
    const store = storeForJob(
      state,
      family.settlementId,
      family.job,
      cellX(runtime, family.workCell),
      cellZ(runtime, family.workCell),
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

  // The zone may have shrunk under the cell this family was given.
  let workCell = family.workCell;
  if (!zone.cells.includes(workCell)) {
    const store = buildingById(buildings, targetId);
    workCell = pickWorkCell(runtime.ctx, zone, store?.x ?? 0, store?.z ?? 0);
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

/** A transporter's cycle starts by walking to the shed it has been told to empty. */
function beginTransport(state: GameState, w: Writer, index: number, family: Family): void {
  const buildings = w.buildings ?? state.buildings;
  const source = buildingById(buildings, family.targetId);
  if (!source || source.built !== 1) {
    stall(state, w, index, family, Stall.NoSource);
    return;
  }
  // Refuse to set out for nothing: if the shed holds nothing the settlement could use, say so rather
  // than have the figure walk a pointless round trip every ninety seconds.
  if (pickTransportGood(state, family, source) === null) {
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

/** The good a transporter should lift out of `source`, or null. */
function pickTransportGood(state: GameState, family: Family, source: Building): GoodId | null {
  for (const good of TRANSPORTABLE) {
    if (source.stock[good]! <= 0) continue;
    if (deliveryForTransport(state, family.settlementId, good, source.x, source.z) < 0) continue;
    return good;
  }
  return null;
}

/**
 * Anywhere in the settlement that would accept `good` from this family's job right now.
 *
 * Measured from where the family is STANDING, which after a failed delivery is the store that turned
 * it away — so it walks to the next-nearest rather than back across the settlement.
 */
function redeliver(
  state: GameState,
  w: Writer,
  family: Family,
  good: GoodId,
  refX: number,
  refZ: number,
): number {
  const buildings = w.buildings ?? state.buildings;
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
 * The store it tried to deliver to, if that still exists; otherwise the cell it worked. Both are
 * positions already in the state, so two peers agree without anything extra being stored.
 */
function standingAt(
  state: GameState,
  w: Writer,
  runtime: SimRuntime,
  family: Family,
): { x: number; z: number } {
  const target = buildingById(w.buildings ?? state.buildings, family.targetId);
  if (target) return { x: target.x, z: target.z };
  return { x: cellX(runtime, family.workCell), z: cellZ(runtime, family.workCell) };
}

// `workCell` is a ZONE cell (8 m), not a nav cell. Reading it on the nav grid would put every worker at
// a quarter of its true distance from the store — which is a wrong travel time, not a crash, so nothing
// would report it.
function cellX(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).x;
}

function cellZ(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).z;
}

/** A phase's timer ran out. Move to the next one and act on the transition. */
function advancePhase(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
  events?: SimEvent[],
): void {
  switch (family.workPhase) {
    case WorkPhase.ToWork:
      writeFamily(state, w, index, {
        ...family,
        workPhase: WorkPhase.Working,
        workTicks: family.job === JobKind.Transporter ? TRANSFER_TICKS : WORK_TICKS,
      });
      return;

    case WorkPhase.Working:
      finishWork(state, runtime, w, index, family, events);
      return;

    case WorkPhase.ToStore:
      writeFamily(state, w, index, {
        ...family,
        workPhase: WorkPhase.Depositing,
        workTicks: TRANSFER_TICKS,
      });
      return;

    case WorkPhase.Depositing:
      finishDeposit(state, w, index, family);
      return;

    default:
      return;
  }
}

/** The work is done. Produce something, or fell or plant a tree, then head back. */
function finishWork(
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
    const buildings = w.buildings ?? state.buildings;
    let sourceIndex = -1;
    for (let k = 0; k < buildings.length; k++) {
      if (buildings[k]!.id === family.targetId) sourceIndex = k;
    }
    const source = sourceIndex >= 0 ? buildings[sourceIndex]! : undefined;
    if (!source) {
      stall(state, w, index, family, Stall.NoSource);
      return;
    }
    const good = pickTransportGood(state, family, source);
    if (good === null) {
      stall(state, w, index, family, Stall.NoGoods);
      return;
    }
    // Taken out of the shed NOW, not on arrival. Otherwise two transporters could both count the same
    // sack, and the settlement would gain a good out of nothing.
    const stock = source.stock.slice();
    stock[good] = stock[good]! - CARRY_PER_TRIP;
    writeBuilding(state, w, sourceIndex, { ...source, stock });
    toStore(good);
    return;
  }

  const zone = zoneById(w.zones ?? state.zones, family.zoneId);
  if (!zone) {
    stall(state, w, index, family, Stall.NoZone);
    return;
  }

  if (fellsTrees(zone.kind)) {
    if (treesLeft(runtime.ctx, runtime.trees, zone.cells, zone.count) <= 0) {
      stall(state, w, index, family, Stall.NoTrees);
      return;
    }
    writeZone(state, w, zone.id, (z) => ({ ...z, count: z.count + 1 }));
    events?.push({ type: "treeFelled", tick: state.tick, owner: family.owner, zoneId: zone.id });
  } else if (plantsTrees(zone.kind)) {
    writeZone(state, w, zone.id, (z) => ({ ...z, count: z.count + 1 }));
  }

  // The zone's own job decides the good, not the family's — they agree by construction, and reading it
  // from the zone is what makes a mismatched pair impossible rather than merely unlikely.
  {
    // Read off the ZONE rather than the family: the two agree by construction, and taking it from the
    // zone is what makes a mismatched pair impossible rather than merely unlikely. A Forester's job
    // produces nothing, which is the empty-handed walk home.
    const produced = JOB_PRODUCES[ZONE_JOB[zone.kind]];
    toStore(produced === null ? CARRYING_NONE : produced);
  }
}

/** At the store. Hand the load over, or keep it and stall. */
function finishDeposit(state: GameState, w: Writer, index: number, family: Family): void {
  const restart = (): void => {
    writeFamily(state, w, index, {
      ...family,
      carrying: CARRYING_NONE,
      workPhase: WorkPhase.Idle,
      workTicks: 0,
      stall: Stall.None,
    });
  };

  // A Forester carries nothing; its walk home is the whole of its return.
  if (family.carrying === CARRYING_NONE) {
    restart();
    return;
  }

  const buildings = w.buildings ?? state.buildings;
  const from = family.job;
  let targetIndex = -1;
  for (let k = 0; k < buildings.length; k++) {
    if (buildings[k]!.id === family.targetId) targetIndex = k;
  }
  const target = targetIndex >= 0 ? buildings[targetIndex]! : undefined;
  if (!target || acceptableAmount(target, family.carrying, from) <= 0) {
    // Filled up, or demolished, while this family was walking. It keeps the load.
    stall(state, w, index, family, Stall.StoreFull);
    return;
  }
  const stock = target.stock.slice();
  stock[family.carrying] = stock[family.carrying]! + CARRY_PER_TRIP;
  writeBuilding(state, w, targetIndex, { ...target, stock });
  restart();
}
