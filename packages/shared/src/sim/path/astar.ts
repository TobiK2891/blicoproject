/**
 * THE pathfinder. One implementation, one heap, one budget.
 *
 * The predecessor had two: `path.ts` for water and `landPath.ts` for land, ~90 %
 * identical across 650 lines, with two heaps, two budgets and two line-of-sight
 * routines that had drifted apart. The only real difference was which mask counted as
 * passable — which is a parameter, not a reason to fork a search.
 *
 * ## Integer octile costs
 *
 * Orthogonal 10, diagonal 14 (≈ 10√2). The heuristic is
 * `14·min(dx,dz) + 10·(max−min)`, which is admissible for those costs. Every `g`, `f`
 * and `h` is an exact int32, so determinism is a property of integer arithmetic rather
 * than an argument about float reproducibility. The real metre length is measured once at
 * the end, from the finished polyline.
 *
 * ## Partial paths, and why they are not a failure
 *
 * A player may order a unit into unexplored terrain. Refusing there would leak
 * information — "unreachable" tells them something about land they have never seen. So
 * when the goal is not reachable, the search returns the route to the closest node it
 * DID reach, by heuristic. The unit walks toward the target and stops at the obstacle,
 * which is what a person expects from an order into the dark, and the caller decides
 * whether to warn (it warns only for explored ground).
 *
 * That closest node falls out of the search for free: it is the best `h` seen among
 * expanded nodes, so tracking it costs one comparison per expansion.
 */

import { PATH_BUDGET_PER_QUERY } from "../config";
import type { PathPoint } from "../types";
import { IntHeap } from "./heap";
import { nodeCenterX, nodeCenterZ, pathSizeFor, sameRegion, type PathGrid } from "./grid";
import { lineClear, stringPull, walkableAt, type FineNav } from "./los";

/** Octile step costs. Integers, so no float ever enters the search. */
const COST_ORTHOGONAL = 10;
const COST_DIAGONAL = 14;

/**
 * Neighbour offsets in a FIXED order: four orthogonals, then four diagonals.
 *
 * The order is part of the determinism contract. Two peers expanding neighbours in
 * different orders can build different came-from chains of identical cost and hand back
 * different — equally valid — polylines, which then desync.
 */
const NEIGHBOURS: readonly (readonly [di: number, dj: number, cost: number])[] = [
  [0, -1, COST_ORTHOGONAL],
  [-1, 0, COST_ORTHOGONAL],
  [1, 0, COST_ORTHOGONAL],
  [0, 1, COST_ORTHOGONAL],
  [-1, -1, COST_DIAGONAL],
  [1, -1, COST_DIAGONAL],
  [-1, 1, COST_DIAGONAL],
  [1, 1, COST_DIAGONAL],
];

/**
 * Reusable search buffers.
 *
 * Owned by the CALLER and passed in, so `shared` keeps no module-level mutable state
 * (it must stay pure — CLAUDE.md invariant 1). One instance per process serves every
 * match: `findPath` is synchronous and single-threaded, so two searches never overlap.
 * Sized for the largest map that is ~6 MB once for the whole process, against 6 MB per
 * match if this lived in `SimContext` — 300 MB at fifty concurrent matches.
 */
export interface PathScratch {
  g: Int32Array;
  cameFrom: Int32Array;
  /**
   * Per-node visit stamp, so a query never has to clear 262 144 entries.
   *
   * Two states in one array: `stamp[k] === visit` is open, `visit + 1` is closed. The
   * counter therefore advances by 2 per query, and open/closed/unseen is a single
   * lookup instead of a second array plus a second cache miss.
   */
  stamp: Int32Array;
  visit: number;
  heap: IntHeap;
}

/**
 * Reset the stamp counter before it can leave int32 range.
 *
 * Without this, `visit` eventually wraps negative and a fresh query's stamp can equal a
 * stamp left behind by a very old one — so a node would be treated as already closed and
 * silently skipped. It costs one array clear roughly every billion queries; the point is
 * that the failure it prevents is a nondeterministic path, which is the worst kind of bug
 * this file can have.
 */
const STAMP_LIMIT = 0x7ffffff0;

export function createPathScratch(maxPathSize: number): PathScratch {
  const n = maxPathSize * maxPathSize;
  return {
    g: new Int32Array(n),
    cameFrom: new Int32Array(n),
    stamp: new Int32Array(n),
    visit: 0,
    heap: new IntHeap(4096),
  };
}

/** Scratch big enough for the largest heightfield the format allows. */
export function createPathScratchFor(fineSize: number): PathScratch {
  return createPathScratch(pathSizeFor(fineSize));
}

export interface PathResult {
  /** Smoothed waypoints in world metres, excluding the start. */
  points: PathPoint[];
  /** Total length in metres. */
  length: number;
  /**
   * False when the goal was unreachable and this route only gets as close as possible.
   * The caller shows a different affordance for each — but issues the move either way.
   */
  complete: boolean;
  /**
   * Nodes expanded. Reported so the budget can be chosen from measurement rather than
   * guessed, and so the debug overlay can show how close a real query comes to the cap.
   */
  expansions: number;
}

/** Admissible octile heuristic, in the same integer units as `g`. */
function heuristic(ai: number, aj: number, bi: number, bj: number): number {
  const di = ai > bi ? ai - bi : bi - ai;
  const dj = aj > bj ? aj - bj : bj - aj;
  const min = di < dj ? di : dj;
  const max = di < dj ? dj : di;
  return COST_DIAGONAL * min + COST_ORTHOGONAL * (max - min);
}

export interface FindPathOpts {
  /** Maximum node expansions. A constant of the map size, so failure is identical
   *  on every peer rather than depending on how fast a machine happens to be. */
  budget: number;
  /**
   * The exact point the order named, if the caller wants the route to END there.
   *
   * Without this every waypoint — including the last — is a coarse NODE CENTRE, so a unit ordered to a
   * spot stops at the middle of the 32 m node containing it: up to ~23 m away, in a visibly arbitrary
   * direction. That reads as the click having been ignored, and it was the coarsest thing left in the
   * game about a control the player uses constantly.
   *
   * Applied only when the exact point is itself walkable and the last leg to it is clear, so it can
   * never route a unit through a wall the search avoided. When it does not hold, the node centre stands
   * and the order behaves exactly as it used to.
   */
  exactGoal?: { x: number; z: number };
}

/**
 * Replace the final waypoint with the exact point asked for, when that is safe.
 *
 * Mutates the array it is given, which is freshly built by `findPath` and not yet returned.
 */
function snapToExactGoal(nav: FineNav, points: PathPoint[], exact: { x: number; z: number }): void {
  if (points.length === 0) return;
  if (!walkableAt(nav, exact.x, exact.z)) return;
  const from = points.length >= 2 ? points[points.length - 2]! : null;
  // Measured from the waypoint BEFORE the last, so the replacement leg is the one actually walked. With
  // only one waypoint there is nothing before it, and the start is where the unit already stands — the
  // straight-line early-out above has its own check for that case.
  if (from && !lineClear(nav, from.x, from.z, exact.x, exact.z)) return;
  points[points.length - 1] = { x: exact.x, z: exact.z };
}

/**
 * Search from `fromNode` to `toNode` on the coarse graph.
 *
 * Both must already be walkable nodes — the caller snaps world positions with
 * `snapToWalkable`, because "what do we do when the click was in the sea" is a gameplay
 * decision and not the pathfinder's.
 *
 * `startX/startZ` are the unit's real continuous position, used as the polyline's first
 * point so the smoothing can cut the corner out of the node it happens to stand in.
 */
export function findPath(
  grid: PathGrid,
  nav: FineNav,
  scratch: PathScratch,
  fromNode: number,
  toNode: number,
  startX: number,
  startZ: number,
  opts: FindPathOpts,
): PathResult | null {
  const size = grid.size;
  const goalI = toNode % size;
  const goalJ = (toNode - goalI) / size;
  const goalX = nodeCenterX(goalI);
  const goalZ = nodeCenterZ(goalJ);

  // Straight-line early-out. The common case for short orders, and the reason the
  // coarse graph's conservatism rarely shows: a walk across open ground never touches
  // the search at all.
  if (lineClear(nav, startX, startZ, goalX, goalZ)) {
    // Prefer the exact point when the walk to IT is clear too. Checked separately from the node
    // centre's line, because the two are different lines and the exact one may clip a corner the
    // centre's did not.
    const exact = opts.exactGoal;
    const useExact =
      exact !== undefined &&
      walkableAt(nav, exact.x, exact.z) &&
      lineClear(nav, startX, startZ, exact.x, exact.z);
    const endX = useExact ? exact.x : goalX;
    const endZ = useExact ? exact.z : goalZ;
    const dx = endX - startX;
    const dz = endZ - startZ;
    return {
      points: [{ x: endX, z: endZ }],
      length: Math.sqrt(dx * dx + dz * dz),
      complete: true,
      expansions: 0,
    };
  }

  const reachable = sameRegion(grid, fromNode, toNode);

  const { g, cameFrom, heap } = scratch;
  if (scratch.visit >= STAMP_LIMIT) {
    scratch.stamp.fill(0);
    scratch.visit = 0;
  }
  scratch.visit += 2;
  const visit = scratch.visit;
  const closed = visit + 1;
  const stamp = scratch.stamp;
  heap.clear();

  const startI = fromNode % size;
  const startJ = (fromNode - startI) / size;
  const startH = heuristic(startI, startJ, goalI, goalJ);

  g[fromNode] = 0;
  cameFrom[fromNode] = -1;
  stamp[fromNode] = visit;
  heap.push(fromNode, startH, startH);

  let expansions = 0;
  let best = fromNode;
  let bestH = startH;
  let found = false;

  while (heap.size > 0) {
    const current = heap.pop();
    if (current < 0) break;
    // Lazy deletion: a stale duplicate of an already-expanded node.
    if (stamp[current] === closed) continue;
    stamp[current] = closed;

    if (current === toNode) {
      found = true;
      break;
    }

    const ci = current % size;
    const cj = (current - ci) / size;
    // Track the closest node reached BEFORE the budget check, so the node that exhausted
    // the budget still counts toward the partial route.
    const h = heuristic(ci, cj, goalI, goalJ);
    if (h < bestH) {
      bestH = h;
      best = current;
    }
    if (++expansions > opts.budget) break;

    for (const [di, dj, cost] of NEIGHBOURS) {
      const ni = ci + di;
      const nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
      const nk = nj * size + ni;
      if (grid.walkable[nk] !== 1) continue;
      // No corner cutting: a diagonal needs BOTH orthogonal neighbours open, or a unit
      // slips between two blocked cells that touch at a corner.
      if (di !== 0 && dj !== 0) {
        if (grid.walkable[cj * size + ni] !== 1) continue;
        if (grid.walkable[nj * size + ci] !== 1) continue;
      }
      if (stamp[nk] === closed) continue;

      const tentative = g[current]! + cost;
      const seen = stamp[nk] === visit;
      if (seen && tentative >= g[nk]!) continue;
      g[nk] = tentative;
      cameFrom[nk] = current;
      stamp[nk] = visit;
      const nh = heuristic(ni, nj, goalI, goalJ);
      heap.push(nk, tentative + nh, nh);
    }
  }

  const target = found ? toNode : best;
  // Nothing was expanded and the start is the best node: there is no route at all, not
  // even a partial one worth walking.
  if (target === fromNode) return null;
  // A goal in another region was never going to be found; report the partial honestly.
  const complete = found && reachable;

  // Walk the came-from chain back, then reverse.
  const raw: PathPoint[] = [{ x: startX, z: startZ }];
  const reversed: number[] = [];
  for (let node = target; node >= 0; node = cameFrom[node]!) {
    reversed.push(node);
    if (node === fromNode) break;
  }
  for (let k = reversed.length - 1; k >= 0; k--) {
    const node = reversed[k]!;
    const ni = node % size;
    const nj = (node - ni) / size;
    raw.push({ x: nodeCenterX(ni), z: nodeCenterZ(nj) });
  }

  const smoothed = stringPull(nav, raw);
  // Drop the start point: `path` holds waypoints AHEAD of the unit.
  const points = smoothed.slice(1);
  if (points.length === 0) return null;
  // Only when the route actually REACHED the goal. A partial route ends at the nearest node it could
  // get to, and moving that to the point the player named would claim it arrived.
  if (opts.exactGoal && complete) snapToExactGoal(nav, points, opts.exactGoal);

  let length = 0;
  let px = startX;
  let pz = startZ;
  for (const p of points) {
    const dx = p.x - px;
    const dz = p.z - pz;
    length += Math.sqrt(dx * dx + dz * dz);
    px = p.x;
    pz = p.z;
  }

  return { points, length, complete, expansions };
}

/**
 * Expansion budget for one query.
 *
 * A CONSTANT, not a fraction of the node count — see `PATH_BUDGET_PER_QUERY` for why the
 * first attempt at this was wrong. It is still bounded by the graph, since a search cannot
 * expand a node twice, so on a small map the cap is effectively "the whole graph".
 *
 * A fixed expansion count rather than a time limit is what makes giving up deterministic: a
 * slow machine must abandon exactly the same query a fast one does, or the two produce
 * different paths and desync.
 */
export function pathBudgetFor(grid: PathGrid): number {
  return Math.min(PATH_BUDGET_PER_QUERY, grid.size * grid.size);
}
