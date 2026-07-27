/**
 * The walked route between two fixed points, re-derived here and cached against those points.
 *
 * ## Why the client may run its own A* (ADR 0027)
 *
 * The simulation stores a DURATION, not a polyline: both endpoints of a leg are fixed for the whole cycle,
 * so `findPath` re-run later gives the same answer, and `jobs/assign.ts` keeps two integers instead of a
 * path. This is the other half of that trade — the shape of the walk, which only the picture needs.
 *
 * Nothing here is checksummed, so a peer that re-derived a marginally different line would draw a figure
 * walking a marginally different route and nothing would desync. That is the right failure mode, and it is
 * what makes a full A* acceptable on this side of the boundary.
 *
 * A straight line would have been cheaper and is wrong: a zone is up to 250 m out and may be round the far
 * side of a lake, so the figure would walk across water.
 */

import {
  findPath,
  pathBudgetFor,
  snapToWalkable,
  type PathPoint,
  type SimRuntime,
} from "@blico/shared";

/** A point on the ground. Everything in this layer is a position without a height. */
export interface Spot {
  x: number;
  z: number;
}

/** Rings searched when an endpoint is not itself on walkable ground — `assign.ts` uses the same. */
const SNAP_RINGS = 6;

export interface Route {
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  /** Waypoints INCLUDING the origin, so a length walk needs no special first step. */
  points: PathPoint[];
  /** Cumulative distance to each point; the last entry is the whole length. */
  along: number[];
}

export class RouteCache {
  private readonly routes = new Map<string, Route>();

  /** Forget everything. After a resync the endpoints may all be different. */
  clear(): void {
    this.routes.clear();
  }

  /**
   * The route between two points, keyed by the caller.
   *
   * Keyed per family and direction, so a settlement holds at most two entries per family and a job change
   * replaces rather than accumulates. The A* runs once per leg per family — not per frame, and not per tick
   * — which is what makes re-deriving affordable at all. A moved endpoint is a cache miss by construction,
   * because the points themselves are what the entry is compared against.
   */
  between(runtime: SimRuntime, key: string, from: Spot, to: Spot): Route {
    const cached = this.routes.get(key);
    if (
      cached &&
      cached.fromX === from.x &&
      cached.fromZ === from.z &&
      cached.toX === to.x &&
      cached.toZ === to.z
    ) {
      return cached;
    }

    const route: Route = {
      fromX: from.x,
      fromZ: from.z,
      toX: to.x,
      toZ: to.z,
      points: [{ x: from.x, z: from.z }],
      along: [0],
    };
    const grid = runtime.terrain.pathGrid;
    const startNode = snapToWalkable(grid, from.x, from.z, SNAP_RINGS);
    const goalNode = snapToWalkable(grid, to.x, to.z, SNAP_RINGS);
    if (startNode >= 0 && goalNode >= 0) {
      const nav = { size: runtime.ctx.size, walkable: runtime.terrain.walkable };
      const result = findPath(grid, nav, runtime.scratch, startNode, goalNode, from.x, from.z, {
        budget: pathBudgetFor(grid),
        exactGoal: { x: to.x, z: to.z },
      });
      if (result) for (const point of result.points) route.points.push(point);
    }
    // No route, or none found: the straight line, so a figure still moves rather than standing on its
    // doorstep for ninety seconds. Purely cosmetic — the simulation's timer is unaffected either way.
    if (route.points.length === 1) route.points.push({ x: to.x, z: to.z });

    for (let k = 1; k < route.points.length; k++) {
      const a = route.points[k - 1]!;
      const b = route.points[k]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      route.along.push(route.along[k - 1]! + Math.sqrt(dx * dx + dz * dz));
    }
    this.routes.set(key, route);
    return route;
  }
}

/**
 * How far through a phase, from its total and the ticks it has left.
 *
 * Every timer in the simulation counts DOWN, so the fraction elapsed is what is gone rather than what
 * remains. Clamped at both ends because a phase that has just been entered carries a zero timer for one tick
 * before the simulation gives it its duration.
 *
 * The total must be THIS leg's own duration. Reading another phase's is what pinned a builder at its
 * destination for every leg and made the whole haul look like teleporting (ADR 0027).
 */
export function phaseProgress(total: number, left: number): number {
  if (total <= 0) return 1;
  const done = total - left;
  return done <= 0 ? 0 : done >= total ? 1 : done / total;
}

/** A point `t` of the way along a route, with the heading of the segment it lands on. */
export function pointAlong(route: Route, t: number): { x: number; z: number; yaw: number } {
  const last = route.points.length - 1;
  const total = route.along[last]!;
  if (total <= 0) {
    const only = route.points[0]!;
    return { x: only.x, z: only.z, yaw: 0 };
  }
  const wanted = total * t;
  let k = 1;
  while (k < last && route.along[k]! < wanted) k++;
  const a = route.points[k - 1]!;
  const b = route.points[k]!;
  const span = route.along[k]! - route.along[k - 1]!;
  const local = span > 0 ? (wanted - route.along[k - 1]!) / span : 0;
  return {
    x: a.x + (b.x - a.x) * local,
    z: a.z + (b.z - a.z) * local,
    // Trigonometry is fine here: invariant 4 restricts SIMULATION maths, and a facing is not state.
    yaw: Math.atan2(b.x - a.x, b.z - a.z),
  };
}
