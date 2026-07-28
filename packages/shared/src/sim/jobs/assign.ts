/**
 * Giving a family a job: where it will work, where the result goes, and how long the walk takes.
 *
 * ## The only pathfinding this phase adds
 *
 * One `findPath` per `setJob`, charged against the same per-tick expansion budget as a move order. Its
 * result is not a route — the route is a rendering concern the client re-derives — but a DURATION,
 * which is the only thing the simulation needs. Storing two integers instead of a polyline is what
 * lets a settlement run twenty families for nothing per tick.
 *
 * Unlike `Unit.path`, this is genuinely stable: both endpoints are fixed, so the same query re-run
 * later gives the same answer. That is why it can be memoised at all, and it is the same argument
 * `types.ts` makes for why a unit's path is the exception that must be stored.
 *
 * ## Straight-line would not do here, though it does for construction
 *
 * `step/construction.ts` takes its leg times from the straight-line distance and says why: a store and
 * a site are both inside the settlement's levelled pad, metres apart on flat ground, so the walked
 * route is the straight line. A zone is up to 250 m away and may be round the far side of a lake,
 * where the two differ by a factor of two. Same reasoning, different answer.
 */

import { PATH_MIN_QUERY_CHARGE, SETTLER_SPEED } from "../config";
import { acceptableAmount } from "../econ/stock";
import { JOB_PRODUCES, JobKind, type JobId } from "../econ/goods";
import { distributesFood, isCore } from "../econ/buildings";
import { findPath, pathBudgetFor } from "../path/astar";
import { snapToWalkable } from "../path/grid";
import type { SimRuntime } from "../runtime";
import type { Building, GameState, Zone } from "../types";
import type { SimContext } from "../context";
import { zoneCellSize, zoneSize } from "../zones/grid";
import { parcelCount } from "../zones/parcels";
import { growsCrop, workerCapOf, type ZoneKindId } from "../zones/types";

/** Rings of neighbouring nodes to search when a point is not itself on walkable ground. */
const SNAP_RINGS = 6;

/**
 * Ticks to walk a route, or -1 if there is no route and no budget was left to look for one.
 *
 * Returns the STRAIGHT-LINE time when the search is refused for budget, rather than failing the
 * command: a job assignment that fails because somebody else moved forty units in the same tick would
 * be baffling, and a slightly wrong duration is a far smaller lie than a refusal.
 */
export function legTicksBetween(
  runtime: SimRuntime,
  budget: { expansions: number },
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  tickRate: number,
): number {
  const straight = straightTicks(fromX, fromZ, toX, toZ, tickRate);
  const grid = runtime.terrain.pathGrid;
  if (budget.expansions < PATH_MIN_QUERY_CHARGE) return straight;

  const startNode = snapToWalkable(grid, fromX, fromZ, SNAP_RINGS);
  const goalNode = snapToWalkable(grid, toX, toZ, SNAP_RINGS);
  if (startNode < 0 || goalNode < 0) return straight;

  const nav = { size: runtime.ctx.size, walkable: runtime.terrain.walkable };
  const queryBudget = Math.min(pathBudgetFor(grid), budget.expansions);
  const result = findPath(grid, nav, runtime.scratch, startNode, goalNode, fromX, fromZ, {
    budget: queryBudget,
  });
  budget.expansions -= Math.max(result?.expansions ?? 0, PATH_MIN_QUERY_CHARGE);
  if (!result || result.points.length === 0) return straight;

  // Sum the walked route. Starts at the origin, because `points` holds the waypoints AHEAD.
  let metres = 0;
  let x = fromX;
  let z = fromZ;
  for (const point of result.points) {
    const dx = point.x - x;
    const dz = point.z - z;
    metres += Math.sqrt(dx * dx + dz * dz);
    x = point.x;
    z = point.z;
  }
  const ticks = Math.round((metres / SETTLER_SPEED) * tickRate);
  return ticks > 1 ? ticks : 1;
}

function straightTicks(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  tickRate: number,
): number {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const ticks = Math.round((Math.sqrt(dx * dx + dz * dz) / SETTLER_SPEED) * tickRate);
  return ticks > 1 ? ticks : 1;
}

/**
 * Ticks to step from one zone cell to another, in a straight line.
 *
 * For a walk INSIDE one zone, which is what a forester does between holes. No path query: both cells
 * belong to the same painted zone, so the ground between them passed the same validity rules and is
 * walkable — and at 8 to 30 m the straight line and the walked route are the same line. The argument
 * `step/construction.ts` makes for its own legs, applied to a shorter one.
 */
export function hopTicks(
  ctx: SimContext,
  fromCell: number,
  toCell: number,
  tickRate: number,
): number {
  const span = zoneSize(ctx);
  const step = zoneCellSize(ctx);
  const fi = fromCell % span;
  const ti = toCell % span;
  const dx = (ti - fi) * step;
  const dz = ((toCell - ti) / span - (fromCell - fi) / span) * step;
  const ticks = Math.round((Math.sqrt(dx * dx + dz * dz) / SETTLER_SPEED) * tickRate);
  return ticks > 1 ? ticks : 1;
}

/** Families already working a zone, not counting `exceptId`. */
export function workersOnZone(state: GameState, zoneId: number, exceptId: number): number {
  let count = 0;
  for (const family of state.families) {
    if (family.zoneId !== zoneId || family.id === exceptId) continue;
    if (family.job === JobKind.None) continue;
    count++;
  }
  return count;
}

/**
 * `exceptId` for "count everybody". Named rather than a bare 0 at each call site, because family ids start
 * at 1 and "exclude family 0" otherwise reads like a bug.
 */
export const NO_FAMILY = 0;

/**
 * `Family.sourceId` for "no store chosen — take the nearest that will have it".
 *
 * Zero is free by construction, because building ids start at 1. The opposite of `CARRYING_NONE`, which has
 * to be -1 precisely because `Good.Wood` is 0.
 */
export const NO_STORE = 0;

/**
 * How many families may work one KIND of ground in a settlement, and how many already do.
 *
 * ## Why the cap is pooled and not per zone
 *
 * A fishing zone is water within reach of a bank, so a lakeshore does not come out as one area — it comes
 * out as several disconnected strips, and a river as two. Per zone, three 40-cell strips supported nobody at
 * all while one 120-cell strip supported two, for the same water and the same walk. The rule is about AREA,
 * and area does not care how many strokes it took to paint.
 *
 * Pooling is never stricter than the per-zone rule was, because `floor(a + b) >= floor(a) + floor(b)`. It
 * only stops throwing the remainders away.
 *
 * Per SETTLEMENT rather than per player: the zones are the settlement's, the families live in it, and a
 * second settlement's water is a second walk. Uncapped kinds return `Infinity` and never crowd.
 */
export function kindCrowding(
  state: GameState,
  settlementId: number,
  kind: ZoneKindId,
  /** The family being assigned, excluded so re-issuing its own job is not refused by its own presence. */
  exceptId: number,
): { workers: number; cap: number } {
  let cells = 0;
  const zones = new Set<number>();
  for (const zone of state.zones) {
    if (zone.settlementId !== settlementId || zone.kind !== kind) continue;
    cells += zone.cells.length;
    zones.add(zone.id);
  }
  let workers = 0;
  for (const family of state.families) {
    if (family.id === exceptId || family.job === JobKind.None) continue;
    if (!zones.has(family.zoneId)) continue;
    workers++;
  }
  return { workers, cap: workerCapOf(kind, cells) };
}

/**
 * How many families may work this ground, and how many already do — for whichever rule applies.
 *
 * One entry point over two genuinely different rules, so the validator and the panel cannot ask different
 * questions (`commands/jobs.ts` and `hud/summary.ts` both come through here).
 *
 * - **Gathering ground pools**, per `kindCrowding` above: the cap is about AREA and area does not care how
 *   many strokes painted it, so remainders across a settlement's zones of the kind are added up.
 * - **A field does not pool, and must not.** Its cap is a count of PARCELS, and a parcel lives in exactly
 *   one zone. Pooling would let a second farmer onto a one-parcel field on the strength of a different
 *   field's spare ground — and the two would then sow the same fifty cells, which is the whole failure
 *   parcels exist to end.
 */
export function crowdingOf(
  state: GameState,
  settlementId: number,
  kind: ZoneKindId,
  zoneId: number,
  exceptId: number,
): { workers: number; cap: number } {
  if (!growsCrop(kind)) return kindCrowding(state, settlementId, kind, exceptId);
  const zone = zoneById(state.zones, zoneId);
  if (!zone) return { workers: 0, cap: 0 };
  return {
    workers: workersOnZone(state, zoneId, exceptId),
    cap: parcelCount(zone.cells.length),
  };
}

/**
 * The building a job should deliver to, as an index into `state.buildings`, or -1.
 *
 * Nearest one with room that accepts this good from this job. Nearest to the WORK, not to the home,
 * because the loaded leg is the one worth shortening — and because a settlement with two log stores
 * should see its lumberjacks split between them by geography rather than by array order.
 *
 * ## The player's choice comes first, and it is a preference
 *
 * `preferId` is `Family.sourceId` for a producing zone job: the store the player picked, or 0 for "the
 * nearest that will take it". It wins whenever it exists and has room, and otherwise the nearest scan runs
 * exactly as it always did.
 *
 * Falling through rather than stalling is deliberate. A store that fills up would otherwise stop a worker
 * over a decision made ten minutes earlier, and `Stall.StoreFull` keeps its one meaning — nowhere at all
 * will take this. A demolished store needs no cleanup pass either: it simply stops winning, and a dangling
 * id both peers hold identically cannot desync (ADR 0035).
 *
 * The parameter is REQUIRED rather than defaulted, so a future call site cannot silently drop the
 * preference and leave the feature quietly doing nothing.
 */
export function storeForJob(
  state: GameState,
  settlementId: number,
  job: JobId,
  x: number,
  z: number,
  preferId: number,
): number {
  const good = JOB_PRODUCES[job];
  if (good === null) return -1;
  if (preferId !== NO_STORE) {
    for (let index = 0; index < state.buildings.length; index++) {
      const building = state.buildings[index]!;
      if (building.id !== preferId || building.settlementId !== settlementId) continue;
      if (acceptableAmount(building, good, job) > 0) return index;
      // It exists and has no room. Fall through to the nearest that does, rather than refusing.
      break;
    }
  }
  let best = -1;
  let bestDistance = 0;
  for (let index = 0; index < state.buildings.length; index++) {
    const building = state.buildings[index]!;
    if (building.settlementId !== settlementId) continue;
    if (acceptableAmount(building, good, job) <= 0) continue;
    const dx = building.x - x;
    const dz = building.z - z;
    const distance = dx * dx + dz * dz;
    if (best >= 0 && distance >= bestDistance) continue;
    best = index;
    bestDistance = distance;
  }
  return best;
}

/**
 * Where a transporter should take a load, as an index into `state.buildings`, or -1.
 *
 * A Warehouse or the core, and nothing else — that is the entire point of the job. Food in a Collector
 * hut is not food the settlement can eat, so moving it somewhere it counts is the service being
 * performed. Nearest such store with room for this good.
 */
export function deliveryForTransport(
  state: GameState,
  settlementId: number,
  good: number,
  x: number,
  z: number,
): number {
  let best = -1;
  let bestDistance = 0;
  for (let index = 0; index < state.buildings.length; index++) {
    const building = state.buildings[index]!;
    if (building.settlementId !== settlementId) continue;
    if (!distributesFood(building.kind) && !isCore(building.kind)) continue;
    if (acceptableAmount(building, good as never, JobKind.Transporter) <= 0) continue;
    const dx = building.x - x;
    const dz = building.z - z;
    const distance = dx * dx + dz * dz;
    if (best >= 0 && distance >= bestDistance) continue;
    best = index;
    bestDistance = distance;
  }
  return best;
}

/** A building by id. */
export function buildingById(buildings: readonly Building[], id: number): Building | undefined {
  for (const building of buildings) if (building.id === id) return building;
  return undefined;
}

/** A zone by id. */
export function zoneById(zones: readonly Zone[], id: number): Zone | undefined {
  for (const zone of zones) if (zone.id === id) return zone;
  return undefined;
}
