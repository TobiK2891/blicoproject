/**
 * Line-of-walk tests and string pulling, both against the FINE 16 m mask.
 *
 * The search runs on the coarse 32 m graph, but the polyline handed to a unit is
 * validated against real 16 m geometry. That split is what makes the coarse search
 * acceptable: the graph decides the ROUTE, the fine mask decides the LINE.
 *
 * Determinism: `+ - * /`, `Math.sqrt`, comparisons and integer arithmetic only.
 */

import { CELL_SIZE } from "../../terrain/field";
import type { PathPoint } from "../types";

/**
 * Sample spacing along a candidate line, in metres.
 *
 * Half a nav cell, so no 16 m quad can be stepped over. Sampling at exactly one cell
 * width can skip a diagonal sliver of water between two samples — which is a smaller
 * version of the same mistake the predecessor's five-probe test made.
 */
const LOS_STEP = CELL_SIZE / 2;

/**
 * How far back the string pull looks for a farther visible waypoint.
 *
 * Bounds the inner scan so smoothing stays O(n) instead of O(n²). A long path across a
 * 16 km map can be several hundred waypoints, and the pull runs inside command
 * validation — on the tick budget, not in a background job.
 */
const STRING_PULL_LOOKAHEAD = 64;

export interface FineNav {
  size: number;
  walkable: Uint8Array;
}

/**
 * Can a unit stand at this world position?
 *
 * All four vertices of the containing 16 m quad must be walkable. Not "the nearest
 * vertex": a position can sit a metre from a walkable vertex and still be inside a quad
 * that is mostly water, and a unit standing there would visibly be in the sea.
 */
export function walkableAt(nav: FineNav, x: number, z: number): boolean {
  const size = nav.size;
  const fi = x / CELL_SIZE;
  const fj = z / CELL_SIZE;
  const i = Math.floor(fi);
  const j = Math.floor(fj);
  if (i < 0 || j < 0 || i >= size - 1 || j >= size - 1) return false;
  const w = nav.walkable;
  return (
    w[j * size + i] === 1 &&
    w[j * size + i + 1] === 1 &&
    w[(j + 1) * size + i] === 1 &&
    w[(j + 1) * size + i + 1] === 1
  );
}

/**
 * Is the straight line from a to b walkable end to end?
 *
 * Both endpoints are tested too — a caller may hand in a start position that a build pad
 * has since made unwalkable.
 */
export function lineClear(
  nav: FineNav,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const length = Math.sqrt(dx * dx + dz * dz);
  if (!walkableAt(nav, ax, az) || !walkableAt(nav, bx, bz)) return false;
  if (length <= LOS_STEP) return true;

  // Integer step count, so two peers sample the identical set of points.
  const steps = Math.ceil(length / LOS_STEP);
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    if (!walkableAt(nav, ax + dx * t, az + dz * t)) return false;
  }
  return true;
}

/**
 * Greedily shorten a polyline by skipping waypoints the unit can see past.
 *
 * A raw A* result on a grid is a staircase; walking it makes a unit zigzag along cell
 * boundaries. Pulling the string straight is what turns it into a route a person would
 * take. Deterministic because the scan order is fixed and every test is `lineClear`.
 *
 * The returned array always keeps the first and last points, so the destination is never
 * lost to smoothing.
 */
export function stringPull(nav: FineNav, points: readonly PathPoint[]): PathPoint[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, z: p.z }));

  const out: PathPoint[] = [{ x: points[0]!.x, z: points[0]!.z }];
  let anchor = 0;

  while (anchor < points.length - 1) {
    const from = points[anchor]!;
    // Farthest point still in sight, scanning BACKWARD from the lookahead limit so the
    // first hit is the longest legal skip.
    const limit = Math.min(points.length - 1, anchor + STRING_PULL_LOOKAHEAD);
    let next = anchor + 1;
    for (let candidate = limit; candidate > anchor + 1; candidate--) {
      const to = points[candidate]!;
      if (lineClear(nav, from.x, from.z, to.x, to.z)) {
        next = candidate;
        break;
      }
    }
    out.push({ x: points[next]!.x, z: points[next]!.z });
    anchor = next;
  }

  return out;
}
