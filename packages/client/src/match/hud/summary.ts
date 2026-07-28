import {
  BUILDING_KEYS,
  BUILD_TICKS,
  CAPACITY,
  COST_WOOD,
  HOUSING,
  PLACEABLE_KINDS,
  BuildPhase,
  BuildingKind,
  affordProblem,
  isCore,
  upgradeProblem,
  fellsTrees,
  acceptableAmount,
  buildingById,
  cropTally,
  growsCrop,
  JOB_PRODUCES,
  NO_STORE,
  plantsTrees,
  plantedOn,
  kindCrowding,
  NO_FAMILY,
  treesLeft,
  familyProblem,
  settlersProblem,
  explorerProblem,
  hungryCount,
  isHungry,
  JobKind,
  JOB_KEYS,
  STALL_KEYS,
  ZONE_KEYS,
  type Building,
  type Family,
  type GameState,
  type Settlement,
  type SimRuntime,
} from "@blico/shared";
import type {
  BuildOption,
  BuildingPanelView,
  FamilyRowView,
  ResidentRowView,
  SettlementView,
  ZoneRowView,
} from "./model";

/**
 * Turning simulation state into what the HUD shows.
 *
 * Kept apart from both the components and the canvas, for the reason the rest of this directory is
 * split up: the components should read fields, not compute over `GameState`, and the canvas should
 * own the lifecycle rather than the arithmetic. Everything here is a pure function of the state, so
 * it can be called from the tick pump without caring when it runs.
 *
 * Every "why is this disabled" answer comes from the simulation's own predicates — `affordProblem`
 * and `upgradeProblem` — so the HUD cannot offer something that would then be refused.
 */

/** The first settlement a player owns, which is the one the panels talk about. */
export function focusSettlement(state: GameState, slot: number): Settlement | null {
  for (const settlement of state.settlements) if (settlement.owner === slot) return settlement;
  return null;
}

export function summariseSettlement(state: GameState, settlement: Settlement): SettlementView {
  const player = state.players.find((entry) => entry.slot === settlement.owner);
  const stock = [0, 0, 0, 0];
  let held = 0;
  let capacity = 0;
  let housing = 0;
  let sites = 0;
  let core: Building | null = null;

  for (const building of state.buildings) {
    if (building.settlementId !== settlement.id) continue;
    if (building.id === settlement.coreId) core = building;
    if (building.built !== 1) {
      sites++;
      continue;
    }
    capacity += CAPACITY[building.kind];
    housing += HOUSING[building.kind];
    for (let good = 0; good < stock.length; good++) {
      const amount = building.stock[good] ?? 0;
      stock[good]! += amount;
      held += amount;
    }
  }

  let families = 0;
  let idle = 0;
  for (const family of state.families) {
    if (family.settlementId !== settlement.id) continue;
    families++;
    // Idle means idle on BOTH counts. A family with a job is not free to be given a building site even
    // while it happens to be standing still between cycles, and the simulation's own
    // `idleFamilyIndex` agrees — a count that disagreed with it would offer a build the placement
    // would then refuse for "no idle family".
    if (family.phase === BuildPhase.Idle && family.siteId === 0 && family.job === JobKind.None) {
      idle++;
    }
  }

  return {
    id: settlement.id,
    upgraded: core?.kind === BuildingKind.Centre,
    stock,
    held,
    capacity,
    families,
    housing,
    idle,
    sites,
    upgradeProblem: upgradeProblem(state, settlement),
    // Every "why is this disabled" answer comes from the simulation's own predicate, so a button cannot
    // offer something the command would refuse — the arrangement `affordProblem` already has.
    familyProblem: familyProblem(state, settlement),
    settlersProblem: player ? settlersProblem(state, player, settlement) : "no-such-unit",
    explorerProblem: explorerProblem(state, settlement),
    hungry: hungryCount(state, settlement.id),
  };
}

/** The build menu's entries, in the order the table declares them. */
export function buildOptions(state: GameState, settlement: Settlement): BuildOption[] {
  return PLACEABLE_KINDS.map((kind) => ({
    kind,
    key: BUILDING_KEYS[kind]!,
    cost: COST_WOOD[kind],
    problem: affordProblem(state, settlement, kind),
  }));
}

/**
 * The selected building.
 *
 * `slot` is the LOCAL player, and it gates the resident rows. Every building in the match is pickable —
 * `input.ts` builds its targets from all of them — so without the filter, clicking an opponent's Camp would
 * publish its families' jobs, stalls, hunger and chosen stores, with arming buttons attached to them. The
 * stock and the progress were already visible that way, which is a pre-existing leak this narrows rather
 * than widens (invariant 12).
 */
export function summariseBuilding(
  state: GameState,
  id: number,
  slot: number,
): BuildingPanelView | null {
  const building = state.buildings.find((entry) => entry.id === id);
  if (!building) return null;
  let residents = 0;
  const residentRows: ResidentRowView[] = [];
  for (const family of state.families) {
    if (family.homeId !== id) continue;
    residents++;
    if (building.owner !== slot) continue;
    residentRows.push(residentRow(state, family));
  }
  return {
    id: building.id,
    key: BUILDING_KEYS[building.kind]!,
    built: building.built === 1,
    owed: building.owed,
    // Normalised here rather than in the component, so the panel never has to know how long a build
    // takes. `BUILD_TICKS` is a simulation constant and the HUD has no business reading it.
    progress: progressFraction(building),
    stock: building.stock.slice(),
    capacity: CAPACITY[building.kind],
    housing: HOUSING[building.kind],
    residents,
    residentRows,
    canDemolish: !isCore(building.kind),
  };
}

/**
 * One resident's row.
 *
 * `storeHasRoom` is the mitigation for this feature's one real risk. A chosen store that fills up is bypassed
 * rather than stalling the worker, so without a signal the row would keep naming a warehouse the wood is no
 * longer going to — a rule the player cannot see, which is the one thing `jobs/types.ts` says a stall reason
 * must never become.
 */
function residentRow(state: GameState, family: Family): ResidentRowView {
  const store =
    family.sourceId === NO_STORE ? null : buildingById(state.buildings, family.sourceId);
  const good = JOB_PRODUCES[family.job];
  const chosen = good !== null && store ? store : null;
  return {
    id: family.id,
    job: family.job,
    jobKey: JOB_KEYS[family.job]!,
    building: family.siteId !== 0,
    stallKey: STALL_KEYS[family.stall]!,
    hungry: isHungry(family, state.grownTicks),
    storeKey: chosen ? BUILDING_KEYS[chosen.kind]! : null,
    storeHasRoom: chosen === null || acceptableAmount(chosen, good!, family.job) > 0,
    // Only a job with an output can be told where to put it. A Forester walks home empty-handed by design,
    // and a Transporter's and a Baker's destinations are the rule that gives those jobs their reason to
    // exist (invariant 14) rather than a choice.
    canStore: good !== null && family.job !== JobKind.Transporter && family.job !== JobKind.Baker,
  };
}

/**
 * The settlement's zones, in id order.
 *
 * `treesLeft` is only asked of a felling zone, because it is the only kind whose work runs out — and
 * asking it derives that zone's chunks, which is why it is not computed for kinds that would never
 * show the number.
 */
export function zoneRows(
  state: GameState,
  settlement: Settlement,
  runtime: SimRuntime,
): ZoneRowView[] {
  const rows: ZoneRowView[] = [];
  const planted = new Set(state.planted);
  const felled = new Set(state.felled);
  for (const zone of state.zones) {
    if (zone.settlementId !== settlement.id) continue;
    // Two different questions, and which one the row answers depends on whether the kind is capped.
    //
    // Uncapped: the families on THIS zone, which is all the row is about. Capped: the settlement's whole
    // holding of the kind, because that is the number the validator refuses on (`kindCrowding`) — a row
    // reading "1 of 1" beside a zone that will still accept a fisher, because the pool has room, is the
    // panel and the simulation disagreeing in the one place the player looks for the rule.
    const pooled = kindCrowding(state, settlement.id, zone.kind, NO_FAMILY);
    let workers = pooled.cap === Infinity ? 0 : pooled.workers;
    if (pooled.cap === Infinity) {
      for (const family of state.families) if (family.zoneId === zone.id) workers++;
    }
    const cap = pooled.cap;
    rows.push({
      id: zone.id,
      kind: zone.kind,
      key: ZONE_KEYS[zone.kind]!,
      cells: zone.cells.length,
      // Trees in the ground, for a nursery. Derived from the world's planted set rather than from a
      // counter on the zone, which is the change that let a plantation outlive its zone.
      count: plantsTrees(zone.kind) ? plantedOn(planted, zone.cells).length : 0,
      treesLeft: fellsTrees(zone.kind)
        ? treesLeft(runtime.ctx, runtime.trees, zone.cells, felled, planted)
        : null,
      workers,
      // `Infinity` does not survive `JSON.stringify` — which the sync uses as its change fingerprint — so
      // an uncapped zone reports -1 and the panel reads that as "no limit".
      workerCap: cap === Infinity ? -1 : cap,
      // The crop, for a field only, and as a TALLY over its parcels rather than one stage. A field runs
      // several strips on their own clocks, so "sown" was never going to be a property of the whole thing
      // again — and the tally is what a player acts on: bare strips want a farmer, ripe ones are about to
      // pay. `null` for every other kind, so the panel says nothing where there is nothing to say.
      crop: growsCrop(zone.kind) ? cropTally(zone, state.grownTicks) : null,
    });
  }
  return rows;
}

/**
 * One row per family: what it is doing, and why it is not.
 *
 * `problem` comes from the simulation's own `jobProblem`, so a row cannot offer a job that would then
 * be refused — the same arrangement `affordProblem` has with the build menu.
 */
export function familyRows(state: GameState, settlement: Settlement): FamilyRowView[] {
  const rows: FamilyRowView[] = [];
  for (const family of state.families) {
    if (family.settlementId !== settlement.id) continue;
    const home = state.buildings.find((b) => b.id === family.homeId);
    rows.push({
      id: family.id,
      job: family.job,
      jobKey: JOB_KEYS[family.job]!,
      zoneId: family.zoneId,
      building: family.siteId !== 0,
      stallKey: STALL_KEYS[family.stall]!,
      homeId: family.homeId,
      homeKey: home ? BUILDING_KEYS[home.kind]! : null,
      hungry: isHungry(family, state.grownTicks),
    });
  }
  return rows;
}

/**
 * 0..1 of the way through construction, or 1 for a finished building.
 *
 * Normalised against `BUILD_TICKS`, which is the same for every kind: what differs between a hut and
 * a warehouse is how many LOADS it takes, not how long the raising itself is.
 */
function progressFraction(building: Building): number {
  if (building.built === 1) return 1;
  return BUILD_TICKS > 0 ? Math.min(1, building.progress / BUILD_TICKS) : 0;
}
