/**
 * One tick of building: haulers walk, wood lands, sites go up.
 *
 * ## Why this costs no pathfinding
 *
 * A hauling family is a record with a phase and a timer, not a unit. Its route runs between two
 * FIXED points — the store the wood was reserved from and the site — so the travel time can be
 * worked out once from the straight-line distance and the renderer re-derives the polyline for the
 * figure to walk along. Nothing here calls `findPath`, so adding a hundred builders adds nothing to
 * the tick's path budget. That is the whole reason families are not units.
 *
 * ## The order of the two halves
 *
 * Haulers first, then progress. A load that lands this tick should let the same tick start building,
 * because the alternative is a one-tick pause between "the last log arrives" and "work begins" that
 * a player would read as a stall.
 */

import { BUILD_STATES, type BuildState } from "../econ/buildings";
import { BUILD_TICKS, HAUL_PER_TRIP, SETTLER_SPEED, TRANSFER_TICKS } from "../config";
import { BuildPhase, type Building, type Family, type GameState } from "../types";
import type { SimEvent } from "./step";

/**
 * Ticks to walk between two points at a family's pace.
 *
 * Straight-line, not the walked route. A family's figure follows a real path on screen, but the
 * simulation only needs a DURATION, and taking it from the route would mean an A* per assignment
 * whose result had to be stored and kept in step with a terrain that can change. One tick minimum,
 * so a store and a site on the same spot still take a tick per leg rather than completing instantly.
 */
function legTicks(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  tickRate: number,
): number {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const metres = Math.sqrt(dx * dx + dz * dz);
  const ticks = Math.round((metres / SETTLER_SPEED) * tickRate);
  return ticks > 1 ? ticks : 1;
}

function findBuilding(buildings: readonly Building[], id: number): Building | undefined {
  for (const building of buildings) if (building.id === id) return building;
  return undefined;
}

/**
 * Which construction state a site is showing.
 *
 * `foundation` from the moment it is placed — so a site is visible and unmistakable while its wood is
 * still being carried — then `stage1`, `stage2`, `stage3` in equal thirds of the raising, and `finished`
 * when it is actually finished. Pure, so the renderer derives it rather than the simulation storing it.
 *
 * ## Thirds, not quarters
 *
 * There are five authored states and only THREE of them belong to the raising: `foundation` is the wait for
 * wood and `finished` is the building. Dividing by four and clamping — which is what this did — produced a
 * sequence nobody would design on purpose: `stage1` held for half the build, `stage2` and `stage3` for a
 * quarter each, and `finished` for a single tick before `built` took over anyway. So a player watching a
 * hut go up saw one long step, two short ones, and a flicker.
 *
 * `BUILD_TICKS` is 1 200, which divides evenly by three, so each visible step is exactly 400 ticks.
 */
export function buildStateOf(building: Building): BuildState {
  if (building.built === 1) return "finished";
  if (building.owed > 0 || building.progress <= 0) return "foundation";
  const step = BUILD_TICKS / 3;
  // `progress - 1` so the first tick of the build lands in the first third rather than one tick before it.
  const reached = Math.floor((building.progress - 1) / step);
  const index = reached < 0 ? 1 : reached > 2 ? 3 : reached + 1;
  return BUILD_STATES[index]!;
}

/**
 * Advance every hauling family and every site.
 *
 * Mutates `state.families` and `state.buildings`, which `step` has already shallow-cloned. Elements
 * are copied on write, so an idle settlement allocates nothing.
 */
export function advanceConstruction(state: GameState, tickRate: number, events?: SimEvent[]): void {
  if (state.families.length === 0) return;

  let families: Family[] | null = null;
  let buildings: Building[] | null = null;

  const writeFamily = (index: number, next: Family): void => {
    families ??= state.families.slice();
    families[index] = next;
  };
  const writeBuilding = (id: number, change: (building: Building) => Building): void => {
    const source = buildings ?? state.buildings;
    for (let index = 0; index < source.length; index++) {
      if (source[index]!.id !== id) continue;
      buildings ??= state.buildings.slice();
      buildings[index] = change(buildings[index]!);
      return;
    }
  };

  for (let index = 0; index < state.families.length; index++) {
    const family = state.families[index]!;
    if (family.phase === BuildPhase.Idle || family.siteId === 0) continue;

    const site = findBuilding(buildings ?? state.buildings, family.siteId);
    if (!site || site.built === 1) {
      // The site finished or was removed under it. Nothing to report — completion already did.
      writeFamily(index, { ...family, siteId: 0, phase: BuildPhase.Idle, phaseTicks: 0 });
      continue;
    }
    const source = findBuilding(buildings ?? state.buildings, site.sourceId);

    // A phase with no timer yet is one that has just been entered; give it its duration.
    if (family.phaseTicks <= 0) {
      writeFamily(index, {
        ...family,
        phaseTicks: durationOf(family.phase, site, source, tickRate),
      });
      continue;
    }

    const remaining = family.phaseTicks - 1;
    if (remaining > 0) {
      writeFamily(index, { ...family, phaseTicks: remaining });
      continue;
    }

    // The phase is over. Move to the next one, and act on the transition.
    switch (family.phase) {
      case BuildPhase.ToSource:
        writeFamily(index, { ...family, phase: BuildPhase.Loading, phaseTicks: 0 });
        break;
      case BuildPhase.Loading:
        writeFamily(index, { ...family, phase: BuildPhase.ToSite, phaseTicks: 0 });
        break;
      case BuildPhase.ToSite:
        writeFamily(index, { ...family, phase: BuildPhase.Unloading, phaseTicks: 0 });
        break;
      case BuildPhase.Unloading: {
        // A load lands. `owed` is trips, and the wood was paid for at placement.
        const left = site.owed - HAUL_PER_TRIP > 0 ? site.owed - HAUL_PER_TRIP : 0;
        writeBuilding(site.id, (building) => ({ ...building, owed: left }));
        writeFamily(index, {
          ...family,
          // Everything delivered: stay and build. Otherwise go back for the next load.
          phase: left > 0 ? BuildPhase.ToSource : BuildPhase.Building,
          phaseTicks: 0,
        });
        break;
      }
      case BuildPhase.Building: {
        writeBuilding(site.id, (building) => ({ ...building, built: 1, progress: BUILD_TICKS }));
        writeFamily(index, { ...family, siteId: 0, phase: BuildPhase.Idle, phaseTicks: 0 });
        events?.push({
          type: "buildingFinished",
          tick: state.tick,
          owner: site.owner,
          buildingId: site.id,
          kind: site.kind,
        });
        break;
      }
      default:
        break;
    }
  }

  if (families) state.families = families;

  // Progress, for every site whose wood is all there and which somebody is standing at. Separate
  // from the loop above because the family drives the clock and the building holds the total — and a
  // site whose family was released mid-build must stop rather than finish itself.
  const source = buildings ?? state.buildings;
  for (let index = 0; index < source.length; index++) {
    const building = source[index]!;
    if (building.built === 1 || building.owed > 0) continue;
    let attended = false;
    for (const family of families ?? state.families) {
      if (family.siteId === building.id && family.phase === BuildPhase.Building) attended = true;
    }
    if (!attended) continue;
    buildings ??= state.buildings.slice();
    const next = building.progress + 1;
    buildings[index] = { ...building, progress: next < BUILD_TICKS ? next : BUILD_TICKS };
  }

  if (buildings) state.buildings = buildings;
}

/**
 * How long a hauling family's current phase lasts, in ticks.
 *
 * Exported so the RENDERER can drive its figure from the same number the simulation counts down. It used to
 * interpolate against `travelTicks`, which belongs to the WORK cycle and is meaningless for a builder — so
 * the fraction walked came out as 1 on every tick and the figure sat at the destination for the whole leg,
 * snapping between store and site instead of walking. Two clocks for one walk is how that happens; there is
 * now one, and it lives here.
 */
export function haulPhaseTicks(
  phase: Family["phase"],
  site: Building,
  source: Building | undefined,
  tickRate: number,
): number {
  return durationOf(phase, site, source, tickRate);
}

/** How long a phase lasts, in ticks. */
function durationOf(
  phase: Family["phase"],
  site: Building,
  source: Building | undefined,
  tickRate: number,
): number {
  switch (phase) {
    case BuildPhase.ToSource:
    case BuildPhase.ToSite:
      // Both legs are the same walk. A missing source — demolished while the site stood — collapses
      // to the minimum leg rather than stalling the family forever.
      return source ? legTicks(source.x, source.z, site.x, site.z, tickRate) : 1;
    case BuildPhase.Loading:
    case BuildPhase.Unloading:
      return TRANSFER_TICKS;
    case BuildPhase.Building:
      return BUILD_TICKS;
    default:
      return 1;
  }
}
