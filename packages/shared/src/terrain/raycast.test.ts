import { describe, expect, it } from "vitest";
import { CELL_SIZE, createHeightfield, extentOf, sampleHeight } from "./field";
import { raycastSeaLevel, raycastTerrain } from "./raycast";

const SIZE = 65;

function flat(height: number) {
  const f = createHeightfield(SIZE);
  f.data.fill(height);
  return f;
}

/** Elevation rises linearly along +x, so hit heights are analytically checkable. */
function ramp(slopePerMetre: number) {
  const f = createHeightfield(SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      f.data[j * SIZE + i] = i * CELL_SIZE * slopePerMetre;
    }
  }
  return f;
}

describe("raycastTerrain", () => {
  it("hits a flat plane straight down at the plane's height", () => {
    const f = flat(120);
    const hit = raycastTerrain(f, 300, 800, 400, 0, -1, 0);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(300, 3);
    expect(hit!.z).toBeCloseTo(400, 3);
    expect(hit!.y).toBeCloseTo(120, 2);
    expect(hit!.distance).toBeCloseTo(680, 2);
  });

  it("normalizes the direction, so an unnormalized ray gives the same hit", () => {
    const f = flat(120);
    const a = raycastTerrain(f, 300, 800, 400, 0, -1, 0)!;
    const b = raycastTerrain(f, 300, 800, 400, 0, -37.5, 0)!;
    expect(b.y).toBeCloseTo(a.y, 4);
    expect(b.distance).toBeCloseTo(a.distance, 3);
  });

  it("hits at the terrain height for the point it reports, on a slope", () => {
    const f = ramp(0.25);
    const hit = raycastTerrain(f, 100, 400, 500, 1, -1, 0);
    expect(hit).not.toBeNull();
    // The invariant that matters: the returned point lies ON the surface.
    expect(hit!.y).toBeCloseTo(sampleHeight(f, hit!.x, hit!.z), 1);
  });

  it("returns null when the ray stays above the terrain", () => {
    const f = flat(50);
    expect(raycastTerrain(f, 100, 400, 100, 1, 0, 0)).toBeNull();
    // Pointing up and away.
    expect(raycastTerrain(f, 100, 400, 100, 0, 1, 0)).toBeNull();
  });

  it("returns null when the ray misses the map footprint entirely", () => {
    const f = flat(50);
    const extent = extentOf(f);
    // Well outside on +x, travelling further out.
    expect(raycastTerrain(f, extent + 500, 400, 100, 1, -1, 0)).toBeNull();
  });

  it("enters the footprint from outside and still finds the surface", () => {
    const f = flat(50);
    const hit = raycastTerrain(f, -400, 300, 200, 1, -0.5, 0);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeGreaterThanOrEqual(0);
    expect(hit!.y).toBeCloseTo(50, 1);
  });

  it("reports the origin when it already sits underground", () => {
    const f = flat(200);
    const hit = raycastTerrain(f, 300, 50, 300, 0, -1, 0);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(0, 6);
    expect(hit!.y).toBeCloseTo(50, 6);
  });

  it("handles an axis-parallel top-down ray, which is what an ortho camera casts", () => {
    const f = ramp(0.1);
    for (const x of [0, 320, 512, extentOf(f)]) {
      const hit = raycastTerrain(f, x, 2000, 320, 0, -1, 0);
      expect(hit).not.toBeNull();
      expect(hit!.y).toBeCloseTo(sampleHeight(f, x, 320), 2);
    }
  });

  it("respects maxDistance", () => {
    const f = flat(0);
    expect(raycastTerrain(f, 300, 1000, 300, 0, -1, 0, { maxDistance: 100 })).toBeNull();
    expect(raycastTerrain(f, 300, 1000, 300, 0, -1, 0, { maxDistance: 2000 })).not.toBeNull();
  });

  it("rejects a zero-length direction instead of looping", () => {
    expect(raycastTerrain(flat(0), 0, 100, 0, 0, 0, 0)).toBeNull();
  });

  it("finds the FIRST surface crossing, not a later one", () => {
    // A ridge in the middle: a shallow ray from -x must stop on its near face.
    const f = createHeightfield(SIZE);
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        f.data[j * SIZE + i] = i > 30 && i < 34 ? 300 : 0;
      }
    }
    const hit = raycastTerrain(f, 0, 150, 320, 1, -0.15, 0);
    expect(hit).not.toBeNull();
    // Near face of the ridge sits around x = 30 cells; certainly before its far side.
    expect(hit!.x).toBeLessThan(34 * CELL_SIZE);
  });
});

describe("raycastSeaLevel", () => {
  it("finds the y = 0 crossing", () => {
    const hit = raycastSeaLevel(100, 200, 300, 0, -1, 0);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(100, 6);
    expect(hit!.z).toBeCloseTo(300, 6);
    expect(hit!.distance).toBeCloseTo(200, 6);
  });

  it("returns null for a ray parallel to the water or pointing away from it", () => {
    expect(raycastSeaLevel(0, 100, 0, 1, 0, 0)).toBeNull();
    expect(raycastSeaLevel(0, 100, 0, 0, 1, 0)).toBeNull();
  });
});
