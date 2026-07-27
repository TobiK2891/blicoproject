/**
 * The placeholder has to obey the same contract the authored art does.
 *
 * Nine of the ten building kinds are still being modelled, so for now the placeholder IS the
 * building for most of the game — and if it does not fill its class box or does not sit on y = 0,
 * every placement rule tested against it is testing the wrong shape. These are the same invariants
 * the asset pipeline's own `check()` asserts on export, applied to the procedural stand-in.
 */

import { describe, expect, it } from "vitest";
import { Box3 } from "three";
import {
  BUILD_STATES,
  CLASS_FOOTPRINT,
  CLASS_RIDGE,
  SizeClass,
  type SizeClassId,
} from "@blico/shared";
import { placeholderBuilding } from "./placeholderProto";
import { NEUTRAL_MATERIAL, TINTED_MATERIAL } from "./tint";

const CLASSES: SizeClassId[] = [SizeClass.S, SizeClass.T, SizeClass.M, SizeClass.L];

/** Union bounding box of every submesh, in the proto's own space. */
function bounds(sizeClass: SizeClassId, state: (typeof BUILD_STATES)[number]): Box3 {
  const proto = placeholderBuilding(sizeClass, state);
  const box = new Box3();
  for (const sub of proto.submeshes) {
    sub.geometry.computeBoundingBox();
    box.union(sub.geometry.boundingBox!);
  }
  return box;
}

describe("the building placeholder", () => {
  it.each(CLASSES)("class %i never exceeds its footprint in any state", (sizeClass) => {
    const edge = CLASS_FOOTPRINT[sizeClass];
    for (const state of BUILD_STATES) {
      const box = bounds(sizeClass, state);
      // Half a millimetre of slack for float accumulation in the merge, and no more: a placeholder
      // wider than its class box would overlap a neighbour that the simulation says fits.
      expect(box.max.x - box.min.x, `${state} x`).toBeLessThanOrEqual(edge + 0.0005);
      expect(box.max.z - box.min.z, `${state} z`).toBeLessThanOrEqual(edge + 0.0005);
    }
  });

  it.each(CLASSES)("class %i stands on the ground in every state", (sizeClass) => {
    for (const state of BUILD_STATES) {
      // y = 0 is where the layer puts the building's base, so anything below it is underground and
      // anything above it floats. Both read as a bug immediately and neither shows in a top view.
      expect(bounds(sizeClass, state).min.y, state).toBeCloseTo(0, 6);
    }
  });

  it.each(CLASSES)("class %i stays under its class ridge", (sizeClass) => {
    const ridge = CLASS_RIDGE[sizeClass];
    for (const state of BUILD_STATES) {
      expect(bounds(sizeClass, state).max.y, state).toBeLessThanOrEqual(ridge + 0.0005);
    }
  });

  it("grows taller with every construction state", () => {
    // The whole point of five states is that a site READS as progress. A state no taller than the
    // one before it makes the sequence look stuck, which is exactly the defect that is invisible in
    // any single screenshot.
    const heights = BUILD_STATES.map((state) => bounds(SizeClass.M, state).max.y);
    for (let k = 1; k < heights.length; k++) {
      expect(heights[k], BUILD_STATES[k]).toBeGreaterThan(heights[k - 1]!);
    }
  });

  it("uses only the two palette material names", () => {
    for (const sizeClass of CLASSES) {
      for (const state of BUILD_STATES) {
        const names = placeholderBuilding(sizeClass, state).submeshes.map((s) => s.material.name);
        // One code path tints both a placeholder and a finished asset, and it keys on these names.
        // A third name, or a blank one, would render untinted and read as the wrong player's colour.
        for (const name of names) {
          expect([TINTED_MATERIAL, NEUTRAL_MATERIAL], `${sizeClass}/${state}`).toContain(name);
        }
        expect(names.length).toBeGreaterThan(0);
      }
    }
  });

  it("reports a height matching its own geometry", () => {
    // `buildInstances` and the layer both scale by `proto.height`; a height that disagrees with the
    // geometry silently rescales every instance.
    for (const state of BUILD_STATES) {
      const proto = placeholderBuilding(SizeClass.S, state);
      expect(proto.height).toBeCloseTo(bounds(SizeClass.S, state).max.y, 6);
    }
  });
});
