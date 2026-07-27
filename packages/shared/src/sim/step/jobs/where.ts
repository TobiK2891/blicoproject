/**
 * Turning a `workCell` into a position.
 *
 * Two lines with their own file, because getting them wrong is invisible. A `workCell` is a ZONE cell
 * (8 m), not a navigation cell (16 m). Reading it on the nav grid puts every worker at a QUARTER of its
 * true distance from the store — a wrong travel time rather than a crash, so nothing reports it and no
 * type catches it. It happened four times while zones were being subdivided, and each time it was found
 * by a test asserting a CONSEQUENCE (which store a lumberjack picks) rather than the number itself.
 *
 * One import site for the conversion is the cheapest way to make the mistake unavailable.
 */

import { zoneCellWorld } from "../../zones/grid";
import type { SimRuntime } from "../../runtime";

export function cellX(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).x;
}

export function cellZ(runtime: SimRuntime, cell: number): number {
  return zoneCellWorld(runtime.ctx, cell).z;
}
