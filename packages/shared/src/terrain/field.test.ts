import { describe, expect, it } from "vitest";
import {
  CELL_SIZE,
  CHUNK_CELLS,
  MAP_SIZES,
  buildSlopeField,
  createHeightfield,
  extentOf,
  gradientAt,
  heightAtVertex,
  heightRange,
  normalAt,
  sampleHeight,
  slopeAt,
} from "./field";

/** Fill a field with an exact analytic plane so every result is predictable. */
function plane(size: number, ax: number, az: number, c = 0) {
  const f = createHeightfield(size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      f.data[j * size + i] = ax * (i * f.cellSize) + az * (j * f.cellSize) + c;
    }
  }
  return f;
}

describe("map sizes", () => {
  it("are 2^n + 1 so chunks tile exactly and share edge vertices", () => {
    for (const key of ["small", "medium", "large"] as const) {
      const def = MAP_SIZES[key];
      expect((def.size - 1) % CHUNK_CELLS).toBe(0);
      expect((def.size - 1) / CHUNK_CELLS).toBe(def.chunks);
      expect((def.size - 1) * CELL_SIZE).toBe(def.extent);
    }
  });
});

describe("sampleHeight", () => {
  it("reproduces an analytic plane exactly at and between vertices", () => {
    const f = plane(17, 0.5, -0.25, 10);
    expect(sampleHeight(f, 0, 0)).toBeCloseTo(10, 6);
    expect(sampleHeight(f, 32, 0)).toBeCloseTo(10 + 0.5 * 32, 6);
    expect(sampleHeight(f, 0, 48)).toBeCloseTo(10 - 0.25 * 48, 6);
    // Mid-cell: bilinear interpolation of a plane is the plane itself.
    expect(sampleHeight(f, 24, 40)).toBeCloseTo(10 + 0.5 * 24 - 0.25 * 40, 6);
  });

  it("clamps outside the field instead of reading out of bounds", () => {
    const f = plane(9, 1, 0);
    const extent = extentOf(f);
    expect(sampleHeight(f, -100, 0)).toBeCloseTo(heightAtVertex(f, 0, 0), 6);
    expect(sampleHeight(f, extent + 100, 0)).toBeCloseTo(heightAtVertex(f, 8, 0), 6);
    expect(sampleHeight(f, 0, -5)).toBeCloseTo(heightAtVertex(f, 0, 0), 6);
    expect(sampleHeight(f, 0, extent + 5)).toBeCloseTo(heightAtVertex(f, 0, 8), 6);
  });

  it("is continuous across a cell boundary", () => {
    const f = plane(9, 0.3, 0.7);
    const left = sampleHeight(f, CELL_SIZE - 1e-6, 20);
    const right = sampleHeight(f, CELL_SIZE + 1e-6, 20);
    expect(Math.abs(left - right)).toBeLessThan(1e-4);
  });
});

describe("gradient, slope and normal", () => {
  it("recovers the exact plane gradient", () => {
    const f = plane(17, 0.5, -0.25);
    const g = gradientAt(f, 40, 40);
    expect(g.dx).toBeCloseTo(0.5, 6);
    expect(g.dz).toBeCloseTo(-0.25, 6);
  });

  it("reports slope as rise over run, so 1 is exactly 45 degrees", () => {
    const f = plane(17, 1, 0);
    expect(slopeAt(f, 40, 40)).toBeCloseTo(1, 6);
    const flat = plane(17, 0, 0, 100);
    expect(slopeAt(flat, 40, 40)).toBeCloseTo(0, 6);
  });

  it("returns a unit normal pointing up", () => {
    const f = plane(17, 0.5, -0.25);
    const n = normalAt(f, 40, 40);
    expect(Math.sqrt(n.x * n.x + n.y * n.y + n.z * n.z)).toBeCloseTo(1, 6);
    expect(n.y).toBeGreaterThan(0);
    // Normal leans away from the uphill direction.
    expect(n.x).toBeLessThan(0);
    expect(n.z).toBeGreaterThan(0);
  });

  it("buildSlopeField agrees with slopeAt in the interior", () => {
    const f = plane(17, 0.4, 0.3);
    const slopes = buildSlopeField(f);
    const expected = slopeAt(f, 8 * CELL_SIZE, 8 * CELL_SIZE);
    expect(slopes[8 * 17 + 8]!).toBeCloseTo(expected, 5);
  });
});

describe("heightRange", () => {
  it("finds the extremes", () => {
    const f = plane(9, 1, 0, -30);
    const { min, max } = heightRange(f);
    expect(min).toBeCloseTo(-30, 6);
    expect(max).toBeCloseTo(-30 + 8 * CELL_SIZE, 6);
  });

  it("does not report Infinity for an all-zero field", () => {
    const f = createHeightfield(5);
    expect(heightRange(f)).toEqual({ min: 0, max: 0 });
  });
});
