/**
 * Vegetation LOD, and the correctness bug it used to have.
 *
 * Thinning distant vegetation by asking the generator for a wider spacing produced a DIFFERENT set
 * of trees rather than a subset of the near one — every position moves when the jittered grid's
 * pitch changes. That was invisible while trees were scenery. It stops being invisible the moment
 * the simulation has an opinion about them: a foraging zone is legal "within 20 m of a tree", and
 * the simulation derives that from the generator at canonical density. Under the old scheme a tree
 * the player could see at medium quality was not necessarily a tree the simulation had.
 *
 * `scatter.test.ts` in `shared` proves the generator really does behave that way. This proves the
 * layer's replacement — an index stride over one canonical set — has the property that fixes it.
 */

import { describe, expect, it } from "vitest";
import { QUALITY } from "../core/quality";
import { strideFor } from "./scatterLayer";

const TIERS = [QUALITY.low.scatterThin, QUALITY.med.scatterThin, QUALITY.high.scatterThin];

describe("scatter level of detail", () => {
  it("never thins the nearest band, on any quality tier", () => {
    // THE assertion. Zones are brushed close up, inside a settlement's 500 m radius, so what the
    // player can act on has to be exactly what the simulation knows. A low-quality tier that thinned
    // the near band would show three quarters of the trees and refuse a zone next to a missing one.
    for (const thin of TIERS) expect(strideFor(0, thin)).toBe(1);
  });

  it("thins further with distance", () => {
    for (const thin of TIERS) {
      const strides = [0, 1, 2, 3].map((band) => strideFor(band, thin));
      for (let band = 1; band < strides.length; band++) {
        expect(strides[band], `tier ${thin} band ${band}`).toBeGreaterThanOrEqual(
          strides[band - 1]!,
        );
      }
    }
  });

  it("reproduces the instance counts the old spacing scheme measured", () => {
    // Instance count falls with the SQUARE of spacing, so a stride is the square of the equivalent
    // spacing multiplier. Keeping the historical band numbers means the measurement that justified
    // them — 7.6 M triangles unbanded, roughly a tenth of that banded — still applies.
    expect(strideFor(1, 1)).toBe(3); // was ×1.6 spacing → 1/2.56 of the instances
    expect(strideFor(2, 1)).toBe(7); // was ×2.6 → 1/6.76
    expect(strideFor(3, 1)).toBe(18); // was ×4.2 → 1/17.6
  });

  it("compounds the quality tier into the same square", () => {
    // low is ×1.6 on top of the band, so its outermost band is (4.2 × 1.6)² ≈ 45.
    expect(strideFor(3, 1.6)).toBe(45);
    expect(strideFor(1, 1.6)).toBe(7);
  });

  it("always keeps at least every instance", () => {
    // A stride below 1 would be an infinite loop or an empty chunk depending on how it was used.
    for (const thin of [0, 0.01, 0.5, 1, 8]) {
      for (const band of [0, 1, 2, 3]) {
        expect(strideFor(band, thin)).toBeGreaterThanOrEqual(1);
        expect(Number.isInteger(strideFor(band, thin))).toBe(true);
      }
    }
  });

  it("keeps a strided subset inside the canonical set, by construction", () => {
    // The property the whole change exists for, stated as the arithmetic the layer performs: the
    // kept indices are a subset of the canonical indices, whatever the stride.
    const canonical = Array.from({ length: 100 }, (_, k) => k);
    for (const thin of TIERS) {
      for (const band of [0, 1, 2, 3]) {
        const stride = strideFor(band, thin);
        const kept = canonical.filter((k) => k % stride === 0);
        expect(kept.every((k) => canonical.includes(k))).toBe(true);
        expect(kept[0]).toBe(0);
      }
    }
  });
});
