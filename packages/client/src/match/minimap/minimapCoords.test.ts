/**
 * The minimap mapping, and the mirror-error guard.
 *
 * A minimap flipped against the view it belongs to is a bug that survives for months, because each half
 * looks perfectly plausible alone — you only notice when a unit you can see on screen appears on the
 * wrong side of the panel. A round-trip test to half a pixel is the cheap version of that check.
 */

import { describe, expect, it } from "vitest";
import { clampToMap, minimapToWorld, worldToMinimap, type MinimapBox } from "./minimapCoords";

/** A medium map: 513² vertices at 16 m gives an 8192 m extent. */
const BOX: MinimapBox = { size: 256, extent: 8192 };

describe("worldToMinimap", () => {
  it("puts the map's origin at the panel's top-left", () => {
    expect(worldToMinimap(BOX, 0, 0)).toEqual({ px: 0, py: 0 });
  });

  it("puts the far corner at the panel's bottom-right", () => {
    expect(worldToMinimap(BOX, BOX.extent, BOX.extent)).toEqual({ px: 256, py: 256 });
  });

  it("puts the centre at the centre", () => {
    expect(worldToMinimap(BOX, BOX.extent / 2, BOX.extent / 2)).toEqual({ px: 128, py: 128 });
  });

  it("maps +z DOWNWARD, matching the editor's top-down camera", () => {
    // `createEditCamera` sets `cam.up` to (0, 0, -1), so north is up and +z is toward the viewer's
    // bottom. Getting this backwards is the mirror error the round trip below cannot see on its own.
    const near = worldToMinimap(BOX, 0, 1000);
    const far = worldToMinimap(BOX, 0, 7000);
    expect(far.py).toBeGreaterThan(near.py);
  });

  it("maps +x RIGHTWARD", () => {
    expect(worldToMinimap(BOX, 7000, 0).px).toBeGreaterThan(worldToMinimap(BOX, 1000, 0).px);
  });
});

describe("the round trip", () => {
  it("returns every pixel to within half a pixel", () => {
    for (let py = 0; py <= BOX.size; py += 7) {
      for (let px = 0; px <= BOX.size; px += 7) {
        const world = minimapToWorld(BOX, px, py);
        const back = worldToMinimap(BOX, world.x, world.z);
        expect(Math.abs(back.px - px)).toBeLessThan(0.5);
        expect(Math.abs(back.py - py)).toBeLessThan(0.5);
      }
    }
  });

  it("holds on every legal raster", () => {
    // 257² / 513² / 1025² at 16 m. The mapping is scale-free, but a hard-coded extent somewhere would
    // show up here and nowhere else.
    for (const extent of [4096, 8192, 16384]) {
      const box: MinimapBox = { size: 220, extent };
      const world = minimapToWorld(box, 33, 187);
      const back = worldToMinimap(box, world.x, world.z);
      expect(back.px).toBeCloseTo(33, 6);
      expect(back.py).toBeCloseTo(187, 6);
    }
  });
});

describe("clampToMap", () => {
  it("keeps a point inside the map", () => {
    expect(clampToMap(8192, -500, 9000)).toEqual({ x: 0, z: 8192 });
  });

  it("leaves an interior point alone", () => {
    expect(clampToMap(8192, 1200, 3400)).toEqual({ x: 1200, z: 3400 });
  });

  it("makes a drag past the edge still give a legal target", () => {
    // The pointer is captured, so a drag CAN leave the widget. Without the clamp the resulting order
    // would be off the map and the simulation would refuse it — which reads as a dead minimap edge.
    const world = minimapToWorld(BOX, -40, 300);
    const clamped = clampToMap(BOX.extent, world.x, world.z);
    expect(clamped.x).toBe(0);
    expect(clamped.z).toBe(BOX.extent);
  });
});
