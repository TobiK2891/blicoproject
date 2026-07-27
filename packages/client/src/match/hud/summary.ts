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
  type Building,
  type GameState,
  type Settlement,
} from "@blico/shared";
import type { BuildOption, BuildingPanelView, SettlementView } from "./model";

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
    if (family.phase === BuildPhase.Idle && family.siteId === 0) idle++;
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
 * 0..1 of the way through construction, or 1 for a finished building.
 *
 * Normalised against `BUILD_TICKS`, which is the same for every kind: what differs between a hut and
 * a warehouse is how many LOADS it takes, not how long the raising itself is.
 */
function progressFraction(building: Building): number {
  if (building.built === 1) return 1;
  return BUILD_TICKS > 0 ? Math.min(1, building.progress / BUILD_TICKS) : 0;
}
