/**
 * The elevation of a point during a match.
 *
 * There is exactly ONE way to ask, and this is it. Elevation comes from the baked heightfield
 * plus the build pads and from nothing else (CLAUDE.md invariant 2) — no stored `y`, no
 * renderer-side displacement, no second source that could drift. The predecessor's buildings
 * floated because displaced geometry existed that the simulation could not see.
 *
 * The renderer builds its own `GroundSampler` closure over the same two inputs, because it must
 * not import the simulation to draw a unit. Both end up in `terrainHeightAt`, so they cannot
 * disagree about where the ground is.
 */

import { terrainHeightAt } from "../terrain/pads";
import type { SimContext } from "./context";
import type { TerrainState } from "./terrainState";

/** Ground height at a world position, with every founded settlement's pad applied. */
export function unitHeightAt(
  ctx: SimContext,
  terrain: TerrainState,
  x: number,
  z: number,
): number {
  return terrainHeightAt(ctx.field, terrain.pads, x, z);
}
