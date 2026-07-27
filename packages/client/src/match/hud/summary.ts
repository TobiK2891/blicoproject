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
  treesLeft,
  JobKind,
  JOB_KEYS,
  STALL_KEYS,
  ZONE_KEYS,
  type Building,
  type GameState,
  type Settlement,
  type SimRuntime,
} from "@blico/shared";
import type {
  BuildOption,
  BuildingPanelView,
  FamilyRowView,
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

export function summariseBuilding(state: GameState, id: number): BuildingPanelView | null {
  const building = state.buildings.find((entry) => entry.id === id);
  if (!building) return null;
  let residents = 0;
  for (const family of state.families) if (family.homeId === id) residents++;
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
    canDemolish: !isCore(building.kind),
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
  for (const zone of state.zones) {
    if (zone.settlementId !== settlement.id) continue;
    let workers = 0;
    for (const family of state.families) if (family.zoneId === zone.id) workers++;
    rows.push({
      id: zone.id,
      kind: zone.kind,
      key: ZONE_KEYS[zone.kind]!,
      cells: zone.cells.length,
      count: zone.count,
      treesLeft: fellsTrees(zone.kind)
        ? treesLeft(runtime.ctx, runtime.trees, zone.cells, zone.count)
        : null,
      workers,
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
      homeKey: home ? BUILDING_KEYS[home.kind]! : null,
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
