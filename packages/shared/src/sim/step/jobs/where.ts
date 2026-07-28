/**
 * Turning a `workCell` into a position, and a position into the thing being worked.
 *
 * The first two lines have their own file because getting them wrong is invisible. A `workCell` is a ZONE
 * cell (8 m), not a navigation cell (16 m). Reading it on the nav grid puts every worker at a QUARTER of its
 * true distance from the store — a wrong travel time rather than a crash, so nothing reports it and no
 * type catches it. It happened four times while zones were being subdivided, and each time it was found
 * by a test asserting a CONSEQUENCE (which store a lumberjack picks) rather than the number itself.
 *
 * One import site for the conversion is the cheapest way to make the mistake unavailable.
 */

import { JobKind } from "../../econ/goods";
import { zoneCellWorld } from "../../zones/grid";
import { grownPlanted, plantedTreeAt } from "../../zones/planting";
import { felledSetFor, nextFelling } from "../../zones/trees";
import type { SimRuntime } from "../../runtime";
import type { Family, GameState } from "../../types";

export function cellX(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).x;
}

export function cellZ(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).z;
}

/**
 * Where a family's work actually HAPPENS, as opposed to which 8 m square it happens in.
 *
 * For six of the eight jobs the square is the whole answer: foraging, fishing, farming and herding are things
 * done to an area. For the two that deal in individual trees it is not, and the difference is visible:
 *
 * - A lumberjack fells ONE tree, the standing one nearest its store (`nextFelling`). Drawing its figure in
 *   the middle of the cell had it chopping air up to 5.6 m from the tree that then vanished.
 * - A forester's sapling appears at one specific point inside its cell (`plantedTreeAt`), so it can kneel
 *   exactly where the tree will be.
 *
 * Both are derived rather than stored, which is the whole reason this can be asked from the renderer at all
 * (ADR 0028) — and asking the simulation's own function is what makes the answer the same one it acts on.
 * A guess that happened to agree would be a coincidence maintained by hand.
 *
 * `toX`/`toZ` is the store the load goes to, because that is what `nextFelling` measures from.
 */
export function workSpotOf(
  state: GameState,
  runtime: SimRuntime,
  family: Family,
  toX: number,
  toZ: number,
): { x: number; z: number } {
  if (family.job === JobKind.Lumberjack) {
    // Restricted to the ONE cell the family holds, which is where the simulation put it precisely because
    // that is the cell of the tree it chose. Asking over the whole zone again could name a tree in someone
    // else's cell, and the two answers would drift apart the moment a second lumberjack was hired.
    const next = nextFelling(
      runtime.ctx,
      runtime.trees,
      felledSetFor(state, runtime),
      // The GROWN planted cells, matching what `begin.ts` gave the same function. Passing every planted
      // cell here would point the figure at a sapling the simulation will not take.
      grownPlanted(state, state.grownTicks),
      [family.workCell],
      toX,
      toZ,
    );
    if (next) {
      if ("natural" in next) return { x: next.natural.x, z: next.natural.z };
      const sapling = plantedTreeAt(runtime.ctx, next.plantedCell);
      return { x: sapling.x, z: sapling.z };
    }
  } else if (family.job === JobKind.Forester) {
    const sapling = plantedTreeAt(runtime.ctx, family.workCell);
    return { x: sapling.x, z: sapling.z };
  }
  return zoneCellWorld(runtime.ctx, family.workCell);
}
