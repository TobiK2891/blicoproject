/**
 * Buildings must not float, and this is the test that says so.
 *
 * The defect it locks out was reported from a real session: buildings visibly hovering, with daylight
 * under one side. The cause was that the base and the plinth were both derived from the four footprint
 * CORNERS — four samples describe a plane, and eroded terrain is not one, so any dip between them was
 * ground the plinth never reached.
 *
 * So the property under test is not "the arithmetic is what I wrote". It is: **for every point of
 * ground the building could possibly show, the plinth reaches it.** Each case below is a shape that
 * defeats a corner-only fit.
 */

import { describe, expect, it } from "vitest";
import {
  BuildingKind,
  CELL_SIZE,
  createHeightfield,
  footprintOf,
  radiusOf,
  sampleHeight,
  type BuildingKindId,
} from "@blico/shared";
import { PLINTH_MARGIN_M, fitToGround, type GroundAt } from "./groundFit";

/** Depth the layer always gives the plinth, even on flat ground. Mirrors `MIN_SKIRT_M`. */
const MIN_SKIRT_M = 0.35;

/**
 * The lowest ground anywhere the building could show, sampled far more densely than the fit does.
 *
 * Deliberately a different and finer sampling than `fitToGround` uses — testing it against its own
 * grid would only confirm it agrees with itself.
 */
function trueLowest(kind: BuildingKindId, x: number, z: number, ground: GroundAt): number {
  const radius = radiusOf(kind);
  let lowest = Infinity;
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const ox = -radius + (2 * radius * i) / steps;
      const oz = -radius + (2 * radius * j) / steps;
      if (ox * ox + oz * oz > radius * radius) continue;
      const height = ground(x + ox, z + oz);
      if (height < lowest) lowest = height;
    }
  }
  return lowest;
}

/** The gap between the bottom of the plinth and the lowest ground. Positive means it floats. */
function gapUnder(kind: BuildingKindId, x: number, z: number, ground: GroundAt): number {
  const fit = fitToGround(kind, x, z, ground);
  const plinthBottom = fit.y - Math.max(MIN_SKIRT_M, fit.drop);
  return plinthBottom - trueLowest(kind, x, z, ground);
}

const KINDS: BuildingKindId[] = [
  BuildingKind.Hut,
  BuildingKind.Granary,
  BuildingKind.Warehouse,
  BuildingKind.Camp,
];

describe("fitting a building to the ground", () => {
  it("sits exactly on flat ground", () => {
    const flat: GroundAt = () => 42;
    for (const kind of KINDS) {
      const fit = fitToGround(kind, 500, 500, flat);
      // The BASE is exact — a building on level ground must not be nudged up or down.
      expect(fit.y, `kind ${kind}`).toBeCloseTo(42, 6);
      // The depth is the safety margin and nothing more. It applies even here, where there is
      // provably nothing to cover: deciding when a margin is needed costs more than always sinking
      // the plinth 30 cm into ground that hides it anyway.
      expect(fit.drop, `kind ${kind}`).toBeCloseTo(PLINTH_MARGIN_M, 6);
    }
  });

  it("never asks for a negative depth on rising ground", () => {
    // Ground above the base must not produce a plinth that reaches UP, which is what an unclamped
    // `mean - min` would do if the minimum were taken over a region that excluded the low side.
    const bowl: GroundAt = (x, z) => 40 + ((x - 500) ** 2 + (z - 500) ** 2) * 0.01;
    for (const kind of KINDS) {
      expect(fitToGround(kind, 500, 500, bowl).drop).toBeGreaterThanOrEqual(0);
    }
  });

  it("reaches the ground on a uniform slope", () => {
    const slope: GroundAt = (x) => 20 + x * 0.08;
    for (const kind of KINDS) {
      expect(gapUnder(kind, 500, 500, slope), `kind ${kind}`).toBeLessThanOrEqual(0);
    }
  });

  it("reaches a dip in the MIDDLE of the footprint — the corner-only fit's blind spot", () => {
    // THE regression. A depression at the centre is lower than all four corners, so a fit that only
    // looked at corners left the plinth hanging above it.
    for (const kind of KINDS) {
      const half = footprintOf(kind) / 2;
      const dip: GroundAt = (x, z) => {
        const d = Math.sqrt((x - 500) ** 2 + (z - 500) ** 2);
        return d < half * 0.6 ? 40 - 1.2 : 40;
      };
      expect(gapUnder(kind, 500, 500, dip), `kind ${kind}`).toBeLessThanOrEqual(0);
    }
  });

  it("reaches a dip at the middle of an EDGE", () => {
    // The other shape four corners miss: a notch between two of them.
    for (const kind of KINDS) {
      const half = footprintOf(kind) / 2;
      const notch: GroundAt = (x, z) =>
        Math.abs(z - 500) < half * 0.25 && x > 500 + half * 0.5 ? 40 - 0.9 : 40;
      expect(gapUnder(kind, 500, 500, notch), `kind ${kind}`).toBeLessThanOrEqual(0);
    }
  });

  it("reaches ground that only a ROTATED corner would stand over", () => {
    // The base is measured over the axis-aligned footprint, but a building may be turned to any of
    // 24 angles, so its corners sweep the circumscribed circle. Ground just outside the box and
    // inside that circle is ground a turned building shows, and an axis-aligned fit never looked at.
    //
    // The hollow is sized to the sampling spacing, and that bound is a real and stated limit: a grid
    // resolves features at its own pitch and no finer. It is not a practical limit, because the
    // heightfield is bilinear over 16 m cells — the terrain has no features smaller than a cell to
    // miss, and every building here is smaller than one. An earlier version of this test used a 1 m
    // pit, which the grid duly missed and which real terrain cannot produce.
    for (const kind of KINDS) {
      const half = footprintOf(kind) / 2;
      const radius = radiusOf(kind);
      const hollow: GroundAt = (x, z) => {
        const d = Math.sqrt((x - (500 + (half + radius) / 2)) ** 2 + (z - 500) ** 2);
        return d < Math.max(1.2, (radius - half) * 0.5) ? 40 - 1.1 : 40;
      };
      expect(gapUnder(kind, 500, 500, hollow), `kind ${kind}`).toBeLessThanOrEqual(0);
    }
  });

  it("never floats anywhere on a real bilinear heightfield", () => {
    // The case that actually matters, and the closest this can get to the reported defect: a rough
    // synthetic heightfield sampled exactly as the match samples it, with buildings tried all over it.
    // No adversarial shapes — just terrain, and the requirement that a plinth always reaches it.
    const SIZE = 65;
    const field = createHeightfield(SIZE, CELL_SIZE);
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        // Several scales at once, so the surface has both broad slopes and cell-scale bumps.
        field.data[j * SIZE + i] =
          60 + Math.sin(i * 0.31) * 6 + Math.cos(j * 0.23) * 5 + Math.sin((i + j) * 0.7) * 1.4;
      }
    }
    const ground: GroundAt = (x, z) => sampleHeight(field, x, z);

    let worst = -Infinity;
    let tried = 0;
    for (const kind of KINDS) {
      for (let x = 120; x < 900; x += 37) {
        for (let z = 120; z < 900; z += 41) {
          const gap = gapUnder(kind, x, z, ground);
          if (gap > worst) worst = gap;
          tried++;
        }
      }
    }
    expect(tried).toBeGreaterThan(1500);
    // Zero, not a tolerance: the plinth must reach the ground everywhere, and `MIN_SKIRT_M` is
    // already the slack that absorbs the bilinear-versus-triangulated difference. This measured
    // +0.35 m before the sampling pitch was bounded in metres — a warehouse hanging visibly clear of
    // the hillside.
    expect(worst).toBeLessThanOrEqual(0);
  });

  it("keeps the base within the ground it stands on", () => {
    // The base is an average, so it must land between the lowest and highest ground under the
    // footprint — never above a hilltop or below a hollow, either of which would bury or float the
    // building however deep the plinth went.
    const rolling: GroundAt = (x, z) => 40 + Math.sin(x * 0.05) * 2 + Math.cos(z * 0.04) * 1.5;
    for (const kind of KINDS) {
      const half = footprintOf(kind) / 2;
      const fit = fitToGround(kind, 500, 500, rolling);
      let low = Infinity;
      let high = -Infinity;
      for (let i = 0; i <= 12; i++) {
        for (let j = 0; j <= 12; j++) {
          const h = rolling(500 - half + (2 * half * i) / 12, 500 - half + (2 * half * j) / 12);
          if (h < low) low = h;
          if (h > high) high = h;
        }
      }
      expect(fit.y, `kind ${kind}`).toBeGreaterThanOrEqual(low - 1e-6);
      expect(fit.y, `kind ${kind}`).toBeLessThanOrEqual(high + 1e-6);
    }
  });

  it("gives a bigger building a deeper plinth on the same slope", () => {
    // Not arithmetic for its own sake: it is why the depth is per-building rather than a constant. A
    // 12 m warehouse spans three times the ground a 4 m hut does, and needs three times the skirt.
    const slope: GroundAt = (x) => 20 + x * 0.08;
    const hut = fitToGround(BuildingKind.Hut, 500, 500, slope);
    const warehouse = fitToGround(BuildingKind.Warehouse, 500, 500, slope);
    expect(warehouse.drop).toBeGreaterThan(hut.drop);
  });
});
