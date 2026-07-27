/**
 * Where a figure stands: at a door, beside a tree, or on a ring outside its own house.
 *
 * All of it is geometry with no state, and all of it is cosmetic — the simulation's timers are measured
 * centre to centre and are unaffected by any of this. What it buys is that a delivery looks like a delivery:
 * a log put down at the edge of a shed rather than in the middle of its floor.
 *
 * Trigonometry is fine here. Invariant 4 restricts SIMULATION maths, and a figure's position is not state.
 */

import { radiusOf, type Building } from "@blico/shared";
import type { Spot } from "./route";

/**
 * Metres a figure's chest stands clear of what it is working on.
 *
 * One margin for a door and one for a tree, because the two have different sizes to clear: a building's
 * radius is already known and this is the gap on top of it, while a trunk has no radius the simulation
 * knows and 1.2 m is a person's arm plus a tool.
 */
const DOOR_CLEARANCE_M = 0.5;
const TREE_CLEARANCE_M = 1.2;

/**
 * Metres a family's figure stands from its front door when it has nothing to do.
 *
 * Offset per family rather than all on the same spot, so five idle families outside one Camp read as five
 * people rather than one flickering through four others.
 */
const IDLE_RING_M = 3.5;

/**
 * The point on a building's edge that faces `fromX`/`fromZ`.
 *
 * Goods used to be set down at the building's CENTRE, which put the figure inside the model: a log
 * disappeared into the middle of a hut and the hand-over played under its roof. A delivery happens at a
 * door, and the door is wherever the carrier came from.
 *
 * The edge is the circumscribed circle's, which is the same circle every placement rule uses (ADR 0029) and
 * therefore can never be smaller than the model. It is larger than the box by up to √2, so a figure
 * approaching along an axis stands a little clear of the wall rather than against it — the right way to be
 * wrong, since the alternative is standing inside.
 */
export function doorOf(building: Building, fromX: number, fromZ: number): Spot {
  return beside(building, fromX, fromZ, radiusOf(building.kind) + DOOR_CLEARANCE_M);
}

/** Where to stand to work on a tree at `target`, approached from `fromX`/`fromZ`. */
export function besideTree(target: Spot, fromX: number, fromZ: number): Spot {
  return beside(target, fromX, fromZ, TREE_CLEARANCE_M);
}

/**
 * `reach` metres from `target`, on the side `fromX`/`fromZ` is on.
 *
 * A degenerate approach — the two points identical, which happens when a store is its own source — falls
 * back to a fixed bearing rather than to a division by zero.
 */
export function beside(target: Spot, fromX: number, fromZ: number, reach: number): Spot {
  const dx = fromX - target.x;
  const dz = fromZ - target.z;
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance < 0.001) return { x: target.x + reach, z: target.z };
  return { x: target.x + (dx / distance) * reach, z: target.z + (dz / distance) * reach };
}

/** A point on a ring around a building, spread by index so families do not stack. */
export function ringSpot(building: Spot, index: number): Spot {
  // A fixed spread rather than a random one, which would have to be stable per family across frames
  // anyway — so a table of angles in disguise is simpler and cheaper.
  const angle = ((index % 6) / 6) * Math.PI * 2;
  return {
    x: building.x + Math.cos(angle) * IDLE_RING_M,
    z: building.z + Math.sin(angle) * IDLE_RING_M,
  };
}

/** The heading from `at` towards a point, in the same convention `pointAlong` uses for a walk. */
export function facing(at: Spot, toX: number, toZ: number): number {
  return Math.atan2(toX - at.x, toZ - at.z);
}
